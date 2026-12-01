import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { keccak256Hex } from './network-observer.mjs';
import { replayOperationLifecycle } from './network-operation-replay.mjs';

const bytes32 = (n) => `0x${n.toString(16).padStart(64, '0')}`;
const word = (value) => BigInt(value).toString(16).padStart(64, '0');
const topic = (signature) => keccak256Hex(`0x${Buffer.from(signature).toString('hex')}`);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const submittedTopic = topic('OperationSubmitted(bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,uint64,uint64)');
const dispositionTopic = topic('OperationDispositionRecorded(bytes32,uint8,bytes32,bytes32)');
const operationsAddress = `0x${'11'.repeat(20)}`;
const bootstrap = {
  schema: 'prf/network-bootstrap.v1',
  chainId: '84532',
  prfGenesisRoot: `sha256:${'22'.repeat(32)}`,
  contracts: [{ role: 'operations', address: operationsAddress, runtimeCodeHash: `0x${'33'.repeat(32)}` }],
};

function computeOperationId({ scopeId, revisionRoot, policyRoot, inputRoot, evidenceRoot, submitter, nonce, validUntil }) {
  const uint256 = (value) => Buffer.from(word(value), 'hex');
  return `0x${sha256(Buffer.concat([
    Buffer.from('prf.operation.v1'),
    Buffer.from(bootstrap.prfGenesisRoot.slice(7), 'hex'),
    uint256(bootstrap.chainId),
    Buffer.from(operationsAddress.slice(2), 'hex'),
    ...[scopeId, revisionRoot, policyRoot, inputRoot, evidenceRoot, submitter].map((value) => Buffer.from(value.slice(2), 'hex')),
    uint256(nonce), uint256(validUntil),
  ]))}`;
}

function submission(fields, logIndex) {
  const operationId = computeOperationId(fields);
  const data = [fields.policyRoot, fields.inputRoot, fields.evidenceRoot, fields.submitter]
    .map((value) => value.slice(2)).join('') + word(fields.nonce) + word(fields.validUntil);
  return {
    address: operationsAddress,
    contractRole: 'operations',
    blockHash: bytes32(90),
    transactionHash: bytes32(91),
    blockNumber: '0x1',
    transactionIndex: '0x0',
    logIndex: `0x${logIndex.toString(16)}`,
    topics: [submittedTopic, operationId, fields.scopeId, fields.revisionRoot],
    data: `0x${data}`,
  };
}

function disposition(operationId, policyRoot, value, logIndex, root = bytes32(70)) {
  return {
    address: operationsAddress,
    contractRole: 'operations',
    blockHash: bytes32(90),
    transactionHash: bytes32(91),
    blockNumber: '0x1',
    transactionIndex: '0x0',
    logIndex: `0x${logIndex.toString(16)}`,
    topics: [dispositionTopic, operationId],
    data: `0x${word(value)}${root.slice(2)}${policyRoot.slice(2)}`,
  };
}

function deterministicDispositionRoot(operationId, entry, kind) {
  const context = kind === 'expired'
    ? Buffer.concat([Buffer.from('prf.operation-expiry.v1'), Buffer.from(operationId.slice(2), 'hex'), Buffer.from(entry.policyRoot.slice(2), 'hex'), Buffer.from(word(entry.validUntil), 'hex')])
    : Buffer.concat([Buffer.from('prf.operation-cancel.v1'), Buffer.from(operationId.slice(2), 'hex'), Buffer.from(entry.policyRoot.slice(2), 'hex'), Buffer.from(entry.evidenceRoot.slice(2), 'hex')]);
  return `0x${sha256(context)}`;
}

function fields(nonce, policyRoot = bytes32(4)) {
  return {
    scopeId: bytes32(1), revisionRoot: bytes32(2), policyRoot,
    inputRoot: bytes32(5), evidenceRoot: bytes32(6), submitter: bytes32(7), nonce, validUntil: 1000,
  };
}

test('reconstructs pending and all emitted terminal operation outcomes in event order', () => {
  const pending = fields(1);
  const rejected = fields(2);
  const expired = fields(3);
  const cancelled = fields(4);
  const logs = [
    submission(pending, 0),
    submission(rejected, 1), disposition(computeOperationId(rejected), rejected.policyRoot, 2, 2),
    submission(expired, 3), disposition(computeOperationId(expired), expired.policyRoot, 3, 4, deterministicDispositionRoot(computeOperationId(expired), expired, 'expired')),
    submission(cancelled, 5), disposition(computeOperationId(cancelled), cancelled.policyRoot, 4, 6, deterministicDispositionRoot(computeOperationId(cancelled), cancelled, 'cancelled')),
  ];
  const result = replayOperationLifecycle(bootstrap, logs);
  assert.deepEqual(result.operations.map(({ status }) => status), ['pending', 'rejected', 'expired', 'cancelled']);
  assert.equal(result.operationCount, 4);
  assert.match(result.lifecycleRoot, /^sha256:[0-9a-f]{64}$/);
});

test('rejects invalid submission ids, duplicate effects, policy substitution, and unordered event ranges', () => {
  const entry = fields(10);
  const submitted = submission(entry, 0);
  const event = disposition(computeOperationId(entry), entry.policyRoot, 1, 1);
  assert.throws(() => replayOperationLifecycle(bootstrap, [{ ...submitted, topics: [submittedTopic, bytes32(99), ...submitted.topics.slice(2)] }]), /operationId does not match/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [submitted, { ...submitted }]), /duplicate EVM log/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [submitted, disposition(computeOperationId(entry), bytes32(98), 2, 1)]), /policy differs/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [submitted, disposition(computeOperationId(entry), entry.policyRoot, 3, 1)]), /deterministic evidence/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [event, submitted]), /precedes or lacks its submission/);
  const unrelated = { ...submitted, topics: [bytes32(99)], data: '0x' };
  assert.throws(() => replayOperationLifecycle(bootstrap, [unrelated]), /unknown event from pinned operations contract/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [{ ...submitted, topics: [], data: '0x' }]), /unknown event from pinned operations contract.*no topic/);
  assert.throws(() => replayOperationLifecycle(bootstrap, [
    submission(fields(11), 1), submission(fields(12), 0),
  ]), /not in canonical event order/);
  assert.throws(() => replayOperationLifecycle({ ...bootstrap, prfGenesisRoot: undefined }, [submitted]), /PRF genesis root/);
});
