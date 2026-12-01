import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { computeNetworkFoundationFreezeRoot, verifyNetworkFoundationFreeze } from './verify-network-foundation-freeze.mjs';

test('active freeze reproduces the qualification gate root from exact spec bytes and canonical matrix', () => {
  assert.deepEqual(verifyNetworkFoundationFreeze(), {
    freezeRoot: 'sha256:bc0ef134cf227f5fc99a78cd468b17c4ee3826d9c08996f31bb5daad09181c1d',
    specPath: new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1.md', import.meta.url).pathname,
    specSha256: '0c58e9810b7016e40a86ff360084463f7b9993fdd3a6a7c36d5757e248d1d4cc',
    matrixPath: new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1_MATRIX.json', import.meta.url).pathname,
  });
});

test('freeze root binds specification bytes and all matrix contents except the declared root', () => {
  const spec = readFileSync(new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1.md', import.meta.url));
  const matrix = JSON.parse(readFileSync(new URL('../docs/specs/PRF_NETWORK_FOUNDATION_V1_MATRIX.json', import.meta.url), 'utf8'));
  const original = computeNetworkFoundationFreezeRoot(spec, matrix);
  assert.notEqual(computeNetworkFoundationFreezeRoot(Buffer.concat([spec, Buffer.from('\n')]), matrix), original);
  assert.notEqual(computeNetworkFoundationFreezeRoot(spec, { ...matrix, interfaces: [] }), original);
  assert.equal(computeNetworkFoundationFreezeRoot(spec, { ...matrix, freezeRoot: 'sha256:' + '0'.repeat(64) }), original);
});
