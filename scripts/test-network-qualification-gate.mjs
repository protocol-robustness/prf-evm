import test from 'node:test';
import assert from 'node:assert/strict';
import { computeNetworkQualificationAttemptRecordRoot, computeNetworkQualificationAttemptRoot, computeNetworkQualificationRoot, evaluateNetworkPilotQualification, qualifyNetworkPilot, QUALIFICATION_FREEZE_ROOT, REQUIRED_NEGATIVE_TESTS } from './network-qualification-gate.mjs';
import { bindArtifactManifestVerifier, computeNetworkBootstrapRoot, createArtifactManifest } from './artifact-manifest.mjs';
import { REQUIRED_NETWORK_CONTRACT_ROLES } from './verify-network-bootstrap.mjs';
import { createHash } from 'node:crypto';

const root = (n) => `sha256:${n.toString(16).padStart(64, '0')}`;
const hex = (char) => `0x${char.repeat(64)}`;
const refreshRoot = (value) => { value.qualificationRoot = computeNetworkQualificationRoot(value); return value; };

function bundle() {
  const result = {
    schema: 'prf/network-pilot-qualification.v1',
    freezeRoot: QUALIFICATION_FREEZE_ROOT,
    qualificationRoot: root(50),
    implementerIdentity: 'implementation-operator',
    sourcePins: { evmCommit: 'a'.repeat(40), prfCommit: 'b'.repeat(40) },
    bootstrapRoot: root(1),
    artifactManifest: { manifestRoot: root(19), artifactRoots: [root(15)] },
    storageOperators: [
      { identity: 'storage-a', independenceGroup: 'storage-operator-a' },
      { identity: 'storage-b', independenceGroup: 'storage-operator-b' },
    ],
    headSources: [
      { identity: 'source-a', independenceGroup: 'source-operator-a' },
      { identity: 'source-b', independenceGroup: 'source-operator-b' },
    ],
    deployment: {
      chainId: '84532', genesisBlockHash: hex('1'), prfGenesisRoot: root(2),
      contracts: REQUIRED_NETWORK_CONTRACT_ROLES.map((role, index) => ({
        role, address: `0x${(index + 1).toString(16).padStart(40, '0')}`, runtimeCodeHash: hex('2'),
      })),
    },
    nodes: [
      { identity: 'node-a', independenceGroup: 'operator-a', trustedGenesisRoot: root(2), stateRoot: root(3), eventManifestRoot: root(4), checkpointRoot: root(5), eventRangeReceiptRoot: root(6), completeFinalizedRange: true, reconstructionReceiptRoot: root(7) },
      { identity: 'node-b', independenceGroup: 'operator-b', trustedGenesisRoot: root(2), stateRoot: root(3), eventManifestRoot: root(4), checkpointRoot: root(5), eventRangeReceiptRoot: root(8), completeFinalizedRange: true, reconstructionReceiptRoot: root(9) },
    ],
    artifactRetrievals: [
      { receiptRoot: root(10), artifactRoot: root(15), nodeIdentity: 'storage-a', freshClient: true, originOffline: true, primaryStorageOffline: true },
      { receiptRoot: root(11), artifactRoot: root(15), nodeIdentity: 'storage-b', freshClient: true, originOffline: true, primaryStorageOffline: true },
    ],
    operationalEvidence: { originOffline: root(12), primaryStorageOffline: root(13), deploymentPreflightApproval: root(14) },
    negativeTests: REQUIRED_NEGATIVE_TESTS.map((name, i) => ({ name, result: 'passed', receiptRoot: root(20 + i) })),
    independentReviewer: { identity: 'independent-reviewer', signingKeyId: 'review-key', signature: 'signature' },
    realFunds: false,
    productionSecurityAcceptance: false,
  };
  result.qualificationRoot = computeNetworkQualificationRoot(result);
  return result;
}

const verifiers = {
  verifyDeployment: async () => true,
  verifyNode: async () => true,
  verifyEvidence: async () => true,
  verifyArtifactManifest: async () => true,
  verifyReviewerSignature: async (reviewer, payload, qualificationRoot) => reviewer.identity === 'independent-reviewer' && payload.freezeRoot === QUALIFICATION_FREEZE_ROOT && qualificationRoot === payload.qualificationRoot,
};

test('qualification receipt requires matching independent nodes and all evidence', async () => {
  const receipt = await qualifyNetworkPilot(bundle(), verifiers);
  assert.equal(receipt.status, 'qualified-testnet-pilot');
  assert.equal(receipt.qualificationRoot, computeNetworkQualificationRoot(bundle()));
  assert.equal(receipt.realFunds, false);
  assert.equal(receipt.productionSecurityAcceptance, false);
  assert.equal(receipt.checkpointRoot, root(5));
  assert.equal(Object.keys(receipt.negativeTestRoots).length, REQUIRED_NEGATIVE_TESTS.length);
});

test('qualification attempt records blocked rework against the exact input without issuing a success receipt', async () => {
  const incomplete = bundle();
  incomplete.nodes[0].completeFinalizedRange = false;
  refreshRoot(incomplete);
  const blocked = await evaluateNetworkPilotQualification(incomplete, verifiers);
  assert.equal(blocked.schema, 'prf/network-pilot-qualification-attempt.v1');
  assert.equal(blocked.status, 'blocked/rework');
  assert.equal(blocked.attemptRoot, computeNetworkQualificationAttemptRoot(incomplete));
  assert.equal(blocked.qualificationRoot, null);
  assert.equal(blocked.qualificationReceipt, null);
  assert.match(blocked.reason, /complete finalized event range/);
  assert.equal(blocked.productionSecurityAcceptance, false);
  assert.equal(blocked.attemptRecordRoot, computeNetworkQualificationAttemptRecordRoot(blocked));
  assert.notEqual(computeNetworkQualificationAttemptRecordRoot({ ...blocked, status: 'qualified-testnet-pilot' }), blocked.attemptRecordRoot);

  const qualified = await evaluateNetworkPilotQualification(bundle(), verifiers);
  assert.equal(qualified.status, 'qualified-testnet-pilot');
  assert.ok(qualified.qualificationReceipt);
  assert.equal(qualified.attemptRoot, computeNetworkQualificationAttemptRoot(bundle()));
  assert.equal(qualified.attemptRecordRoot, computeNetworkQualificationAttemptRecordRoot(qualified));
});

test('qualification root binds every bundle field and reviewer identity', async () => {
  const altered = bundle();
  altered.deployment.genesisBlockHash = hex('9');
  await assert.rejects(qualifyNetworkPilot(altered, verifiers), /qualification root does not match canonical bundle contents/);
  const changedReviewer = bundle();
  changedReviewer.independentReviewer.signingKeyId = 'different-key';
  await assert.rejects(qualifyNetworkPilot(changedReviewer, verifiers), /qualification root does not match canonical bundle contents/);
  const changedSignature = bundle();
  changedSignature.independentReviewer.signature = 'different-signature';
  assert.equal(computeNetworkQualificationRoot(changedSignature), changedSignature.qualificationRoot);
});

test('qualification requires the complete unique foundation deployment closure', async () => {
  const missingRole = bundle();
  missingRole.deployment.contracts.pop();
  refreshRoot(missingRole);
  await assert.rejects(qualifyNetworkPilot(missingRole, verifiers), /full foundation deployment closure/);
  const duplicateRole = bundle();
  duplicateRole.deployment.contracts[1].role = duplicateRole.deployment.contracts[0].role;
  refreshRoot(duplicateRole);
  await assert.rejects(qualifyNetworkPilot(duplicateRole, verifiers), /roles and addresses must be unique/);
  const duplicateAddress = bundle();
  duplicateAddress.deployment.contracts[1].address = duplicateAddress.deployment.contracts[0].address;
  refreshRoot(duplicateAddress);
  await assert.rejects(qualifyNetworkPilot(duplicateAddress, verifiers), /roles and addresses must be unique/);
  const zeroAddress = bundle();
  zeroAddress.deployment.contracts[0].address = `0x${'0'.repeat(40)}`;
  refreshRoot(zeroAddress);
  await assert.rejects(qualifyNetworkPilot(zeroAddress, verifiers), /deployment address must be nonzero/);
});

test('qualification fails on node disagreement, shared operators, or incomplete ranges', async () => {
  const disagreement = refreshRoot(bundle()); disagreement.nodes[1].stateRoot = root(30); refreshRoot(disagreement);
  await assert.rejects(qualifyNetworkPilot(disagreement, verifiers), /disagree on stateRoot/);
  const sameGroup = refreshRoot(bundle()); sameGroup.nodes[1].independenceGroup = sameGroup.nodes[0].independenceGroup; refreshRoot(sameGroup);
  await assert.rejects(qualifyNetworkPilot(sameGroup, verifiers), /independence groups must be distinct/);
  const incomplete = refreshRoot(bundle()); incomplete.nodes[1].completeFinalizedRange = false; refreshRoot(incomplete);
  await assert.rejects(qualifyNetworkPilot(incomplete, verifiers), /complete finalized event range/);
});

test('qualification fails on missing outage evidence or a mandatory negative test', async () => {
  const onlineOrigin = refreshRoot(bundle()); onlineOrigin.artifactRetrievals[0].originOffline = false; refreshRoot(onlineOrigin);
  await assert.rejects(qualifyNetworkPilot(onlineOrigin, verifiers), /origin and primary storage offline/);
  const missingNegative = refreshRoot(bundle()); missingNegative.negativeTests.pop(); refreshRoot(missingNegative);
  await assert.rejects(qualifyNetworkPilot(missingNegative, verifiers), /missing mandatory negative tests/);
  const sharedNegativeEvidence = bundle();
  sharedNegativeEvidence.negativeTests[1].receiptRoot = sharedNegativeEvidence.negativeTests[0].receiptRoot;
  refreshRoot(sharedNegativeEvidence);
  await assert.rejects(qualifyNetworkPilot(sharedNegativeEvidence, verifiers), /distinct evidence root/);
});

test('qualification requires every artifact to be retrieved from two distinct replicas', async () => {
  const incomplete = refreshRoot(bundle());
  incomplete.artifactManifest.artifactRoots.push(root(99));
  refreshRoot(incomplete);
  await assert.rejects(qualifyNetworkPilot(incomplete, verifiers), /each manifest artifact must be retrieved from two distinct replica nodes/);
  const unlisted = refreshRoot(bundle());
  unlisted.artifactRetrievals[1].artifactRoot = root(99);
  refreshRoot(unlisted);
  await assert.rejects(qualifyNetworkPilot(unlisted, verifiers), /outside the pinned manifest/);
  await assert.rejects(qualifyNetworkPilot(bundle(), { ...verifiers, verifyArtifactManifest: async () => false }), /artifact manifest is not complete and pinned/);
});

test('qualification accepts only a complete manifest bound by the exact trusted bootstrap', async () => {
  const bytes = Buffer.from('qualification artifact');
  const digest = createHash('sha256').update(bytes).digest();
  const varint = (number) => {
    const out = [];
    while (number >= 128) { out.push((number & 0x7f) | 0x80); number >>>= 7; }
    out.push(number);
    return out;
  };
  const base32 = (value) => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let bits = 0; let accumulator = 0; let encoded = 'b';
    for (const byte of value) {
      accumulator = (accumulator << 8) | byte; bits += 8;
      while (bits >= 5) { bits -= 5; encoded += alphabet[(accumulator >> bits) & 31]; }
    }
    if (bits > 0) encoded += alphabet[(accumulator << (5 - bits)) & 31];
    return encoded;
  };
  const artifactRoot = `sha256:${digest.toString('hex')}`;
  const manifest = createArtifactManifest([{
    artifactRoot,
    cid: base32(Buffer.from([...varint(1), ...varint(0x55), ...varint(0x12), ...varint(32), ...digest])),
    byteLength: bytes.length,
    byteDigest: digest.toString('hex'),
  }]);
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };
  const bootstrapRoot = computeNetworkBootstrapRoot(bootstrap);
  const input = bundle();
  input.bootstrapRoot = bootstrapRoot;
  input.artifactManifest = {
    manifestRoot: manifest.manifestRoot,
    artifactRoots: manifest.artifacts.map(({ artifactRoot: root }) => root),
    manifest,
  };
  input.artifactRetrievals = input.artifactRetrievals.map((retrieval) => ({ ...retrieval, artifactRoot }));
  refreshRoot(input);
  const trustedVerifier = {
    ...verifiers,
    verifyArtifactManifest: bindArtifactManifestVerifier(async (requestedRoot) => requestedRoot === bootstrapRoot ? bootstrap : null),
  };
  const receipt = await qualifyNetworkPilot(input, trustedVerifier);
  assert.equal(receipt.artifactManifestRoot, manifest.manifestRoot);

  const altered = structuredClone(input);
  altered.artifactManifest.manifest.artifacts[0].byteLength += 1;
  refreshRoot(altered);
  await assert.rejects(qualifyNetworkPilot(altered, trustedVerifier), /artifact manifest is not complete and pinned/);
});

test('qualification rejects structured negative results from every injected verifier', async () => {
  const cases = [
    ['verifyDeployment', /deployment receipt verifier rejected/],
    ['verifyNode', /node receipt rejected/],
    ['verifyArtifactManifest', /artifact manifest is not complete and pinned/],
    ['verifyEvidence', /artifact retrieval evidence was rejected/],
    ['verifyReviewerSignature', /independent reviewer signature verification failed/],
  ];
  for (const [name, expected] of cases) {
    const failing = { ...verifiers, [name]: async () => ({ valid: false }) };
    await assert.rejects(qualifyNetworkPilot(bundle(), failing), expected, `${name} must reject {valid:false}`);
  }
  const artifactRetrievalEvidence = {
    ...verifiers,
    verifyEvidence: async (_root, claim) => claim === 'artifact-retrieval' ? { valid: false } : true,
  };
  await assert.rejects(qualifyNetworkPilot(bundle(), artifactRetrievalEvidence), /artifact retrieval evidence was rejected/);
  const negativeTestEvidence = {
    ...verifiers,
    verifyEvidence: async (_root, claim) => claim.startsWith('negative-test:') ? { valid: false } : true,
  };
  await assert.rejects(qualifyNetworkPilot(bundle(), negativeTestEvidence), /mandatory negative test failed/);
});

test('qualification fails when independent review is not actually independent or valid', async () => {
  const sameOperator = bundle(); sameOperator.independentReviewer.identity = sameOperator.implementerIdentity; refreshRoot(sameOperator);
  await assert.rejects(qualifyNetworkPilot(sameOperator, verifiers), /separate identity/);
  const storageOperator = bundle(); storageOperator.independentReviewer.identity = 'storage-a'; refreshRoot(storageOperator);
  await assert.rejects(qualifyNetworkPilot(storageOperator, verifiers), /separate identity/);
  await assert.rejects(qualifyNetworkPilot(bundle(), { ...verifiers, verifyReviewerSignature: async () => false }), /reviewer signature verification failed/);
});
