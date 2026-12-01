import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { computeCheckpointRoot, verifyCheckpointRoot } from './network-checkpoint-verify.mjs';

const vector = JSON.parse(await readFile(new URL('../test/fixtures/prf-network-checkpoint-v1-vector.json', import.meta.url), 'utf8'));

test('checkpoint root matches the shared PRF Clojure and Solidity vector', () => {
  assert.equal(computeCheckpointRoot(vector), vector.checkpointRoot);
  assert.deepEqual(verifyCheckpointRoot(vector, vector.checkpointRoot), { valid: true, checkpointRoot: vector.checkpointRoot });
});

test('checkpoint verification rejects a body that differs from its certified root', () => {
  const changed = { ...vector, proposerId: 'witness:other' };
  assert.throws(() => verifyCheckpointRoot(changed, vector.checkpointRoot), /checkpoint root mismatch/);
});

test('checkpoint verification rejects unsorted and duplicate frontiers', () => {
  assert.throws(() => computeCheckpointRoot({ ...vector, frontierRoots: [...vector.frontierRoots].reverse() }), /strictly sorted/);
  assert.throws(() => computeCheckpointRoot({ ...vector, frontierRoots: [vector.frontierRoots[0], vector.frontierRoots[0]] }), /strictly sorted/);
});

test('checkpoint verification rejects invalid predecessor shape', () => {
  assert.throws(() => computeCheckpointRoot({ ...vector, predecessorRoot: `0x${'0'.repeat(64)}` }), /must have a predecessor/);
});

test('checkpoint verification rejects imprecise JSON integers and invalid UTF-16 strings', () => {
  assert.throws(() => computeCheckpointRoot({ ...vector, eventCount: Number.MAX_SAFE_INTEGER + 1 }), /exact non-negative integer/);
  assert.throws(() => computeCheckpointRoot({ ...vector, proposerId: '\ud800' }), /invalid UTF-16/);
});
