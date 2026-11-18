import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { validateProfile, validateTransition, evaluatePublicReadiness, PINNED } from './bounded-successor-profile.mjs';

const profile = JSON.parse(await readFile(new URL('../config/bounded-successor-entitlement.profile.v1.json', import.meta.url)));
const rootA = `sha256:${'1'.repeat(64)}`;
const rootB = `sha256:${'2'.repeat(64)}`;
const rootC = `sha256:${'3'.repeat(64)}`;
const config = (registryRoot = rootA, policyRoot = rootA) => ({
  'configuration/schema': 'chain-configuration.v1',
  'module-registry/root': rootA,
  'verifier-registry/root': registryRoot,
  'evidence-policy/root': policyRoot,
  'escrow-template-registry/root': rootA,
  'parameter-policy/root': rootA,
  'governance-policy/root': rootA,
  'interoperability-policy/root': rootA,
});

test('accepts the closed local-only bounded profile', () => assert.deepEqual(validateProfile(profile), []));
test('rejects descriptor substitution', () => {
  assert.ok(validateProfile({ ...profile, verifierProfile: { ...profile.verifierProfile, descriptorRoot: `0x${'1'.repeat(64)}` } }).some((e) => e.includes('descriptorRoot')));
});
test('rejects unknown configuration-profile fields', () => {
  assert.ok(validateProfile({ ...profile, mutableVerifierSelector: true }).some((e) => e.includes('unrecognized')));
});
test('rejects broadened transition, authority, or public-readiness values', () => {
  const cases = [
    [{ configuration: { ...profile.configuration, initialRegistry: 'nonempty-registry' } }, 'empty verifier registry'],
    [{ configuration: { ...profile.configuration, rootProducer: 'local-duplicate-hasher' } }, 'canonical configuration inputs'],
    [{ configuration: { ...profile.configuration, successorTransition: { ...profile.configuration.successorTransition, target: 'arbitrary-root' } } }, 'transition target'],
    [{ authority: { ...profile.authority, scope: 'all deployments' } }, 'single deployment signer'],
    [{ authority: { ...profile.authority, publicAuthorityApproval: 'approved' } }, 'approval must remain'],
    [{ profileId: 'another-profile.v1' }, 'profile id'],
  ];
  for (const [patch, expected] of cases) {
    assert.ok(validateProfile({ ...profile, ...patch }).some((e) => e.includes(expected)), expected);
  }
});
test('rejects verifier and program substitution', () => {
  for (const key of ['programVKey', 'elfSha256', 'programId', 'publicValuesSchemaWord']) {
    const bad = { ...profile, verifierProfile: { ...profile.verifierProfile, [key]: `0x${'1'.repeat(64)}` } };
    assert.ok(validateProfile(bad).some((e) => e.includes(key)));
  }
});
test('requires an explicit single local authority and rejects public scope', () => {
  assert.ok(validateProfile({ ...profile, scope: 'public' }).some((e) => e.includes('localOnly')));
  assert.ok(validateProfile({ ...profile, authority: { ...profile.authority, sharedSewGovernance: true } }).length > 0);
});
test('transition accepts exact parent roots and one monotonic epoch', () => {
  assert.deepEqual(validateTransition({ currentRoot: rootA, expectedParentRoot: rootA,
    currentRegistryRoot: rootA, expectedParentRegistryRoot: rootA, newRoot: rootB,
    newRegistryRoot: rootB, currentEpoch: 0, nextEpoch: 1,
    parentConfiguration: config(), newConfiguration: config(rootB) }), []);
});
test('rejects parent mismatch, epoch replay, and broadened configuration change', () => {
  const base = { currentRoot: rootA, expectedParentRoot: rootA, currentRegistryRoot: rootA,
    expectedParentRegistryRoot: rootA, newRoot: rootB, newRegistryRoot: rootB, currentEpoch: 0,
    nextEpoch: 1, parentConfiguration: config(), newConfiguration: config(rootB) };
  assert.ok(validateTransition({ ...base, expectedParentRoot: rootB }).some((e) => e.includes('parent configuration')));
  assert.ok(validateTransition({ ...base, currentEpoch: 1, nextEpoch: 1 }).some((e) => e.includes('epoch')));
  assert.ok(validateTransition({ ...base, newConfiguration: config(rootB, rootB) }).some((e) => e.includes('only')));
});
test('rejects declared registry roots that differ from configuration subroots', () => {
  const base = { currentRoot: rootA, expectedParentRoot: rootA, currentRegistryRoot: rootA,
    expectedParentRegistryRoot: rootA, newRoot: rootB, newRegistryRoot: rootB, currentEpoch: 0,
    nextEpoch: 1, parentConfiguration: config(rootA), newConfiguration: config(rootB) };
  assert.ok(validateTransition({ ...base, currentRegistryRoot: rootC })
    .some((e) => e.includes('current verifier-registry root')));
  assert.ok(validateTransition({ ...base, newRegistryRoot: rootC })
    .some((e) => e.includes('successor verifier-registry root')));
});
test('public readiness fails closed for local fixtures and unresolved identities/approval', () => {
  const result = evaluatePublicReadiness(profile, {}, { chainId: 84532, localFixture: true });
  assert.equal(result.status, 'BLOCKED');
  assert.ok(result.blockers.some((e) => e.includes('local-only')));
  assert.ok(result.blockers.some((e) => e.includes('approval')));
  assert.ok(result.blockers.some((e) => e.includes('runtime code identity')));
  assert.ok(result.blockers.some((e) => e.includes('local fixture')));
});
test('public readiness rejects stale or changed declared configuration observations', () => {
  const declared = { chainId: 84532, configurationRoot: rootA, configurationEpoch: 1, publicAuthorityApproval: 'approved' };
  const observed = { chainId: 84532, configurationRoot: rootB, configurationEpoch: 0,
    verifierAddress: `0x${'1'.repeat(40)}`, verifierRuntimeCodeHash: `0x${'2'.repeat(64)}`, localFixture: false };
  const result = evaluatePublicReadiness(profile, declared, observed);
  assert.ok(result.blockers.some((e) => e.includes('differs from declared configuration')));
});
test('public readiness rejects a substituted observed verifier identity or registry', () => {
  const declared = { chainId: 84532, configurationRoot: rootA, configurationEpoch: 1,
    verifierRegistryRoot: rootA, publicAuthorityApproval: 'approved' };
  const observed = { chainId: 84532, configurationRoot: rootA, configurationEpoch: 1,
    verifierAddress: `0x${'1'.repeat(40)}`, verifierRuntimeCodeHash: `0x${'2'.repeat(64)}`,
    verifierRegistryRoot: rootB, verifierRegistrySealed: false, localFixture: false,
    ...profile.verifierProfile };
  observed.programVKey = `0x${'3'.repeat(64)}`;
  const result = evaluatePublicReadiness(profile, declared, observed);
  assert.ok(result.blockers.some((e) => e.includes('programVKey')));
  assert.ok(result.blockers.some((e) => e.includes('verifier-registry')));
});
test('pins expected successor verifier and descriptor identities', () => {
  assert.equal(profile.verifierProfile.programVKey, PINNED.programVKey);
  assert.equal(profile.verifierProfile.elfSha256, PINNED.elfSha256);
  assert.equal(profile.verifierProfile.descriptorRoot, PINNED.descriptorRoot);
});
