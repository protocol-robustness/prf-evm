import { createHash } from 'node:crypto';
import { REQUIRED_NETWORK_CONTRACT_ROLES } from './verify-network-bootstrap.mjs';

const ROOT = /^sha256:[0-9a-f]{64}$/;
const HEX_HASH = /^0x[0-9a-f]{64}$/i;
export const QUALIFICATION_FREEZE_ROOT = 'sha256:bc0ef134cf227f5fc99a78cd468b17c4ee3826d9c08996f31bb5daad09181c1d';
const QUALIFICATION_DOMAIN = 'prf.network-pilot-qualification.v1\n';
const QUALIFICATION_ATTEMPT_DOMAIN = 'prf.network-pilot-qualification-attempt.v1\n';
const QUALIFICATION_ATTEMPT_RECORD_DOMAIN = 'prf.network-pilot-qualification-attempt-record.v1\n';

export const REQUIRED_NEGATIVE_TESTS = [
  'unauthorizedUpdates',
  'staleAndCompetingCheckpoints',
  'duplicateSignatures',
  'duplicateOperationEffects',
  'wrongDomainOrPolicySubstitution',
  'missingOrCorruptArtifacts',
  'observerRestartAndReorg',
  'invalidationAndRecovery',
];

function requireRoot(value, label) {
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`${label} must be a lowercase sha256 root`);
}

function verifierAccepted(result) {
  return result === true || (result !== null && typeof result === 'object' && result.valid === true);
}

function canonicalJson(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number' && Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new Error('qualification bundle contains a non-canonical JSON value');
}

export function computeNetworkQualificationRoot(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) throw new Error('qualification bundle object is required');
  const { qualificationRoot: _qualificationRoot, independentReviewer, ...contents } = bundle;
  if (!independentReviewer || typeof independentReviewer !== 'object' || Array.isArray(independentReviewer)) {
    throw new Error('independent reviewer identity is required to compute qualification root');
  }
  const { signature: _signature, ...reviewerIdentity } = independentReviewer;
  const payload = { ...contents, independentReviewer: reviewerIdentity };
  const digest = createHash('sha256').update(QUALIFICATION_DOMAIN + canonicalJson(payload), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

export function computeNetworkQualificationAttemptRoot(bundle) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) throw new Error('qualification attempt bundle object is required');
  const digest = createHash('sha256').update(QUALIFICATION_ATTEMPT_DOMAIN + canonicalJson(bundle), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

export function computeNetworkQualificationAttemptRecordRoot(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('qualification attempt record object is required');
  const { attemptRecordRoot: _attemptRecordRoot, ...contents } = record;
  const digest = createHash('sha256').update(QUALIFICATION_ATTEMPT_RECORD_DOMAIN + canonicalJson(contents), 'utf8').digest('hex');
  return `sha256:${digest}`;
}

export async function qualifyNetworkPilot(bundle, verifiers) {
  if (bundle?.schema !== 'prf/network-pilot-qualification.v1') throw new Error('unsupported qualification bundle schema');
  if (bundle.freezeRoot !== QUALIFICATION_FREEZE_ROOT) throw new Error('qualification bundle is not bound to the frozen network specification');
  requireRoot(bundle.qualificationRoot, 'qualificationRoot');
  if (computeNetworkQualificationRoot(bundle) !== bundle.qualificationRoot) throw new Error('qualification root does not match canonical bundle contents');
  if (!bundle.implementerIdentity || !bundle.deployment || bundle.deployment.chainId !== '84532') throw new Error('Base Sepolia deployment identity is required');
  if (!HEX_HASH.test(bundle.deployment.genesisBlockHash ?? '')) throw new Error('Base Sepolia genesis hash is required');
  requireRoot(bundle.deployment.prfGenesisRoot, 'deployment.prfGenesisRoot');
  if (!Array.isArray(bundle.deployment.contracts) || bundle.deployment.contracts.length < REQUIRED_NETWORK_CONTRACT_ROLES.length) throw new Error('full foundation deployment closure is required');
  const deploymentRoles = new Set();
  const deploymentAddresses = new Set();
  for (const contract of bundle.deployment.contracts) {
    if (!contract.role || !/^0x[0-9a-f]{40}$/i.test(contract.address ?? '') || !HEX_HASH.test(contract.runtimeCodeHash ?? '')) throw new Error('each deployed contract needs a role, address, and runtime code hash');
    if (/^0x0{40}$/i.test(contract.address)) throw new Error(`${contract.role} deployment address must be nonzero`);
    const address = contract.address.toLowerCase();
    if (deploymentRoles.has(contract.role) || deploymentAddresses.has(address)) throw new Error('deployed contract roles and addresses must be unique');
    deploymentRoles.add(contract.role);
    deploymentAddresses.add(address);
  }
  const missingRoles = REQUIRED_NETWORK_CONTRACT_ROLES.filter((role) => !deploymentRoles.has(role));
  if (missingRoles.length) throw new Error(`deployment receipt is missing required roles: ${missingRoles.join(', ')}`);
  if (!/^[0-9a-f]{40}$/.test(bundle.sourcePins?.evmCommit ?? '') || !/^[0-9a-f]{40}$/.test(bundle.sourcePins?.prfCommit ?? '')) throw new Error('EVM and PRF source commits must be pinned');
  if (bundle.realFunds !== false || bundle.productionSecurityAcceptance !== false) throw new Error('pilot must use no real funds and must not claim production security acceptance');
  requireRoot(bundle.bootstrapRoot, 'bootstrapRoot');
  if (typeof verifiers?.verifyDeployment !== 'function' || typeof verifiers?.verifyNode !== 'function' || typeof verifiers?.verifyEvidence !== 'function' || typeof verifiers?.verifyArtifactManifest !== 'function' || typeof verifiers?.verifyReviewerSignature !== 'function') {
    throw new Error('independent deployment, node, evidence, artifact-manifest, and reviewer verifiers are required');
  }
  if (!verifierAccepted(await verifiers.verifyDeployment(bundle.deployment, bundle.bootstrapRoot))) throw new Error('deployment receipt verifier rejected the deployment');
  const configuredOperators = new Set([bundle.implementerIdentity]);
  for (const [label, operators] of [['storage', bundle.storageOperators], ['head-source', bundle.headSources]]) {
    if (!Array.isArray(operators) || operators.length < 2) throw new Error(`two configured ${label} operators are required`);
    const identities = new Set();
    const groups = new Set();
    for (const operator of operators) {
      if (!operator.identity || !operator.independenceGroup || identities.has(operator.identity) || groups.has(operator.independenceGroup)) throw new Error(`${label} operators need distinct identities and independence groups`);
      identities.add(operator.identity);
      groups.add(operator.independenceGroup);
      configuredOperators.add(operator.identity);
    }
  }
  if (!Array.isArray(bundle.nodes) || bundle.nodes.length < 2) throw new Error('two independent node reconstruction receipts are required');
  const nodeIds = new Set();
  const groups = new Set();
  for (const node of bundle.nodes) {
    requireRoot(node.reconstructionReceiptRoot, 'node.reconstructionReceiptRoot');
    requireRoot(node.stateRoot, 'node.stateRoot');
    requireRoot(node.eventManifestRoot, 'node.eventManifestRoot');
    requireRoot(node.checkpointRoot, 'node.checkpointRoot');
    requireRoot(node.eventRangeReceiptRoot, 'node.eventRangeReceiptRoot');
    if (node.completeFinalizedRange !== true) throw new Error('node did not attest reconstruction of the complete finalized event range');
    if (!node.identity || !node.independenceGroup || nodeIds.has(node.identity) || groups.has(node.independenceGroup)) throw new Error('node identities and independence groups must be distinct');
    if (node.trustedGenesisRoot !== bundle.deployment.prfGenesisRoot) throw new Error('node reconstruction used a different or unpinned PRF genesis');
    if (!verifierAccepted(await verifiers.verifyNode(node, bundle.bootstrapRoot))) throw new Error(`node receipt rejected for ${node.identity}`);
    nodeIds.add(node.identity);
    groups.add(node.independenceGroup);
    configuredOperators.add(node.identity);
  }
  for (const field of ['stateRoot', 'eventManifestRoot', 'checkpointRoot']) {
    if (new Set(bundle.nodes.map((node) => node[field])).size !== 1) throw new Error(`independent nodes disagree on ${field}`);
  }
  if (!Array.isArray(bundle.artifactRetrievals) || bundle.artifactRetrievals.length < 2) throw new Error('two fresh-client artifact retrieval receipts are required');
  const artifactManifest = bundle.artifactManifest;
  requireRoot(artifactManifest?.manifestRoot, 'artifactManifest.manifestRoot');
  if (!Array.isArray(artifactManifest.artifactRoots) || artifactManifest.artifactRoots.length === 0) throw new Error('artifact manifest must pin a non-empty root list');
  const manifestArtifactRoots = new Set();
  for (const root of artifactManifest.artifactRoots) {
    requireRoot(root, 'artifactManifest.artifactRoots[]');
    if (manifestArtifactRoots.has(root)) throw new Error('artifact manifest roots must be unique');
    manifestArtifactRoots.add(root);
  }
  if (!verifierAccepted(await verifiers.verifyArtifactManifest(artifactManifest, bundle.bootstrapRoot))) throw new Error('artifact manifest is not complete and pinned by the trusted bootstrap');
  const retrievalNodes = new Set();
  const retrievalNodesByArtifact = new Map();
  const retrievalReceiptRoots = new Set();
  for (const receipt of bundle.artifactRetrievals) {
    requireRoot(receipt.receiptRoot, 'artifactRetrieval.receiptRoot');
    requireRoot(receipt.artifactRoot, 'artifactRetrieval.artifactRoot');
    if (!manifestArtifactRoots.has(receipt.artifactRoot)) throw new Error('artifact retrieval references a root outside the pinned manifest');
    if (retrievalReceiptRoots.has(receipt.receiptRoot)) throw new Error('artifact retrieval receipt roots must be unique');
    retrievalReceiptRoots.add(receipt.receiptRoot);
    if (!receipt.nodeIdentity || receipt.freshClient !== true || receipt.originOffline !== true || receipt.primaryStorageOffline !== true) throw new Error('fresh-client artifact retrieval must be tested with the origin and primary storage offline');
    if (!verifierAccepted(await verifiers.verifyEvidence(receipt.receiptRoot, 'artifact-retrieval'))) throw new Error('artifact retrieval evidence was rejected');
    retrievalNodes.add(receipt.nodeIdentity);
    const artifactNodes = retrievalNodesByArtifact.get(receipt.artifactRoot) ?? new Set();
    artifactNodes.add(receipt.nodeIdentity);
    retrievalNodesByArtifact.set(receipt.artifactRoot, artifactNodes);
  }
  if (retrievalNodes.size < 2) throw new Error('fresh-client retrievals must succeed from two replica nodes');
  if ([...manifestArtifactRoots].some((root) => (retrievalNodesByArtifact.get(root)?.size ?? 0) < 2)) throw new Error('each manifest artifact must be retrieved from two distinct replica nodes');
  const storageOperatorIds = new Set(bundle.storageOperators.map(({ identity }) => identity));
  if ([...retrievalNodes].some((identity) => !storageOperatorIds.has(identity))) throw new Error('artifact retrieval came from an unconfigured storage operator');
  for (const claim of ['originOffline', 'primaryStorageOffline', 'deploymentPreflightApproval']) {
    const root = bundle.operationalEvidence?.[claim];
    requireRoot(root, `operationalEvidence.${claim}`);
  if (!verifierAccepted(await verifiers.verifyEvidence(root, claim))) throw new Error(`${claim} evidence was rejected`);
  }
  if (!Array.isArray(bundle.negativeTests)) throw new Error('mandatory negative-test receipts are required');
  const negativeByName = new Map();
  const negativeReceiptRoots = new Set();
  for (const item of bundle.negativeTests) {
    if (negativeByName.has(item.name) || !REQUIRED_NEGATIVE_TESTS.includes(item.name)) throw new Error('negative-test names must be known and unique');
    requireRoot(item.receiptRoot, `negativeTests.${item.name}.receiptRoot`);
    if (negativeReceiptRoots.has(item.receiptRoot)) throw new Error('each mandatory negative test must have a distinct evidence root');
    if (item.result !== 'passed' || !verifierAccepted(await verifiers.verifyEvidence(item.receiptRoot, `negative-test:${item.name}`))) throw new Error(`mandatory negative test failed: ${item.name}`);
    negativeByName.set(item.name, item.receiptRoot);
    negativeReceiptRoots.add(item.receiptRoot);
  }
  const missingTests = REQUIRED_NEGATIVE_TESTS.filter((name) => !negativeByName.has(name));
  if (missingTests.length) throw new Error(`missing mandatory negative tests: ${missingTests.join(', ')}`);

  const reviewer = bundle.independentReviewer;
  if (!reviewer?.identity || !reviewer.signingKeyId || !reviewer.signature || configuredOperators.has(reviewer.identity)) {
    throw new Error('reviewer must be a separate identity from implementer and node operators');
  }
  const { signature: _signature, ...reviewerWithoutSignature } = reviewer;
  const reviewerPayload = { ...bundle, independentReviewer: reviewerWithoutSignature };
  if (!verifierAccepted(await verifiers.verifyReviewerSignature(reviewer, reviewerPayload, bundle.qualificationRoot))) throw new Error('independent reviewer signature verification failed');

  return {
    schema: 'prf/network-pilot-qualification-receipt.v1',
    status: 'qualified-testnet-pilot',
    qualificationRoot: bundle.qualificationRoot,
    freezeRoot: bundle.freezeRoot,
    bootstrapRoot: bundle.bootstrapRoot,
    artifactManifestRoot: artifactManifest.manifestRoot,
    artifactRoots: [...manifestArtifactRoots],
    chainId: bundle.deployment.chainId,
    genesisBlockHash: bundle.deployment.genesisBlockHash.toLowerCase(),
    stateRoot: bundle.nodes[0].stateRoot,
    eventManifestRoot: bundle.nodes[0].eventManifestRoot,
    checkpointRoot: bundle.nodes[0].checkpointRoot,
    nodeReceiptRoots: bundle.nodes.map(({ reconstructionReceiptRoot }) => reconstructionReceiptRoot),
    artifactRetrievalRoots: bundle.artifactRetrievals.map(({ receiptRoot }) => receiptRoot),
    negativeTestRoots: Object.fromEntries(negativeByName),
    reviewerIdentity: reviewer.identity,
    operationalEvidenceRoots: bundle.operationalEvidence,
    realFunds: false,
    productionSecurityAcceptance: false,
    limitation: 'qualification is limited to this pinned testnet pilot and its verified evidence window',
  };
}

export async function evaluateNetworkPilotQualification(bundle, verifiers) {
  const attemptRoot = computeNetworkQualificationAttemptRoot(bundle);
  try {
    const qualificationReceipt = await qualifyNetworkPilot(bundle, verifiers);
    const record = {
      schema: 'prf/network-pilot-qualification-attempt.v1',
      status: 'qualified-testnet-pilot',
      attemptRoot,
      qualificationRoot: qualificationReceipt.qualificationRoot,
      qualificationReceipt,
      reason: null,
      realFunds: false,
      productionSecurityAcceptance: false,
    };
    record.attemptRecordRoot = computeNetworkQualificationAttemptRecordRoot(record);
    return record;
  } catch (error) {
    const record = {
      schema: 'prf/network-pilot-qualification-attempt.v1',
      status: 'blocked/rework',
      attemptRoot,
      qualificationRoot: null,
      qualificationReceipt: null,
      reason: error instanceof Error ? error.message : 'qualification failed for an unknown reason',
      realFunds: false,
      productionSecurityAcceptance: false,
    };
    record.attemptRecordRoot = computeNetworkQualificationAttemptRecordRoot(record);
    return record;
  }
}
