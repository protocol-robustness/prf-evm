import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPinnedPrfRatificationVerifier } from './pinned-prf-ratification-verifier.mjs';

const root = (number) => `sha256:${number.toString(16).padStart(64, '0')}`;
const frameworkCommit = '2af2720448b3673caa3848d932486be3bc9d55bd';
const trustedBootstrapKey = { keyId: 'research-authority-root', publicKey: 'ed25519-public-key' };
const serviceSources = {
  'deps.edn': '{:deps {prf/framework {:git/url "https://example.invalid/prf" :git/sha "' + frameworkCommit + '"}}}\n',
  'src/prf/ratification/verify_export.clj': '(ns pinned.verify-export)\n',
  'src/prf/ratification/authority_transition.clj': '(ns pinned.authority-transition)\n',
  'src/prf/ratification/round_registration.clj': '(ns pinned.round-registration)\n',
  'src/prf/ratification/signed_intent.clj': '(ns pinned.signed-intent)\n',
};
const serviceSourceSha256 = Object.fromEntries(Object.entries(serviceSources).map(([path, source]) => [
  path, createHash('sha256').update(source).digest('hex'),
]));

function sample() {
  const targetRoot = root(1);
  const policyRoot = root(2);
  const eligibilityRoot = root(3);
  const contributions = [{
    contributionRoot: root(4), targetRoot, policyRoot, researcherId: 'researcher-a',
    signingKeyId: 'research-key-a', signature: 'signature-a', kind: 'approve',
  }];
  const artifact = {
    schemaVersion: 'prf/research-ratification-evidence-export.v1',
    target: { root: targetRoot }, policy: { root: policyRoot },
    contributions: [{
      contributionRoot: root(4), kind: 'approve',
      decision: { researcherId: 'researcher-a', signingKeyId: 'research-key-a', signature: { value: 'signature-a' } },
    }],
    ratification: {
      root: root(5), targetRoot, policyRoot, contributionRoots: [root(4)],
      status: 'ratified', operationalAuthority: false,
    },
    policyAuthority: { bootstrapKey: trustedBootstrapKey },
    roundRegistration: {
      'target/root': targetRoot, 'authority/policy-root': policyRoot,
      'authority/membership-root': eligibilityRoot,
    },
  };
  const context = { targetRoot, policyRoot, eligibilityRoot, contributionRoots: [root(4)], contributions };
  return { artifact, context };
}

async function serviceDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'prf-ratification-adapter-'));
  for (const [path, source] of Object.entries(serviceSources)) {
    const outputPath = join(directory, path);
    await mkdir(join(outputPath, '..'), { recursive: true });
    await writeFile(outputPath, source);
  }
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('pinned process adapter binds the exact export and returns accepted roots after verification', async (t) => {
  const service = await serviceDirectory(t);
  const { artifact, context } = sample();
  let invocation;
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256, trustedBootstrapKey,
    execFileImpl: async (command, args, options) => {
      invocation = { command, args, options, artifact: JSON.parse(await readFile(args[1], 'utf8')) };
      return { stdout: JSON.stringify({ 'valid?': true, limitations: [] }), stderr: '' };
    },
  });
  const result = await verify(artifact, context);
  assert.deepEqual(result, {
    valid: true, status: 'accepted', targetRoot: root(1), policyRoot: root(2),
    contributionRoots: [root(4)], root: root(5), operationalAuthority: false,
    policyAuthorityVerified: true, verifierCommit: frameworkCommit, verifierLimitations: [],
  });
  assert.equal(invocation.command, 'clojure');
  assert.deepEqual(invocation.args.slice(0, 1), ['-M:verify-export']);
  assert.equal(invocation.options.cwd, service);
  assert.equal(invocation.artifact.ratification.root, root(5));
  await assert.rejects(readFile(invocation.args[1]), { code: 'ENOENT' });
});

test('pinned process adapter refuses an export from an unpinned framework revision', async (t) => {
  const service = await serviceDirectory(t);
  const changedDeps = '{:deps {prf/framework {:git/sha "0000000000000000000000000000000000000000"}}}';
  await writeFile(join(service, 'deps.edn'), changedDeps);
  const changedPins = {
    ...serviceSourceSha256,
    'deps.edn': createHash('sha256').update(changedDeps).digest('hex'),
  };
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256: changedPins, trustedBootstrapKey,
    execFileImpl: async () => { throw new Error('must not execute'); },
  });
  const { artifact, context } = sample();
  await assert.rejects(verify(artifact, context), /does not pin the configured PRF framework commit/);
});

test('pinned process adapter refuses changed verifier source', async (t) => {
  const service = await serviceDirectory(t);
  await writeFile(join(service, 'src/prf/ratification/verify_export.clj'), '(ns attacker.verify-export)\n');
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256, trustedBootstrapKey,
    execFileImpl: async () => { throw new Error('must not execute'); },
  });
  const { artifact, context } = sample();
  await assert.rejects(verify(artifact, context), /source pin mismatch for src\/prf\/ratification\/verify_export\.clj/);
});

test('pinned process adapter rejects signer substitution and verifier failure', async (t) => {
  const service = await serviceDirectory(t);
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256, trustedBootstrapKey,
    execFileImpl: async () => ({ stdout: JSON.stringify({ 'valid?': false, limitations: [] }), stderr: '' }),
  });
  const altered = sample();
  altered.context.contributions[0].signingKeyId = 'attacker-key';
  await assert.rejects(verify(altered.artifact, altered.context), /signing-key identity/);
  const { artifact, context } = sample();
  await assert.rejects(verify(artifact, context), /rejected the evidence export/);
});

test('pinned process adapter rejects ratification that claims operational authority', async (t) => {
  const service = await serviceDirectory(t);
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256, trustedBootstrapKey,
    execFileImpl: async () => ({ stdout: JSON.stringify({ 'valid?': true, limitations: [] }), stderr: '' }),
  });
  const { artifact, context } = sample();
  artifact.ratification.operationalAuthority = true;
  await assert.rejects(verify(artifact, context), /must not grant operational authority/);
});

test('verified signatures without trusted policy authority remain unqualified', async (t) => {
  const service = await serviceDirectory(t);
  const verify = createPinnedPrfRatificationVerifier({
    serviceDirectory: service, frameworkCommit, serviceSourceSha256, trustedBootstrapKey,
    execFileImpl: async () => ({ stdout: JSON.stringify({ 'valid?': true, limitations: ['keys not independently authoritative'] }), stderr: '' }),
  });
  const { artifact, context } = sample();
  delete artifact.policyAuthority;
  delete artifact.roundRegistration;
  const result = await verify(artifact, context);
  assert.equal(result.valid, true);
  assert.equal(result.status, 'accepted');
  assert.equal(result.policyAuthorityVerified, false);
  assert.deepEqual(result.verifierLimitations, ['keys not independently authoritative']);
});
