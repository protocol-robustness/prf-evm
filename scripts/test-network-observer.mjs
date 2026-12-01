import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapFingerprint, keccak256Hex, normalizeLogs, rebuildObserver, syncObserver, validateBootstrap } from './network-observer.mjs';

const hash = (char) => `0x${char.repeat(64)}`;
const address = `0x${'a'.repeat(40)}`;
const runtimeCodeHash = '0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d';
const log = (index, blockHash = hash('c')) => ({
  address,
  topics: [`0x${'1'.repeat(64)}`],
  data: '0x1234',
  blockNumber: '0x2',
  transactionIndex: '0x0',
  logIndex: `0x${index.toString(16)}`,
  transactionHash: hash('b'),
  blockHash,
  removed: false,
});

const bootstrap = () => ({
  schema: 'prf/network-observer-bootstrap.v1',
  chainId: '84532',
  genesisBlockHash: hash('1'),
  startBlockHash: hash('1'),
  artifactManifestRoot: 'sha256:' + '0'.repeat(64),
  startBlock: 1,
  chunkSize: 2,
  finality: { mode: 'tag', tag: 'finalized' },
  contracts: [{ role: 'operations', address, runtimeCodeHash }],
});

test('observer rejects JSON-RPC responses with mismatched IDs or versions', async () => {
  const wrongId = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: id + 1, result: '0x14a34' }) };
  };
  await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath: '/tmp/unused-observer.json', fetchImpl: wrongId }), /response version or ID does not match request/);
  const wrongVersion = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '1.0', id, result: '0x14a34' }) };
  };
  await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath: '/tmp/unused-observer.json', fetchImpl: wrongVersion }), /response version or ID does not match request/);
});

test('bootstrap requires finality, chain genesis, and pinned contract code', () => {
  assert.equal(validateBootstrap(bootstrap()).chainId, '84532');
  assert.throws(() => validateBootstrap({ ...bootstrap(), finality: { mode: 'latest' } }), /finality mode/);
  assert.throws(() => validateBootstrap({ ...bootstrap(), contracts: [] }), /at least one event contract/);
});

test('bootstrap fingerprint is key-order independent and binds observer configuration', () => {
  const value = bootstrap();
  const reordered = { contracts: value.contracts, finality: value.finality, chunkSize: value.chunkSize, startBlock: value.startBlock, startBlockHash: value.startBlockHash, artifactManifestRoot: value.artifactManifestRoot, genesisBlockHash: value.genesisBlockHash, chainId: value.chainId, schema: value.schema };
  assert.equal(bootstrapFingerprint(value), bootstrapFingerprint(reordered));
  assert.notEqual(bootstrapFingerprint(value), bootstrapFingerprint({ ...value, chunkSize: value.chunkSize + 1 }));
  assert.throws(() => bootstrapFingerprint({ ...value, startBlockHash: hash('2') }), /must equal genesisBlockHash/);
});

test('restart rejects a persisted cursor before the configured bootstrap anchor', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prf-observer-anchor-'));
  const statePath = join(folder, 'observer-state.json');
  const config = { ...bootstrap(), startBlock: 2, startBlockHash: hash('2') };
  await writeFile(statePath, JSON.stringify({
    schema: 'prf/network-observer-state.v1', chainId: config.chainId,
    genesisBlockHash: config.genesisBlockHash, bootstrapFingerprint: bootstrapFingerprint(config),
    cursor: { number: 0, hash: hash('1') }, logs: [],
  }));
  const rpc = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getCode' ? '0x6000'
      : method === 'eth_getBlockByNumber' && params[0] === '0x0' ? { number: '0x0', hash: hash('1') }
        : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: config, statePath, fetchImpl: rpc }), /cursor precedes the trusted bootstrap anchor/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('runtime code hashing uses Ethereum Keccak-256, not standardized SHA3-256', () => {
  assert.equal(keccak256Hex('0x'), '0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  assert.equal(keccak256Hex('0x6000'), runtimeCodeHash);
});

test('normalizes logs into deterministic EVM order and collapses exact duplicates', () => {
  const contracts = new Map([[address, 'operations']]);
  const ordered = normalizeLogs([log(1), log(0), log(0)], contracts, 2n, 2n);
  assert.deepEqual(ordered.map((entry) => entry.logIndex), ['0x0', '0x1']);
  assert.throws(() => normalizeLogs([{ ...log(0), removed: true }], contracts, 2n, 2n), /removed log/);
  assert.throws(() => normalizeLogs([log(0)], contracts, 3n, 3n), /outside the requested range/);
});

test('sync persists finalized event ranges and restart resumes without duplicates', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prf-observer-'));
  const statePath = join(folder, 'observer-state.json');
  let logCalls = 0;
  let hashAtTwo = hash('c');
  const rpc = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    let result;
    if (method === 'eth_chainId') result = '0x14a34'; // 84532
    else if (method === 'eth_getCode') result = '0x6000';
    else if (method === 'eth_getLogs') { logCalls += 1; result = [log(0, hashAtTwo), log(0, hashAtTwo)]; }
    else if (method === 'eth_getTransactionReceipt' && params[0] === hash('b')) {
      result = { transactionHash: hash('b'), blockHash: hashAtTwo, blockNumber: '0x2', transactionIndex: '0x0', logs: [log(0, hashAtTwo)] };
    }
    else if (method === 'eth_getBlockByNumber' && params[0] === '0x0') result = { number: '0x0', hash: hash('1') };
    else if (method === 'eth_getBlockByNumber' && params[0] === '0x1') result = { number: '0x1', hash: hash('2'), parentHash: hash('1'), transactions: [] };
    else if (method === 'eth_getBlockByNumber' && params[0] === '0x2') result = { number: '0x2', hash: hashAtTwo, parentHash: hash('2'), transactions: [{ hash: hash('b') }] };
    else if (method === 'eth_getBlockByNumber' && params[0] === 'finalized') result = { number: '0x2', hash: hashAtTwo };
    else throw new Error(`unexpected RPC: ${method} ${params[0]}`);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    const first = await syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc });
    assert.deepEqual({ added: first.addedLogs, total: first.totalLogs, cursor: first.cursor.number }, { added: 1, total: 1, cursor: 2 });
    const persisted = JSON.parse(await readFile(statePath, 'utf8'));
    assert.equal(persisted.logs.length, 1);
    assert.deepEqual([persisted.lastSync.fromBlock, persisted.lastSync.toBlock], [1, 2]);
    assert.equal(persisted.lastSync.blockHeaderCoverage, 'complete-parent-linked-range; rpc-asserted');
    assert.match(persisted.lastSync.completeness, /independent witness reconstruction required/);
    const second = await syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc });
    assert.equal(second.addedLogs, 0);
    assert.equal(second.totalLogs, 1);
    const noOpSync = JSON.parse(await readFile(statePath, 'utf8'));
    assert.deepEqual([noOpSync.lastSync.fromBlock, noOpSync.lastSync.toBlock], [null, null]);
    assert.equal(noOpSync.lastSync.blockHeaderCoverage, 'no-new-blocks; cursor-revalidated');
    assert.equal(logCalls, 1);
    await assert.rejects(syncObserver({
      rpcUrl: 'http://rpc.test', bootstrap: { ...bootstrap(), finality: { mode: 'depth', depth: 1 } }, statePath, fetchImpl: rpc,
    }), /bootstrap fingerprint differs/);
    hashAtTwo = hash('d');
    await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc }), /reorg detected/);
    const rebuilt = await rebuildObserver({
      rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc,
      now: () => '2026-11-30T01:02:03.000Z',
    });
    assert.equal(rebuilt.rebuiltFromTrustedBootstrap, true);
    assert.equal(rebuilt.addedLogs, 1);
    assert.equal(JSON.parse(await readFile(rebuilt.reorgArchivePath, 'utf8')).cursor.hash, hash('c'));
    assert.equal(JSON.parse(await readFile(statePath, 'utf8')).cursor.hash, hash('d'));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('sync rejects omitted logs and receipts not bound to their canonical block', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prf-observer-omitted-log-'));
  const statePath = join(folder, 'observer-state.json');
  const blockHash = hash('2');
  let receiptBlockHash = blockHash;
  let queriedLogs = [];
  const rpc = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    let result;
    if (method === 'eth_chainId') result = '0x14a34';
    else if (method === 'eth_getCode') result = '0x6000';
    else if (method === 'eth_getLogs') result = queriedLogs;
    else if (method === 'eth_getTransactionReceipt') result = {
      transactionHash: hash('b'), blockHash: receiptBlockHash, blockNumber: '0x1', transactionIndex: '0x0', logs: [{ ...log(0, blockHash), blockNumber: '0x1' }],
    };
    else if (method === 'eth_getBlockByNumber' && params[0] === '0x0') result = { number: '0x0', hash: hash('1') };
    else if (method === 'eth_getBlockByNumber' && params[0] === '0x1') result = {
      number: '0x1', hash: blockHash, parentHash: hash('1'), transactions: [{ hash: hash('b') }],
    };
    else if (method === 'eth_getBlockByNumber' && params[0] === 'finalized') result = { number: '0x1', hash: blockHash };
    else throw new Error(`unexpected RPC: ${method} ${params[0]}`);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    await assert.rejects(
      syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc }),
      /eth_getLogs result differs from logs reconstructed from canonical transaction receipts/,
    );
    queriedLogs = [{ ...log(0, blockHash), blockNumber: '0x1' }];
    receiptBlockHash = hash('9');
    await assert.rejects(
      syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc }),
      /transaction receipt is not bound to its canonical block position/,
    );
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('sync rejects missing, misnumbered, or parent-disconnected finalized headers', async () => {
  const cases = [
    { name: 'missing', header: null, error: /block range is missing or misnumbered/ },
    { name: 'misnumbered', header: { number: '0x2', hash: hash('2'), parentHash: hash('1') }, error: /block range is missing or misnumbered/ },
    { name: 'parent-disconnected', header: { number: '0x1', hash: hash('2'), parentHash: hash('9') }, error: /missing or inconsistent parent link/ },
  ];
  for (const scenario of cases) {
    const folder = await mkdtemp(join(tmpdir(), `prf-observer-block-${scenario.name}-`));
    const statePath = join(folder, 'observer-state.json');
    const rpc = async (_url, request) => {
      const { method, params, id } = JSON.parse(request.body);
      const result = method === 'eth_chainId' ? '0x14a34'
        : method === 'eth_getCode' ? '0x6000'
          : method === 'eth_getBlockByNumber' && params[0] === '0x0' ? { number: '0x0', hash: hash('1') }
            : method === 'eth_getBlockByNumber' && params[0] === '0x1' ? scenario.header
              : method === 'eth_getBlockByNumber' && params[0] === 'finalized' ? { number: '0x1', hash: hash('2') }
                : null;
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
    };
    try {
      await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: bootstrap(), statePath, fetchImpl: rpc }), scenario.error, scenario.name);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
});

test('fresh sync rejects an RPC supplied event-range anchor that differs from bootstrap', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prf-observer-wrong-anchor-'));
  const statePath = join(folder, 'observer-state.json');
  const config = { ...bootstrap(), startBlock: 2, startBlockHash: hash('2') };
  const rpc = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getCode' ? '0x6000'
      : method === 'eth_getBlockByNumber' && params[0] === '0x0' ? { number: '0x0', hash: hash('1') }
        : method === 'eth_getBlockByNumber' && params[0] === '0x1' ? { number: '0x1', hash: hash('9') }
          : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    await assert.rejects(syncObserver({ rpcUrl: 'http://rpc.test', bootstrap: config, statePath, fetchImpl: rpc }), /anchor block hash differs from trusted bootstrap/);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
