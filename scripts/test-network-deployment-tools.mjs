import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verifyAndWriteBootstrap, validateBootstrapCandidate } from './verify-network-bootstrap.mjs';
import { validateBootstrap } from './network-observer.mjs';
import { relaySignedTransaction } from './signed-transaction-relay.mjs';

const root = (n) => `sha256:${n.toString(16).padStart(64, '0')}`;
const hash = (char) => `0x${char.repeat(64)}`;
const codeHash = '0x07ad118d6cc8642c86c03827f276d8b791a65e5c99a3845faf186be720a1455d';

function candidate() {
  const dependencies = {
    genesis: [], authorityAdapter: ['genesis'], configurationExecutor: ['genesis', 'authorityAdapter', 'verifierRegistry'],
    verifierRegistry: [], statementAdmission: ['genesis', 'configurationExecutor', 'verifierRegistry'],
    evidenceAnchor: ['genesis'], registry: ['genesis'], operationPolicy: ['genesis'],
    operations: ['genesis', 'registry', 'operationPolicy'], checkpointAuthority: ['genesis'],
    checkpoint: ['genesis', 'checkpointAuthority'],
  };
  return {
    schema: 'prf/network-bootstrap-candidate.v1',
    network: { chainId: '84532', genesisBlockHash: hash('1'), startBlock: 100, startBlockHash: hash('1'), chunkSize: 500, finality: { tag: 'finalized' } },
    prfGenesisRoot: root(1), initialPolicyRoot: root(2), initialMembershipRoot: root(3), artifactManifestRoot: root(4),
    contracts: Object.keys(dependencies).map((role, i) => ({ role, address: `0x${String(i + 1).padStart(40, '0')}`, runtimeCodeHash: codeHash, dependencies: dependencies[role] })),
    storage: { retentionDays: 90, nodes: [
      { url: 'https://storage-a.example', identity: 'storage-a', keyFingerprint: 'key-a', independenceGroup: 'operator-a' },
      { url: 'https://storage-b.example', identity: 'storage-b', keyFingerprint: 'key-b', independenceGroup: 'operator-b' },
    ] },
    headSources: [
      { url: 'https://head-a.example', identity: 'head-a', keyFingerprint: 'head-key-a', independenceGroup: 'head-operator-a' },
      { url: 'https://head-b.example', identity: 'head-b', keyFingerprint: 'head-key-b', independenceGroup: 'head-operator-b' },
    ],
    sourcePins: { evmCommit: 'a'.repeat(40), prfCommit: 'b'.repeat(40) },
  };
}

test('bootstrap candidate requires Base Sepolia, pinned deployment, retention, and independent groups', () => {
  assert.equal(validateBootstrapCandidate(candidate()).network.chainId, '84532');
  const depthFinality = candidate(); depthFinality.network.finality = { depth: 64 };
  assert.deepEqual(validateBootstrapCandidate(depthFinality).network.finality, { depth: 64 });
  const ambiguousFinality = candidate(); ambiguousFinality.network.finality = { tag: 'latest', depth: 64 };
  assert.throws(() => validateBootstrapCandidate(ambiguousFinality), /exactly one tag or depth/);
  const unsupportedTag = candidate(); unsupportedTag.network.finality = { tag: 'latest' };
  assert.throws(() => validateBootstrapCandidate(unsupportedTag), /tag must be finalized or safe/);
  const grouped = candidate(); grouped.storage.nodes[1].independenceGroup = grouped.storage.nodes[0].independenceGroup;
  assert.throws(() => validateBootstrapCandidate(grouped), /distinct origins, identities, key fingerprints, and independence groups/);
  const repeatedHeadKey = candidate(); repeatedHeadKey.headSources[1].keyFingerprint = repeatedHeadKey.headSources[0].keyFingerprint;
  assert.throws(() => validateBootstrapCandidate(repeatedHeadKey), /distinct origins, identities, key fingerprints, and independence groups/);
  const duplicateOrigin = candidate(); duplicateOrigin.storage.nodes[1].url = 'https://storage-a.example/alternate-api';
  assert.throws(() => validateBootstrapCandidate(duplicateOrigin), /distinct origins/);
  const zeroAddress = candidate(); zeroAddress.contracts[0].address = `0x${'0'.repeat(40)}`;
  assert.throws(() => validateBootstrapCandidate(zeroAddress), /deployment address must be nonzero/);
  const credentialedUrl = candidate(); credentialedUrl.headSources[0].url = 'https://token:secret@head-a.example';
  assert.throws(() => validateBootstrapCandidate(credentialedUrl), /credential-free HTTPS/);
  const short = candidate(); short.storage.retentionDays = 30;
  assert.throws(() => validateBootstrapCandidate(short), /at least 90 days/);
  const missingStartAnchor = candidate(); delete missingStartAnchor.network.startBlockHash;
  assert.throws(() => validateBootstrapCandidate(missingStartAnchor), /startBlockHash/);
  const wrongGenesisAnchor = candidate(); wrongGenesisAnchor.network.startBlock = 1; wrongGenesisAnchor.network.startBlockHash = hash('2');
  assert.throws(() => validateBootstrapCandidate(wrongGenesisAnchor), /must equal genesisBlockHash/);
  const unresolved = candidate(); unresolved.contracts[1].dependencies.push('missing-contract');
  assert.throws(() => validateBootstrapCandidate(unresolved), /unresolved dependency/);
  const cyclic = candidate(); cyclic.contracts[0].dependencies.push('authorityAdapter');
  assert.throws(() => validateBootstrapCandidate(cyclic), /dependency cycle/);
});

test('bootstrap output follows RPC verification and is create-only', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prf-bootstrap-'));
  const outputPath = join(directory, 'bootstrap.json');
  const fetchImpl = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getBlockByNumber' ? { hash: hash('1') }
        : method === 'eth_getCode' ? '0x6000' : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    const result = await verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', outputPath, fetchImpl, now: () => '2026-11-30T00:00:00.000Z' });
    assert.equal(result.schema, 'prf/network-bootstrap.v1');
    assert.equal(result.artifactManifestRoot, root(4));
    assert.equal(result.verification.contractChecks.length, 11);
    assert.equal(result.verification.headSourceChecks.length, 2);
    assert.ok(result.verification.headSourceChecks.every(({ contractChecks }) => contractChecks.length === 11));
    assert.deepEqual(result.finality, { mode: 'tag', tag: 'finalized' });
    assert.equal(validateBootstrap(result), result);
    assert.match(result.verification.endpointIndependence, /out of band/);
    assert.deepEqual(JSON.parse(await readFile(outputPath, 'utf8')), result);
    await assert.rejects(verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', outputPath, fetchImpl }), /EEXIST/);
    assert.deepEqual(await readdir(directory), ['bootstrap.json']);
    const dryRunPath = join(directory, 'dry-run.json');
    const dryRun = await verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', outputPath: dryRunPath, dryRun: true, fetchImpl });
    assert.equal(dryRun.verification.contractChecks.length, 11);
    await assert.rejects(readFile(dryRunPath, 'utf8'), /ENOENT/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('bootstrap preflight rejects an insecure or credentialed primary RPC URL', async () => {
  const fetchImpl = async () => { throw new Error('RPC must not be called for an invalid URL'); };
  for (const rpcUrl of ['http://rpc.test', 'https://user:secret@rpc.test', 'https://rpc.test?token=secret']) {
    await assert.rejects(
      verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl, dryRun: true, fetchImpl }),
      /primary RPC URL must be a credential-free HTTPS URL/,
    );
  }
});

test('bootstrap preflight verifies chain, genesis, anchor, and deployment code at every head source', async () => {
  const scenarios = [
    { method: 'eth_chainId', result: '0x1', error: /head source head-b chain ID/ },
    { method: 'eth_getBlockByNumber', param: '0x0', result: { hash: hash('2') }, error: /head source head-b genesis/ },
    { method: 'eth_getBlockByNumber', param: '0x63', result: { hash: hash('2') }, error: /head source head-b event-range anchor/ },
    { method: 'eth_getCode', result: '0x6001', error: /head source head-b runtime code mismatch/ },
  ];
  for (const scenario of scenarios) {
    const fetchImpl = async (url, request) => {
      const { method, params, id } = JSON.parse(request.body);
      const isHeadB = url === 'https://head-b.example';
      const isTarget = isHeadB && method === scenario.method && (scenario.param == null || params[0] === scenario.param);
      const result = isTarget ? scenario.result
        : method === 'eth_chainId' ? '0x14a34'
          : method === 'eth_getBlockByNumber' ? { hash: hash('1') }
            : method === 'eth_getCode' ? '0x6000' : null;
      return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
    };
    await assert.rejects(verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', dryRun: true, fetchImpl }), scenario.error);
  }
});

test('bootstrap refuses an RPC event-range anchor that differs from the candidate pin', async () => {
  const pinned = candidate(); pinned.network.startBlockHash = hash('2');
  const fetchImpl = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getBlockByNumber' && params[0] === '0x0' ? { hash: hash('1') }
        : method === 'eth_getBlockByNumber' && params[0] === '0x63' ? { hash: hash('3') }
          : method === 'eth_getCode' ? '0x6000' : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  await assert.rejects(verifyAndWriteBootstrap({ candidate: pinned, rpcUrl: 'https://rpc.test', dryRun: true, fetchImpl }), /anchor block hash differs from candidate bootstrap/);
});

test('bootstrap refuses wrong RPC genesis or runtime bytecode', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'prf-bootstrap-negative-'));
  const outputPath = join(directory, 'bootstrap.json');
  const fetchImpl = async (_url, request) => {
    const { method, params, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getBlockByNumber' && params[0] === '0x0' ? { hash: hash('2') }
        : method === 'eth_getBlockByNumber' ? { hash: hash('1') }
        : method === 'eth_getCode' ? '0x6000' : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  try {
    await assert.rejects(verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', outputPath, fetchImpl }), /genesis block hash differs/);
    const wrongCode = candidate(); wrongCode.network.genesisBlockHash = hash('2'); wrongCode.network.startBlockHash = hash('1'); wrongCode.contracts[0].runtimeCodeHash = hash('f');
    await assert.rejects(verifyAndWriteBootstrap({ candidate: wrongCode, rpcUrl: 'https://rpc.test', outputPath, fetchImpl }), /runtime code mismatch/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('relay is network-pinned and idempotently returns known transactions', async () => {
  const transactionHash = codeHash;
  const intent = { schema: 'prf/signed-transaction-relay-intent.v1', expectedChainId: '84532', rawTransaction: '0x6000', expectedTransactionHash: transactionHash };
  let submitted = false;
  let sends = 0;
  const fetchImpl = async (_url, request) => {
    const { method, id } = JSON.parse(request.body);
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getTransactionReceipt' ? null
        : method === 'eth_getTransactionByHash' ? submitted ? { hash: transactionHash } : null
          : method === 'eth_sendRawTransaction' ? (submitted = true, sends += 1, transactionHash) : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  assert.deepEqual(await relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl }), { status: 'submitted', transactionHash });
  assert.deepEqual(await relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl }), { status: 'already-known', transactionHash });
  assert.equal(sends, 1);
  await assert.rejects(relaySignedTransaction({ intent: { ...intent, expectedTransactionHash: hash('e') }, rpcUrl: 'http://rpc.test', fetchImpl }), /hash differs/);
  await assert.rejects(relaySignedTransaction({ intent: { ...intent, expectedChainId: '1' }, rpcUrl: 'http://rpc.test', fetchImpl }), /chain ID mismatch/);
});

test('relay retry after an accepted send with a lost response does not resubmit effects', async () => {
  const transactionHash = codeHash;
  const intent = { schema: 'prf/signed-transaction-relay-intent.v1', expectedChainId: '84532', rawTransaction: '0x6000', expectedTransactionHash: transactionHash };
  let accepted = false;
  let sends = 0;
  const fetchImpl = async (_url, request) => {
    const { method, id } = JSON.parse(request.body);
    if (method === 'eth_sendRawTransaction') {
      accepted = true;
      sends += 1;
      throw new Error('simulated response loss after node acceptance');
    }
    const result = method === 'eth_chainId' ? '0x14a34'
      : method === 'eth_getTransactionReceipt' ? null
        : method === 'eth_getTransactionByHash' ? accepted ? { hash: transactionHash } : null
          : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id, result }) };
  };
  await assert.rejects(relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl }), /response loss/);
  assert.deepEqual(await relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl }), { status: 'already-known', transactionHash });
  assert.equal(sends, 1);
});

test('bootstrap rejects JSON-RPC responses for a different request ID or version', async () => {
  const wrongId = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: id + 1, result: '0x14a34' }) };
  };
  await assert.rejects(verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', dryRun: true, fetchImpl: wrongId }), /response version or ID does not match request/);
  const wrongVersion = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '1.0', id, result: '0x14a34' }) };
  };
  await assert.rejects(verifyAndWriteBootstrap({ candidate: candidate(), rpcUrl: 'https://rpc.test', dryRun: true, fetchImpl: wrongVersion }), /response version or ID does not match request/);
});

test('transaction relay rejects uncorrelated or incomplete JSON-RPC responses', async () => {
  const intent = { schema: 'prf/signed-transaction-relay-intent.v1', expectedChainId: '84532', rawTransaction: '0x6000', expectedTransactionHash: codeHash };
  const wrongId = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: id + 1, result: '0x14a34' }) };
  };
  await assert.rejects(relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl: wrongId }), /response version or ID does not match request/);
  const missingResult = async (_url, request) => {
    const { id } = JSON.parse(request.body);
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id }) };
  };
  await assert.rejects(relaySignedTransaction({ intent, rpcUrl: 'http://rpc.test', fetchImpl: missingResult }), /invalid response/);
});
