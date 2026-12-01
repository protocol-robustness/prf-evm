import { createHash } from 'node:crypto';
import { cidRawSha256 } from './artifact-retrieval-receipt.mjs';

const ROOT = /^sha256:[0-9a-f]{64}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const MANIFEST_SCHEMA = 'prf/artifact-manifest.v1';
const MANIFEST_DOMAIN = 'prf.artifact-manifest.v1\n';

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function compareArtifactRoot(left, right) {
  return left.artifactRoot < right.artifactRoot ? -1 : left.artifactRoot > right.artifactRoot ? 1 : 0;
}

function canonicalArtifact(artifact, index) {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) throw new Error(`artifacts[${index}] must be an object`);
  const allowedFields = new Set(['artifactRoot', 'cid', 'byteLength', 'byteDigest']);
  if (Object.keys(artifact).some((key) => !allowedFields.has(key))) throw new Error(`artifacts[${index}] has unknown fields`);
  const artifactRoot = artifact.artifactRoot;
  if (typeof artifactRoot !== 'string' || !ROOT.test(artifactRoot)) throw new Error(`artifacts[${index}].artifactRoot must be a lowercase sha256 root`);
  if (!Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 0) throw new Error(`artifacts[${index}].byteLength must be a non-negative safe integer`);
  if (typeof artifact.byteDigest !== 'string' || !DIGEST.test(artifact.byteDigest)) throw new Error(`artifacts[${index}].byteDigest must be a lowercase SHA-256 digest`);
  if (artifactRoot !== `sha256:${artifact.byteDigest}`) throw new Error(`artifacts[${index}] root and byteDigest differ`);
  if (typeof artifact.cid !== 'string' || cidRawSha256(artifact.cid) !== artifact.byteDigest) throw new Error(`artifacts[${index}] CID does not map to its byteDigest`);
  return {
    artifactRoot,
    cid: artifact.cid,
    byteLength: artifact.byteLength,
    byteDigest: artifact.byteDigest,
  };
}

export function computeArtifactManifestRoot(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new Error('artifact manifest must contain at least one artifact');
  const canonicalArtifacts = artifacts.map(canonicalArtifact).sort(compareArtifactRoot);
  if (new Set(canonicalArtifacts.map(({ artifactRoot }) => artifactRoot)).size !== canonicalArtifacts.length) throw new Error('artifact manifest roots must be unique');
  const payload = { schema: MANIFEST_SCHEMA, artifacts: canonicalArtifacts };
  return `sha256:${sha256(Buffer.from(MANIFEST_DOMAIN + canonicalJson(payload), 'utf8'))}`;
}

export function createArtifactManifest(artifacts) {
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new Error('artifact manifest must contain at least one artifact');
  const canonicalArtifacts = artifacts.map(canonicalArtifact).sort(compareArtifactRoot);
  const manifestRoot = computeArtifactManifestRoot(canonicalArtifacts);
  return { schema: MANIFEST_SCHEMA, manifestRoot, artifacts: canonicalArtifacts };
}

export function computeNetworkBootstrapRoot(bootstrap) {
  if (!bootstrap || typeof bootstrap !== 'object' || Array.isArray(bootstrap)) throw new Error('bootstrap object is required');
  return `sha256:${sha256(Buffer.from(canonicalJson(bootstrap), 'utf8'))}`;
}

/** Verify the complete manifest against the artifact root pinned in a trusted bootstrap. */
export function verifyArtifactManifest(manifest, trustedBootstrap) {
  if (manifest?.schema !== MANIFEST_SCHEMA) throw new Error('unsupported artifact manifest schema');
  if (!trustedBootstrap || typeof trustedBootstrap !== 'object') throw new Error('trusted bootstrap is required');
  if (trustedBootstrap.schema !== 'prf/network-bootstrap.v1') throw new Error('trusted bootstrap schema is unsupported');
  const { schema: _schema, manifestRoot, artifacts, ...extra } = manifest;
  if (Object.keys(extra).length !== 0) throw new Error('artifact manifest has unknown fields');
  if (!ROOT.test(manifestRoot ?? '')) throw new Error('manifestRoot must be a lowercase sha256 root');
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new Error('artifact manifest must contain at least one artifact');
  const canonicalArtifacts = artifacts.map(canonicalArtifact).sort(compareArtifactRoot);
  if (new Set(canonicalArtifacts.map(({ artifactRoot }) => artifactRoot)).size !== canonicalArtifacts.length) throw new Error('artifact manifest roots must be unique');
  const computedRoot = computeArtifactManifestRoot(canonicalArtifacts);
  if (manifestRoot !== computedRoot) throw new Error('artifact manifest root does not match its complete canonical contents');
  if (trustedBootstrap.artifactManifestRoot !== manifestRoot) throw new Error('artifact manifest root is not pinned by the trusted bootstrap');
  return {
    manifestRoot,
    artifactRoots: canonicalArtifacts.map(({ artifactRoot }) => artifactRoot),
  };
}

/** Resolve a trusted bootstrap by its authenticated root before verifying its manifest. */
export function bindArtifactManifestVerifier(loadTrustedBootstrap) {
  if (typeof loadTrustedBootstrap !== 'function') throw new Error('trusted bootstrap loader is required');
  return async (manifest, bootstrapRoot) => {
    if (!ROOT.test(bootstrapRoot ?? '')) return false;
    const bootstrap = await loadTrustedBootstrap(bootstrapRoot);
    if (!bootstrap || computeNetworkBootstrapRoot(bootstrap) !== bootstrapRoot) return false;
    try {
      const body = manifest?.manifest ?? manifest;
      const verified = verifyArtifactManifest(body, bootstrap);
      if (manifest?.manifest != null) {
        if (manifest.manifestRoot !== verified.manifestRoot) return false;
        if (!Array.isArray(manifest.artifactRoots) || [...manifest.artifactRoots].sort().join('|') !== [...verified.artifactRoots].sort().join('|')) return false;
      }
      return true;
    } catch {
      return false;
    }
  };
}
