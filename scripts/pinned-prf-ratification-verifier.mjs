import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const execFileAsync = promisify(execFile);
const ROOT = /^sha256:[0-9a-f]{64}$/;
const REQUIRED_SERVICE_SOURCES = [
  'deps.edn',
  'src/prf/ratification/verify_export.clj',
  'src/prf/ratification/authority_transition.clj',
  'src/prf/ratification/round_registration.clj',
  'src/prf/ratification/signed_intent.clj',
];

async function listServiceSources(servicePath, directory = 'src/prf/ratification') {
  const entries = await readdir(join(servicePath, directory), { withFileTypes: true });
  const paths = [];
  for (const entry of entries) {
    const relativePath = `${directory}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`ratification service source may not be a symlink: ${relativePath}`);
    if (entry.isDirectory()) paths.push(...await listServiceSources(servicePath, relativePath));
    else if (entry.isFile() && entry.name.endsWith('.clj')) paths.push(relativePath);
  }
  return paths;
}

function requireRoot(value, name) {
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`${name} must be a lowercase sha256 root`);
  return value;
}

function equalSet(left, right) {
  return Array.isArray(left) && Array.isArray(right)
    && left.length === right.length
    && [...left].sort().every((value, index) => value === [...right].sort()[index]);
}

function requireField(actual, expected, name) {
  if (actual !== expected) throw new Error(`pinned PRF export ${name} differs from the requested ratification`);
}

function bindContributions(exported, supplied) {
  if (!Array.isArray(exported) || !Array.isArray(supplied) || exported.length !== supplied.length) throw new Error('pinned PRF export contribution set differs from supplied contributions');
  const byRoot = new Map();
  for (const item of exported) {
    const root = requireRoot(item.contributionRoot, 'export contributionRoot');
    if (byRoot.has(root)) throw new Error('pinned PRF export contains duplicate contribution roots');
    byRoot.set(root, item);
  }
  for (const contribution of supplied) {
    const root = requireRoot(contribution.contributionRoot, 'contributionRoot');
    const item = byRoot.get(root);
    if (!item) throw new Error('pinned PRF export contribution set differs from supplied contributions');
    requireField(item.kind, contribution.kind, 'contribution kind');
    requireField(item.decision?.researcherId, contribution.researcherId, 'researcher identity');
    requireField(item.decision?.signingKeyId, contribution.signingKeyId, 'signing-key identity');
    requireField(item.decision?.signature?.value, contribution.signature, 'signature bytes');
    requireField(item.evidenceRoot, contribution.evidenceRoot, 'evidence root');
    byRoot.delete(root);
  }
  if (byRoot.size) throw new Error('pinned PRF export contribution set differs from supplied contributions');
}

/**
 * Create the production process boundary for the existing Clojure evidence-export verifier.
 * The verifier checks signatures and canonical PRF roots; trust in the eligibility set still
 * requires the caller's independently pinned bootstrap key and exact membership root.
 */
export function createPinnedPrfRatificationVerifier({
  serviceDirectory,
  frameworkCommit,
  serviceSourceSha256,
  trustedBootstrapKey,
  clojureExecutable = 'clojure',
  execFileImpl = execFileAsync,
}) {
  if (typeof serviceDirectory !== 'string' || !serviceDirectory) throw new Error('ratification serviceDirectory is required');
  if (typeof frameworkCommit !== 'string' || !/^[0-9a-f]{40}$/.test(frameworkCommit)) throw new Error('exact lowercase PRF framework commit is required');
  if (!serviceSourceSha256 || typeof serviceSourceSha256 !== 'object'
      || Object.keys(serviceSourceSha256).some((path) => !/^(deps\.edn|src\/prf\/ratification\/[A-Za-z0-9_/-]+\.clj)$/.test(path))
      || Object.values(serviceSourceSha256).some((digest) => !/^[0-9a-f]{64}$/.test(digest))
      || REQUIRED_SERVICE_SOURCES.some((path) => !Object.hasOwn(serviceSourceSha256, path))) {
    throw new Error('SHA-256 pins for deps.edn and every ratification service source are required');
  }
  if (!trustedBootstrapKey || typeof trustedBootstrapKey.keyId !== 'string' || typeof trustedBootstrapKey.publicKey !== 'string') throw new Error('trusted ratification bootstrap key id and public key are required');
  const servicePath = resolve(serviceDirectory);

  return async (artifact, context) => {
    const sourceBytes = new Map();
    const actualPaths = ['deps.edn', ...await listServiceSources(servicePath)].sort();
    const configuredPaths = Object.keys(serviceSourceSha256).sort();
    if (actualPaths.length !== configuredPaths.length
        || actualPaths.some((path, index) => path !== configuredPaths[index])) {
      throw new Error('ratification service source pin list differs from the current source tree');
    }
    for (const path of actualPaths) {
      const source = await readFile(join(servicePath, path));
      const digest = createHash('sha256').update(source).digest('hex');
      if (digest !== serviceSourceSha256[path]) throw new Error('ratification verifier source pin mismatch for ' + path);
      sourceBytes.set(path, source.toString('utf8'));
    }
    const deps = sourceBytes.get('deps.edn');
    const pinned = [...deps.matchAll(/prf\/framework[\s\S]{0,160}?:git\/sha\s+"([0-9a-f]{40})"/g)].map((match) => match[1]);
    if (!pinned.includes(frameworkCommit)) throw new Error('ratification service does not pin the configured PRF framework commit');

    const expectedTarget = requireRoot(context.targetRoot, 'targetRoot');
    const expectedPolicy = requireRoot(context.policyRoot, 'policyRoot');
    const expectedEligibility = requireRoot(context.eligibilityRoot, 'eligibilityRoot');
    if (artifact?.schemaVersion !== 'prf/research-ratification-evidence-export.v1') throw new Error('unsupported PRF ratification evidence export');
    requireRoot(artifact.target?.root, 'export target root');
    requireRoot(artifact.policy?.root, 'export policy root');
    requireRoot(artifact.ratification?.root, 'export ratification root');
    requireField(artifact.target.root, expectedTarget, 'target root');
    requireField(artifact.policy.root, expectedPolicy, 'policy root');
    requireField(artifact.ratification.targetRoot, expectedTarget, 'ratification target root');
    requireField(artifact.ratification.policyRoot, expectedPolicy, 'ratification policy root');
    const expectedContributions = context.contributionRoots.map((root) => requireRoot(root, 'contributionRoot'));
    const exportedContributions = artifact.ratification.contributionRoots;
    if (!equalSet(expectedContributions, exportedContributions)) throw new Error('pinned PRF export contribution roots differ from supplied contributions');
    bindContributions(artifact.contributions, context.contributions);

    const directory = await mkdtemp(join(tmpdir(), 'prf-ratification-export-'));
    const artifactPath = join(directory, 'evidence-export.json');
    try {
      await writeFile(artifactPath, `${JSON.stringify(artifact)}\n`, { flag: 'wx', mode: 0o600 });
      let stdout;
      try {
        ({ stdout } = await execFileImpl(clojureExecutable, ['-M:verify-export', artifactPath], {
          cwd: servicePath, maxBuffer: 4 * 1024 * 1024, timeout: 120_000, windowsHide: true,
        }));
      } catch (error) {
        throw new Error(`pinned PRF ratification verifier failed: ${(error.stderr || error.message || 'process error').trim()}`);
      }
      let result;
      try { result = JSON.parse(String(stdout).trim()); }
      catch { throw new Error('pinned PRF ratification verifier returned malformed JSON'); }
      if (result['valid?'] !== true) throw new Error('pinned PRF ratification verifier rejected the evidence export');
      if (artifact.ratification.operationalAuthority !== false) throw new Error('research ratification must not grant operational authority');

      const authority = artifact.policyAuthority;
      const registration = artifact.roundRegistration;
      let policyAuthorityVerified = false;
      if (authority && registration) {
        requireField(authority.bootstrapKey?.keyId, trustedBootstrapKey.keyId, 'trusted bootstrap key id');
        requireField(authority.bootstrapKey?.publicKey, trustedBootstrapKey.publicKey, 'trusted bootstrap public key');
        requireField(registration['target/root'], expectedTarget, 'round-registration target root');
        requireField(registration['authority/policy-root'], expectedPolicy, 'round-registration policy root');
        requireField(registration['authority/membership-root'], expectedEligibility, 'eligibility membership root');
        policyAuthorityVerified = true;
      }

      const ratified = ['ratified', 'ratified-with-dissent'].includes(artifact.ratification.status);
      return {
        valid: true,
        status: ratified ? 'accepted' : artifact.ratification.status,
        targetRoot: artifact.ratification.targetRoot,
        policyRoot: artifact.ratification.policyRoot,
        contributionRoots: [...artifact.ratification.contributionRoots],
        root: artifact.ratification.root,
        operationalAuthority: artifact.ratification.operationalAuthority,
        policyAuthorityVerified,
        verifierCommit: frameworkCommit,
        verifierLimitations: result.limitations ?? [],
      };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
