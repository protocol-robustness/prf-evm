import { readFile } from 'node:fs/promises';
import process from 'node:process';

export const PROFILE_SCHEMA = 'prf-evm.bounded-successor-entitlement-configuration-profile.v1';
export const PROFILE_ID = 'source-bound-entitlement-local-demo.v1';
export const PINNED = Object.freeze({
  programId: 'source-bound-entitlement-sp1-program.v1',
  programVKey: '0x00d90efa52d17e54670a4248f001e4da443a938f12c55d0d414c125ba68087b9',
  elfSha256: '0x636330de8e7af3485aba50bd3ca4b5e024cc4f977a2bf0f2c005f711e5ffacf8',
  publicValuesSchema: 'prf/source-bound-entitlement-public-values.v1',
  publicValuesSchemaWord: '0x876f2aea9124d79f41dbdd389d498430987fa33bbb34408989849c478a7c2bde',
  descriptorRoot: '0x0e8b6d0eb8a46279fee6697366b2bdfa0b4aa514dacf17e9e264744d90d91c1f',
});

const ROOT_RE = /^sha256:[0-9a-f]{64}$/;
const WORD_RE = /^0x[0-9a-f]{64}$/;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;
const CONFIG_ROOT_FIELDS = Object.freeze([
  'module-registry/root', 'verifier-registry/root', 'evidence-policy/root',
  'escrow-template-registry/root', 'parameter-policy/root', 'governance-policy/root',
  'interoperability-policy/root',
]);
const CONFIG_FIELDS = Object.freeze(['configuration/schema', ...CONFIG_ROOT_FIELDS]);

function checkKeys(value, expected, path, errors) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(`${path} must be an object`);
    return;
  }
  const actual = Object.keys(value).sort();
  const allowed = [...expected].sort();
  if (JSON.stringify(actual) !== JSON.stringify(allowed)) errors.push(`${path} has missing or unrecognized fields`);
}

export function validateProfile(profile) {
  const errors = [];
  checkKeys(profile, ['schema', 'profileId', 'scope', 'environment', 'configuration', 'authority', 'verifierProfile', 'bindingRules', 'publicReadiness'], 'profile', errors);
  checkKeys(profile?.environment, ['chainId', 'identity'], 'environment', errors);
  checkKeys(profile?.configuration, ['canonicalSchema', 'rootProducer', 'canonicalInputs', 'approvalState', 'initialEpoch', 'initialRegistry', 'successorTransition'], 'configuration', errors);
  checkKeys(profile?.configuration?.successorTransition, ['epoch', 'requiresExpectedParentRoot', 'requiresExpectedParentRegistryRoot', 'allowedChangedSubroots', 'target', 'decisionRootUse'], 'successorTransition', errors);
  checkKeys(profile?.authority, ['contractType', 'role', 'localPrincipal', 'scope', 'sharedSewGovernance', 'publicAuthorityApproval'], 'authority', errors);
  checkKeys(profile?.verifierProfile, ['proofSystem', 'programId', 'programVKey', 'elfSha256', 'statementSchema', 'publicValuesSchema', 'publicValuesSchemaWord', 'descriptorRoot', 'entitlementPublicValuesLength', 'verifierRuntimeCodeHash'], 'verifierProfile', errors);
  checkKeys(profile?.bindingRules, ['operationConfigurationRootAndEpoch', 'admissionConfigurationRootAndEpoch', 'ratificationConfigurationRootAndEpoch', 'deploymentObservations'], 'bindingRules', errors);
  checkKeys(profile?.publicReadiness, ['eligible', 'required'], 'publicReadiness', errors);
  if (profile?.schema !== PROFILE_SCHEMA) errors.push('unsupported profile schema');
  if (profile?.profileId !== PROFILE_ID) errors.push('unsupported bounded successor profile id');
  if (profile?.scope !== 'localOnly') errors.push('bounded demo profile must remain localOnly');
  if (profile?.environment?.chainId !== 31337 || profile?.environment?.identity !== 'anvil-local') {
    errors.push('local demo chain identity must be Anvil local chain 31337');
  }
  if (profile?.configuration?.canonicalSchema !== 'chain-configuration.v1') {
    errors.push('configuration must consume canonical chain-configuration.v1');
  }
  const roots = ['module-registry/root', 'verifier-registry/root', 'evidence-policy/root',
    'escrow-template-registry/root', 'parameter-policy/root', 'governance-policy/root', 'interoperability-policy/root'];
  if (profile?.configuration?.rootProducer !== 'PRF genesis/chain-configuration-root'
    || JSON.stringify(profile?.configuration?.canonicalInputs) !== JSON.stringify(roots)
    || profile?.configuration?.approvalState !== 'unresolved-canonical-artifact-required') {
    errors.push('canonical configuration inputs must remain closed and explicitly approval-gated');
  }
  if (profile?.configuration?.initialEpoch !== 0 || profile?.configuration?.successorTransition?.epoch !== 1) {
    errors.push('configuration epochs must be initial 0 then successor 1');
  }
  if (profile?.configuration?.initialRegistry !== 'canonical-empty-verifier-registry-root') {
    errors.push('initial configuration must use the canonical empty verifier registry root');
  }
  const transition = profile?.configuration?.successorTransition;
  if (transition?.requiresExpectedParentRoot !== true || transition?.requiresExpectedParentRegistryRoot !== true
    || transition?.decisionRootUse !== 'single-use') {
    errors.push('configuration transition must be parent-bound and single-use');
  }
  if (JSON.stringify(transition?.allowedChangedSubroots) !== JSON.stringify(['verifier-registry/root'])) {
    errors.push('successor transition may change only verifier-registry/root');
  }
  if (transition?.target !== 'direct-chain-instance-genesis-root') {
    errors.push('successor transition target must be the sealed chain-instance genesis root');
  }
  if (profile?.authority?.contractType !== 'SewGovernanceAuthorityAdapter'
    || profile?.authority?.role !== 'governor'
    || profile?.authority?.localPrincipal !== 'deployment-signer'
    || profile?.authority?.scope !== 'one local chain-instance genesis'
    || profile?.authority?.sharedSewGovernance !== false) {
    errors.push('local demo authority must be the single deployment signer scoped to this instance');
  }
  if (profile?.authority?.publicAuthorityApproval !== 'required-and-unresolved') {
    errors.push('public authority approval must remain explicitly unresolved');
  }
  for (const key of Object.keys(PINNED)) {
    if (profile?.verifierProfile?.[key] !== PINNED[key]) errors.push(`pinned verifier profile mismatch: ${key}`);
  }
  if (profile?.verifierProfile?.proofSystem !== 'groth16'
    || profile?.verifierProfile?.statementSchema !== 'prf/onchain-shortfall-allocation-binding.v1'
    || profile?.verifierProfile?.entitlementPublicValuesLength !== 288) {
    errors.push('unsupported proof/schema combination');
  }
  if (profile?.verifierProfile?.verifierRuntimeCodeHash !== null) {
    errors.push('verifier runtime hash must come from an artifact-derived deployment observation');
  }
  if (profile?.bindingRules?.operationConfigurationRootAndEpoch !== 'committed-at-preparation'
    || profile?.bindingRules?.admissionConfigurationRootAndEpoch !== 'immutable-admission-snapshot'
    || profile?.bindingRules?.ratificationConfigurationRootAndEpoch !== 'must-equal-prepared-operation'
    || profile?.bindingRules?.deploymentObservations !== 'separate-from-declared-configuration') {
    errors.push('operation/admission/ratification binding policy is incomplete');
  }
  if (profile?.publicReadiness?.eligible !== false) errors.push('local-only profile cannot be public eligible');
  const readinessRequirements = [
    'approved canonical chain-configuration.v1 artifact and root',
    'approved public configuration authority and signer policy',
    'deployed verifier address and artifact-derived runtime code hash',
    'authenticated chain and current verifier-registry observations',
    'non-local deployment profile and approved external asset identity',
  ];
  if (JSON.stringify(profile?.publicReadiness?.required) !== JSON.stringify(readinessRequirements)) {
    errors.push('public readiness requirements must remain explicit and complete');
  }
  return errors;
}

/**
 * Check transition consistency after the caller obtains currentRoot/newRoot
 * from PRF's canonical chain-configuration.v1 root producer. This module does
 * not implement that canonical encoder; it binds the supplied registry roots
 * to their configuration fields and checks the bounded field/epoch rules.
 */
export function validateTransition({ currentRoot, expectedParentRoot, currentRegistryRoot, expectedParentRegistryRoot,
  newRoot, newRegistryRoot, currentEpoch, nextEpoch, parentConfiguration, newConfiguration }) {
  const errors = [];
  if (!ROOT_RE.test(currentRoot ?? '') || !ROOT_RE.test(expectedParentRoot ?? '')
    || !ROOT_RE.test(newRoot ?? '') || !ROOT_RE.test(currentRegistryRoot ?? '')
    || !ROOT_RE.test(expectedParentRegistryRoot ?? '') || !ROOT_RE.test(newRegistryRoot ?? '')) {
    errors.push('configuration and registry roots must be canonical sha256 references');
  }
  if (currentRoot !== expectedParentRoot) errors.push('expected parent configuration root mismatch');
  if (currentRegistryRoot !== expectedParentRegistryRoot) errors.push('expected parent registry root mismatch');
  if (!Number.isSafeInteger(currentEpoch) || currentEpoch !== 0 || nextEpoch !== currentEpoch + 1) {
    errors.push('transition epoch must advance exactly from 0 to 1');
  }
  for (const [label, config] of [['parentConfiguration', parentConfiguration], ['newConfiguration', newConfiguration]]) {
    if (!config || typeof config !== 'object' || Array.isArray(config)
      || JSON.stringify(Object.keys(config).sort()) !== JSON.stringify([...CONFIG_FIELDS].sort())) {
      errors.push(`${label} must have the closed chain-configuration.v1 field set`);
      continue;
    }
    if (config['configuration/schema'] !== 'chain-configuration.v1') errors.push(`${label} has wrong canonical schema`);
    for (const key of CONFIG_ROOT_FIELDS) {
      if (!ROOT_RE.test(config[key] ?? '')) errors.push(`${label}.${key} must be a canonical sha256 reference`);
    }
  }
  if (parentConfiguration?.['verifier-registry/root'] !== currentRegistryRoot) {
    errors.push('current verifier-registry root does not match parent configuration');
  }
  if (newConfiguration?.['verifier-registry/root'] !== newRegistryRoot) {
    errors.push('successor verifier-registry root does not match new configuration');
  }
  const changedFields = parentConfiguration && newConfiguration
    ? CONFIG_ROOT_FIELDS.filter((key) => parentConfiguration[key] !== newConfiguration[key])
    : [];
  if (JSON.stringify(changedFields) !== JSON.stringify(['verifier-registry/root'])) {
    errors.push('transition may change only verifier-registry/root');
  }
  if (newRoot === currentRoot || newRegistryRoot === currentRegistryRoot) {
    errors.push('successor configuration and registry roots must advance');
  }
  return errors;
}

export function evaluatePublicReadiness(profile, declared, observed) {
  const blockers = [...validateProfile(profile)];
  if (profile?.scope === 'localOnly') blockers.push('local-only profile is not eligible for public deployment');
  if (profile?.configuration?.approvalState !== 'approved-canonical-artifact') {
    blockers.push('canonical configuration artifact and semantic approval are unresolved');
  }
  if (declared?.configurationRoot == null || !ROOT_RE.test(declared.configurationRoot)) {
    blockers.push('approved canonical configuration root is unresolved');
  }
  if (declared?.configurationEpoch !== 1) blockers.push('public successor configuration epoch is unresolved');
  if (declared?.publicAuthorityApproval !== 'approved') blockers.push('public configuration authority approval is unresolved');
  if (!observed?.chainId || observed.chainId !== declared?.chainId) blockers.push('observed chain identity is missing or mismatched');
  if (!ADDRESS_RE.test(observed?.verifierAddress ?? '') || !WORD_RE.test(observed?.verifierRuntimeCodeHash ?? '')) {
    blockers.push('verifier address/runtime code identity is unverified');
  }
  const observedVerifierIdentity = {
    programId: profile?.verifierProfile?.programId,
    programVKey: profile?.verifierProfile?.programVKey,
    elfSha256: profile?.verifierProfile?.elfSha256,
    publicValuesSchema: profile?.verifierProfile?.publicValuesSchema,
    publicValuesSchemaWord: profile?.verifierProfile?.publicValuesSchemaWord,
    descriptorRoot: profile?.verifierProfile?.descriptorRoot,
  };
  for (const [field, expected] of Object.entries(observedVerifierIdentity)) {
    if (observed?.[field] !== expected) blockers.push(`observed verifier ${field} is missing or mismatched`);
  }
  if (observed?.verifierRuntimeCodeHash !== profile?.verifierProfile?.verifierRuntimeCodeHash) {
    blockers.push('verifier runtime code hash does not match an approved pinned artifact');
  }
  if (!ROOT_RE.test(declared?.verifierRegistryRoot ?? '')
    || observed?.verifierRegistryRoot !== declared?.verifierRegistryRoot
    || observed?.verifierRegistrySealed !== true) {
    blockers.push('current verifier-registry root is missing, unsealed, or mismatched');
  }
  if (observed?.localFixture === true) blockers.push('local fixture dependency cannot qualify public readiness');
  if (observed?.configurationRoot !== declared?.configurationRoot
    || observed?.configurationEpoch !== declared?.configurationEpoch) {
    blockers.push('authenticated deployment observation differs from declared configuration');
  }
  return { status: blockers.length === 0 ? 'READY' : 'BLOCKED', blockers: [...new Set(blockers)] };
}

async function main(argv) {
  const [mode, profilePath = 'config/bounded-successor-entitlement.profile.v1.json', factsPath] = argv;
  if (!['validate', 'public-readiness'].includes(mode)) {
    throw new Error('usage: node scripts/bounded-successor-profile.mjs <validate|public-readiness> [profile.json] [facts.json]');
  }
  const profile = JSON.parse(await readFile(profilePath, 'utf8'));
  const errors = validateProfile(profile);
  if (mode === 'validate') {
    const result = { profileId: profile.profileId, scope: profile.scope,
      status: errors.length ? 'INVALID_PROFILE' : 'PROFILE_VALID_CANDIDATE_ONLY', errors };
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (errors.length) process.exitCode = 1;
    return;
  }
  if (!factsPath) throw new Error('public-readiness requires a declared/observed facts JSON file');
  const facts = JSON.parse(await readFile(factsPath, 'utf8'));
  const result = evaluatePublicReadiness(profile, facts.declared, facts.observed);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.status !== 'READY') process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main(process.argv.slice(2)).catch((error) => { console.error(error.message); process.exitCode = 2; });
}
