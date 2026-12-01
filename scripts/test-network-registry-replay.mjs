import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { keccak256Hex } from './network-observer.mjs';
import { replayRegistry } from './network-registry-replay.mjs';

const b32 = (byte) => `0x${byte.repeat(64)}`;
const address = (byte) => `0x${byte.repeat(40)}`;
const word = (value) => BigInt(value).toString(16).padStart(64, '0');
const eventTopic = (signature) => keccak256Hex(`0x${Buffer.from(signature, 'utf8').toString('hex')}`);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const publishedTopic = eventTopic('DefinitionPublished(bytes32,bytes32,bytes32,address,bytes32,bytes32,bytes32,bytes32,uint64)');
const ownerTopic = eventTopic('DefinitionOwnerCommitted(bytes32,bytes32,bytes32,address)');
const selectedTopic = eventTopic('CanonicalRevisionSelected(bytes32,bytes32,bytes32,address,bytes32,uint64)');
const registryAddress = address('1');
const bootstrap = { schema: 'prf/network-bootstrap.v1', contracts: [{ role: 'registry', address: registryAddress }] };

function makeDefinition({ scopeId = b32('1'), definitionId = b32('2'), kind = b32('3'), contentRoot, policyRoot = b32('4'), predecessorRoot = `0x${'0'.repeat(64)}`, version, owner }) {
  const definition = { scopeId, definitionId, kind, contentRoot, policyRoot, predecessorRoot, version: BigInt(version), owner };
  const encodedVersion = Buffer.alloc(32); encodedVersion.writeBigUInt64BE(definition.version, 24);
  definition.revisionRoot = `0x${sha256(Buffer.concat([
    Buffer.from('prf.registry-definition.v1'),
    ...[scopeId, definitionId, kind, contentRoot, policyRoot, predecessorRoot].map((value) => Buffer.from(value.slice(2), 'hex')),
    encodedVersion,
    Buffer.from(owner.slice(2), 'hex'),
  ]))}`;
  return definition;
}

function log(topics, data, index, transactionHash = b32('b')) {
  return {
    address: registryAddress,
    contractRole: 'registry',
    blockHash: b32('a'),
    transactionHash,
    blockNumber: '0x1',
    transactionIndex: '0x0',
    logIndex: `0x${index.toString(16)}`,
    topics,
    data: `0x${data}`,
  };
}

function publishEvents(definition, publisher, index) {
  const published = log(
    [publishedTopic, definition.scopeId, definition.definitionId, definition.revisionRoot],
    publisher.slice(2).padStart(64, '0') + definition.kind.slice(2) + definition.contentRoot.slice(2)
      + definition.policyRoot.slice(2) + definition.predecessorRoot.slice(2) + word(definition.version),
    index,
  );
  const owner = log(
    [ownerTopic, definition.scopeId, definition.definitionId, definition.revisionRoot],
    definition.owner.slice(2).padStart(64, '0'),
    index + 1,
  );
  return [published, owner];
}

function selectionEvent(definition, selector, previousRoot, index, version = definition.version) {
  return log(
    [selectedTopic, definition.scopeId, definition.definitionId, definition.revisionRoot],
    selector.slice(2).padStart(64, '0') + previousRoot.slice(2) + word(version),
    index,
  );
}

test('reconstructs immutable definitions, canonical history, and prospective owner handoff', () => {
  const firstOwner = address('2');
  const nextOwner = address('3');
  const first = makeDefinition({ contentRoot: b32('5'), version: 1, owner: firstOwner });
  const second = makeDefinition({ contentRoot: b32('6'), predecessorRoot: first.revisionRoot, version: 2, owner: nextOwner });
  const logs = [
    ...publishEvents(first, address('4'), 0),
    selectionEvent(first, firstOwner, `0x${'0'.repeat(64)}`, 2),
    ...publishEvents(second, address('5'), 3),
    selectionEvent(second, firstOwner, first.revisionRoot, 5),
  ];
  const replay = replayRegistry(bootstrap, logs);
  assert.equal(replay.definitions.length, 2);
  assert.deepEqual(replay.canonicalRevisions, [{ scopeId: first.scopeId, definitionId: first.definitionId, revisionRoot: second.revisionRoot }]);
  assert.equal(replay.scopeOwners[first.scopeId], nextOwner);
  assert.equal(replay.selections[1].selector, firstOwner);
  assert.match(replay.replayRoot, /^sha256:[0-9a-f]{64}$/);
});

test('reconstructs the shared Clojure/Solidity definition-root vector from its event fields', () => {
  const vector = JSON.parse(readFileSync(new URL('../test/fixtures/prf-registry-definition-v1-vector.json', import.meta.url), 'utf8'));
  const definition = makeDefinition(vector);
  assert.equal(definition.revisionRoot, vector.revisionRoot);
  const replay = replayRegistry(bootstrap, publishEvents(definition, address('4'), 0));
  assert.equal(replay.definitions[0].revisionRoot, vector.revisionRoot);
});

test('rejects stale predecessor/version, unauthorized owner, missing owner binding, and event reordering', () => {
  const owner = address('2');
  const first = makeDefinition({ contentRoot: b32('5'), version: 1, owner });
  const rootZero = `0x${'0'.repeat(64)}`;
  const initial = [...publishEvents(first, address('4'), 0), selectionEvent(first, owner, rootZero, 2)];
  const next = makeDefinition({ contentRoot: b32('6'), predecessorRoot: first.revisionRoot, version: 2, owner });
  const nextEvents = publishEvents(next, address('4'), 3);

  assert.throws(() => replayRegistry(bootstrap, [...initial, ...nextEvents, selectionEvent(next, owner, b32('9'), 5)]), /stale predecessor/);
  assert.throws(() => replayRegistry(bootstrap, [...initial, ...nextEvents, selectionEvent(next, owner, first.revisionRoot, 5, 3)]), /stale version/);
  assert.throws(() => replayRegistry(bootstrap, [
    ...publishEvents(makeDefinition({ contentRoot: b32('7'), version: 1, owner }), address('4'), 0),
    selectionEvent(makeDefinition({ contentRoot: b32('7'), version: 1, owner }), address('8'), rootZero, 2),
  ]), /unauthorized/);
  assert.throws(() => replayRegistry(bootstrap, [...publishEvents(first, address('4'), 0).slice(0, 1)]), /lacks its owner commitment/);
  assert.throws(() => replayRegistry(bootstrap, [initial[1], initial[0]]), /canonical event order|preceding publication/);
  assert.throws(() => replayRegistry(bootstrap, [log([b32('9')], '', 0)]), /unknown event from pinned registry contract/);
  assert.throws(() => replayRegistry(bootstrap, [log([], '', 0)]), /unknown event from pinned registry contract.*no topic/);
  const anotherScope = makeDefinition({ scopeId: b32('e'), contentRoot: b32('7'), version: 1, owner });
  const outOfOrder = publishEvents(anotherScope, address('4'), 3).map((entry) => ({ ...entry, blockNumber: '0x0' }));
  assert.throws(() => replayRegistry(bootstrap, [...initial, ...outOfOrder]), /canonical event order/);
});
