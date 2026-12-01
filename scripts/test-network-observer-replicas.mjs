import assert from 'node:assert/strict';
import test from 'node:test';
import { bootstrapFingerprint } from './network-observer.mjs';
import { compareObserverReplicas } from './compare-observer-replicas.mjs';

const hash = (char) => '0x' + char.repeat(64);
const address = '0x' + 'a'.repeat(40);
const runtimeCodeHash = '0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d';
const bootstrap = {
  schema: 'prf/network-observer-bootstrap.v1',
  chainId: '84532',
  genesisBlockHash: hash('1'),
  startBlockHash: hash('1'),
  artifactManifestRoot: 'sha256:' + '0'.repeat(64),
  startBlock: 1,
  chunkSize: 100,
  finality: { mode: 'tag', tag: 'finalized' },
  contracts: [{ role: 'operations', address, runtimeCodeHash }],
};

function replica(identity, independenceGroup, { cursorNumber = 0, cursorHash = hash('1'), logs = [], keyFingerprint = null } = {}) {
  return {
    identity,
    keyFingerprint,
    independenceGroup,
    state: {
      schema: 'prf/network-observer-state.v1',
      chainId: bootstrap.chainId,
      genesisBlockHash: bootstrap.genesisBlockHash,
      bootstrapFingerprint: bootstrapFingerprint(bootstrap),
      cursor: { number: cursorNumber, hash: cursorHash },
      logs,
    },
  };
}

test('matching distinct replicas produce a deterministic shared cursor and history root', () => {
  const logs = [{
    address, topics: [hash('f')], data: '0x', blockNumber: '0x1',
    transactionIndex: '0x0', logIndex: '0x0', transactionHash: hash('3'),
    blockHash: hash('2'), contractRole: 'operations', removed: false,
  }];
  const replicas = [
    replica('source-a', 'operator-a', { cursorNumber: 1, cursorHash: hash('2'), logs }),
    replica('source-b', 'operator-b', { cursorNumber: 1, cursorHash: hash('2'), logs }),
  ];
  const first = compareObserverReplicas({ bootstrap, replicas });
  const second = compareObserverReplicas({ bootstrap, replicas });
  assert.equal(first.schema, 'prf/network-observer-replica-comparison.v2');
  assert.equal(first.stateRoot, second.stateRoot);
  assert.equal(first.cursor.hash, hash('2'));
  assert.equal(first.eventCount, 1);
  assert.ok(first.limitations.some((item) => item.includes('unsigned comparison result')));
  const pinnedFingerprints = compareObserverReplicas({ bootstrap, replicas: [
    replica('source-a', 'operator-a', { keyFingerprint: 'key-a' }),
    replica('source-b', 'operator-b', { keyFingerprint: 'key-b' }),
  ] });
  assert.deepEqual(pinnedFingerprints.replicas.map(({ keyFingerprint }) => keyFingerprint), ['key-a', 'key-b']);
  const reorderedSources = compareObserverReplicas({ bootstrap, replicas: [
    replica('source-b', 'operator-b', { keyFingerprint: 'key-b' }),
    replica('source-a', 'operator-a', { keyFingerprint: 'key-a' }),
  ] });
  assert.equal(reorderedSources.stateRoot, pinnedFingerprints.stateRoot);
  const substitutedKey = compareObserverReplicas({ bootstrap, replicas: [
    replica('source-a', 'operator-a', { keyFingerprint: 'key-x' }),
    replica('source-b', 'operator-b', { keyFingerprint: 'key-y' }),
  ] });
  assert.notEqual(substitutedKey.stateRoot, pinnedFingerprints.stateRoot);
});

test('replica comparison rejects a shared operator group, different cursor, or foreign bootstrap', () => {
  assert.throws(() => compareObserverReplicas({
    bootstrap, replicas: [replica('source-a', 'same'), replica('source-b', 'same')],
  }), /distinct source identities and independence groups/);
  assert.throws(() => compareObserverReplicas({
    bootstrap, replicas: [replica('source-a', 'operator-a'), replica('source-b', 'operator-b', { cursorHash: hash('2') })],
  }), /disagree on finalized cursor/);
  const logMismatch = replica('source-b', 'operator-b', { cursorNumber: 1, cursorHash: hash('2') });
  const event = {
    address, topics: [hash('f')], data: '0x', blockNumber: '0x1',
    transactionIndex: '0x0', logIndex: '0x0', transactionHash: hash('3'),
    blockHash: hash('2'), contractRole: 'operations', removed: false,
  };
  const logMatch = replica('source-a', 'operator-a', { cursorNumber: 1, cursorHash: hash('2'), logs: [event] });
  assert.throws(() => compareObserverReplicas({
    bootstrap, replicas: [logMatch, logMismatch],
  }), /disagree on finalized cursor or ordered event history/);
  const foreign = replica('source-b', 'operator-b');
  foreign.state.bootstrapFingerprint = 'sha256:' + 'f'.repeat(64);
  assert.throws(() => compareObserverReplicas({
    bootstrap, replicas: [replica('source-a', 'operator-a'), foreign],
  }), /not bound to the trusted bootstrap/);
  assert.throws(() => compareObserverReplicas({ bootstrap, replicas: [
    replica('source-a', 'operator-a', { keyFingerprint: 'shared-key' }),
    replica('source-b', 'operator-b', { keyFingerprint: 'shared-key' }),
  ] }), /distinct source key fingerprints/);
});
