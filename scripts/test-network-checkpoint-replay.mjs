import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { computeCheckpointRoot, computeFrontierManifestRoot } from './network-checkpoint-verify.mjs';
import { replayCheckpointCertificates } from './network-checkpoint-replay.mjs';

const vector = JSON.parse(await readFile(new URL('../test/fixtures/prf-network-checkpoint-v1-vector.json', import.meta.url), 'utf8'));
const initialRoot = vector.predecessorRoot;
function event(checkpoint = vector) {
  return {
    checkpoint,
    checkpointRoot: computeCheckpointRoot(checkpoint),
    predecessorRoot: checkpoint.predecessorRoot,
    sequence: checkpoint.sequence,
    epoch: checkpoint.epoch,
    eventManifestRoot: checkpoint.eventManifestRoot,
    eventCount: checkpoint.eventCount,
    dagStateRoot: checkpoint.dagStateRoot,
    frontierManifestRoot: computeFrontierManifestRoot(checkpoint.frontierRoots),
    policyRoot: checkpoint.policyRoot,
    membershipRoot: checkpoint.membershipRoot,
    resultingPolicyRoot: checkpoint.resultingPolicyRoot,
    resultingMembershipRoot: checkpoint.resultingMembershipRoot,
  };
}

test('checkpoint event and stored body replay to the same root and head', () => {
  const result = replayCheckpointCertificates({ events: [event()], initialCheckpointRoot: initialRoot, initialSequence: 7 });
  assert.deepEqual(result, {
    valid: true,
    headRoot: vector.checkpointRoot,
    sequence: '8',
    verified: [{ checkpointRoot: vector.checkpointRoot, sequence: '8' }],
  });
});

test('checkpoint replay rejects an event field that disagrees with its stored body', () => {
  assert.throws(() => replayCheckpointCertificates({
    events: [{ ...event(), eventCount: 9 }], initialCheckpointRoot: initialRoot, initialSequence: 7,
  }), /eventCount differs/);
});

test('checkpoint replay rejects a missing predecessor and a sequence gap', () => {
  assert.throws(() => replayCheckpointCertificates({
    events: [event()], initialCheckpointRoot: vector.networkGenesisRoot, initialSequence: 7,
  }), /does not extend/);
  assert.throws(() => replayCheckpointCertificates({
    events: [event()], initialCheckpointRoot: initialRoot, initialSequence: 6,
  }), /sequence gap/);
});

test('checkpoint replay rejects a body whose certified root does not match its event', () => {
  const changed = { ...vector, claimedTime: '2030-01-01T00:00:00Z' };
  assert.throws(() => replayCheckpointCertificates({
    events: [{ ...event(), checkpoint: changed }], initialCheckpointRoot: initialRoot, initialSequence: 7,
  }), /does not reproduce certified root/);
});
