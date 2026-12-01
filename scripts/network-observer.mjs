#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, basename, join } from 'node:path';

const quantity = (value, name) => {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) throw new Error(`invalid ${name}`);
  return BigInt(value);
};
const hex = (value) => `0x${value.toString(16)}`;
const normalizeHash = (value, name) => {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(`invalid ${name}`);
  return value.toLowerCase();
};

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function bootstrapFingerprint(bootstrap) {
  validateBootstrap(bootstrap);
  return `sha256:${createHash('sha256').update(canonicalJson(bootstrap)).digest('hex')}`;
}

const MASK_64 = (1n << 64n) - 1n;
const KECCAK_ROUNDS = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROTATIONS = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39,
  41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
];

function keccakPermutation(state) {
  for (const roundConstant of KECCAK_ROUNDS) {
    const column = new Array(5);
    for (let x = 0; x < 5; x += 1) column[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    const delta = column.map((_, x) => column[(x + 4) % 5] ^ ((column[(x + 1) % 5] << 1n | column[(x + 1) % 5] >> 63n) & MASK_64));
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) state[x + 5 * y] ^= delta[x];
    const moved = new Array(25).fill(0n);
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) {
      const index = x + 5 * y;
      const rotation = KECCAK_ROTATIONS[index];
      const lane = state[index];
      const rotated = rotation === 0 ? lane : ((lane << BigInt(rotation)) | (lane >> BigInt(64 - rotation))) & MASK_64;
      moved[y + 5 * ((2 * x + 3 * y) % 5)] = rotated;
    }
    for (let y = 0; y < 5; y += 1) for (let x = 0; x < 5; x += 1) {
      state[x + 5 * y] = moved[x + 5 * y] ^ ((~moved[(x + 1) % 5 + 5 * y]) & moved[(x + 2) % 5 + 5 * y]);
    }
    state[0] ^= roundConstant;
  }
}

export function keccak256Hex(hexBytes) {
  if (typeof hexBytes !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(hexBytes)) throw new Error('runtime code is not even-length hex bytes');
  const input = Buffer.from(hexBytes.slice(2), 'hex');
  const rate = 136;
  const paddedLength = Math.ceil((input.length + 1) / rate) * rate;
  const padded = Buffer.alloc(paddedLength);
  input.copy(padded);
  padded[input.length] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  const state = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate; i += 1) state[Math.floor(i / 8)] ^= BigInt(padded[offset + i]) << BigInt((i % 8) * 8);
    keccakPermutation(state);
  }
  const digest = Buffer.alloc(32);
  for (let i = 0; i < digest.length; i += 1) digest[i] = Number((state[Math.floor(i / 8)] >> BigInt((i % 8) * 8)) & 0xffn);
  return `0x${digest.toString('hex')}`;
}

export function validateBootstrap(bootstrap) {
  if (!['prf/network-observer-bootstrap.v1', 'prf/network-bootstrap.v1'].includes(bootstrap?.schema)) throw new Error('unsupported bootstrap schema');
  if (!/^(0|[1-9][0-9]*)$/.test(String(bootstrap.chainId))) throw new Error('chainId must be a decimal integer string');
  if (!Number.isSafeInteger(bootstrap.startBlock) || bootstrap.startBlock < 1) throw new Error('startBlock must be a positive safe integer');
  if (!Number.isSafeInteger(bootstrap.chunkSize) || bootstrap.chunkSize < 1 || bootstrap.chunkSize > 10_000) throw new Error('chunkSize must be from 1 through 10000');
  normalizeHash(bootstrap.genesisBlockHash, 'genesisBlockHash');
  normalizeHash(bootstrap.startBlockHash, 'startBlockHash');
  if (bootstrap.startBlock === 1 && bootstrap.startBlockHash.toLowerCase() !== bootstrap.genesisBlockHash.toLowerCase()) {
    throw new Error('startBlockHash must equal genesisBlockHash when startBlock is 1');
  }
  if (typeof bootstrap.artifactManifestRoot !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(bootstrap.artifactManifestRoot)) throw new Error('bootstrap must pin a lowercase artifactManifestRoot');
  if (!Array.isArray(bootstrap.contracts) || bootstrap.contracts.length === 0) throw new Error('bootstrap must pin at least one event contract');
  const addresses = new Set();
  const roles = new Set();
  for (const contract of bootstrap.contracts) {
    if (!/^0x[0-9a-f]{40}$/i.test(contract.address) || typeof contract.role !== 'string' || !contract.role) throw new Error('each contract needs a role and EVM address');
    if (typeof contract.runtimeCodeHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(contract.runtimeCodeHash)) throw new Error('each contract needs a pinned runtimeCodeHash');
    if (addresses.has(contract.address.toLowerCase()) || roles.has(contract.role)) throw new Error('contract addresses and roles must be unique');
    addresses.add(contract.address.toLowerCase());
    roles.add(contract.role);
  }
  const mode = bootstrap.finality?.mode;
  if (mode === 'tag') {
    if (!['finalized', 'safe'].includes(bootstrap.finality.tag)) throw new Error('finality tag must be finalized or safe');
  } else if (mode === 'depth') {
    if (!Number.isSafeInteger(bootstrap.finality.depth) || bootstrap.finality.depth < 1) throw new Error('finality depth must be a positive safe integer');
  } else throw new Error('finality mode must be tag or depth');
  return bootstrap;
}

export function normalizeLogs(logs, contractsByAddress, fromBlock, toBlock) {
  const unique = new Map();
  for (const log of logs) {
    if (log.removed === true) throw new Error('RPC reported a removed log in the finalized range');
    const address = log.address?.toLowerCase();
    if (!contractsByAddress.has(address)) throw new Error('RPC returned a log from an unpinned contract');
    const blockNumber = quantity(log.blockNumber, 'log.blockNumber');
    if (blockNumber < fromBlock || blockNumber > toBlock) throw new Error('RPC returned a log outside the requested range');
    normalizeHash(log.blockHash, 'log.blockHash');
    normalizeHash(log.transactionHash, 'log.transactionHash');
    const transactionIndex = quantity(log.transactionIndex, 'log.transactionIndex');
    const logIndex = quantity(log.logIndex, 'log.logIndex');
    if (!Array.isArray(log.topics) || log.topics.some((topic) => !/^0x[0-9a-f]*$/i.test(topic)) || !/^0x(?:[0-9a-f]{2})*$/i.test(log.data)) throw new Error('malformed EVM log payload');
    const normalized = { ...log, address, blockHash: log.blockHash.toLowerCase(), transactionHash: log.transactionHash.toLowerCase(), blockNumber: hex(blockNumber), transactionIndex: hex(transactionIndex), logIndex: hex(logIndex), contractRole: contractsByAddress.get(address) };
    const id = `${normalized.blockHash}:${normalized.transactionHash}:${normalized.logIndex}`;
    const previous = unique.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(normalized)) throw new Error(`conflicting duplicate log ${id}`);
    unique.set(id, normalized);
  }
  return [...unique.values()].sort((a, b) => {
    for (const key of ['blockNumber', 'transactionIndex', 'logIndex']) {
      const left = quantity(a[key], key);
      const right = quantity(b[key], key);
      if (left !== right) return left < right ? -1 : 1;
    }
    return a.blockHash < b.blockHash ? -1 : a.blockHash > b.blockHash ? 1 : 0;
  });
}

function eventProjection(logs) {
  return logs.map(({ address, topics, data, blockNumber, transactionIndex, logIndex, transactionHash, blockHash, contractRole }) => ({
    address, topics, data, blockNumber, transactionIndex, logIndex, transactionHash, blockHash, contractRole,
  }));
}

async function createRpc(rpcUrl, fetchImpl) {
  let id = 0;
  return async (method, params) => {
    const requestId = ++id;
    const response = await fetchImpl(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`RPC HTTP ${response.status} for ${method}`);
    const payload = await response.json();
    if (payload?.jsonrpc !== '2.0' || payload.id !== requestId) throw new Error(`RPC ${method} failed: response version or ID does not match request`);
    if (payload.error) throw new Error(`RPC ${method} failed: ${payload.error.message ?? 'unknown error'}`);
    if (!Object.hasOwn(payload, 'result')) throw new Error(`RPC ${method} response has no result`);
    return payload.result;
  };
}

async function atomicWrite(path, value) {
  const temp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  try {
    const { open } = await import('node:fs/promises');
    const handle = await open(temp, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export async function syncObserver({ rpcUrl, bootstrap, statePath, fetchImpl = fetch }) {
  validateBootstrap(bootstrap);
  const rpc = await createRpc(rpcUrl, fetchImpl);
  const actualChainId = quantity(await rpc('eth_chainId', []), 'eth_chainId');
  if (actualChainId !== BigInt(bootstrap.chainId)) throw new Error('RPC chain ID differs from trusted bootstrap');
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  if (!genesis || normalizeHash(genesis.hash, 'genesis block hash') !== bootstrap.genesisBlockHash.toLowerCase()) throw new Error('RPC genesis block hash differs from trusted bootstrap');

  let state;
  try { state = JSON.parse(await readFile(statePath, 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (state && (state.schema !== 'prf/network-observer-state.v1' || state.chainId !== String(bootstrap.chainId) || state.genesisBlockHash !== bootstrap.genesisBlockHash.toLowerCase())) throw new Error('persisted state is for a different chain or genesis');
  if (state && state.bootstrapFingerprint !== bootstrapFingerprint(bootstrap)) throw new Error('persisted state bootstrap fingerprint differs from trusted bootstrap');
  if (state && (!state.cursor || !Number.isSafeInteger(state.cursor.number) || state.cursor.number < 0 || !/^0x[0-9a-f]{64}$/.test(state.cursor.hash) || !Array.isArray(state.logs))) throw new Error('persisted observer state is malformed');
  if (state && state.cursor.number < bootstrap.startBlock - 1) throw new Error('persisted cursor precedes the trusted bootstrap anchor');

  const contractsByAddress = new Map(bootstrap.contracts.map(({ address, role }) => [address.toLowerCase(), role]));
  if (state) {
    const normalizedStateLogs = normalizeLogs(state.logs, contractsByAddress, BigInt(bootstrap.startBlock), BigInt(state.cursor.number));
    if (JSON.stringify(normalizedStateLogs) !== JSON.stringify(state.logs)) throw new Error('persisted observer logs are not canonical, unique, and ordered');
  }
  for (const contract of bootstrap.contracts) {
    const code = await rpc('eth_getCode', [contract.address, 'latest']);
    if (typeof code !== 'string' || !/^0x[0-9a-f]+$/i.test(code) || code === '0x') throw new Error(`no runtime code for pinned ${contract.role} contract`);
    // Ethereum Keccak-256 differs from Node's built-in standardized SHA3-256.
    const codeHash = keccak256Hex(code);
    if (codeHash !== contract.runtimeCodeHash.toLowerCase()) throw new Error(`runtime code hash mismatch for ${contract.role}`);
  }

  if (!state) {
    const anchorNumber = BigInt(bootstrap.startBlock - 1);
    const anchor = await rpc('eth_getBlockByNumber', [hex(anchorNumber), false]);
    if (!anchor) throw new Error('unable to fetch event-range anchor block');
    if (normalizeHash(anchor.hash, 'event-range anchor block hash') !== bootstrap.startBlockHash.toLowerCase()) {
      throw new Error('event-range anchor block hash differs from trusted bootstrap');
    }
    state = {
      schema: 'prf/network-observer-state.v1', chainId: String(bootstrap.chainId),
      genesisBlockHash: bootstrap.genesisBlockHash.toLowerCase(),
      bootstrapFingerprint: bootstrapFingerprint(bootstrap),
      cursor: { number: Number(anchorNumber), hash: normalizeHash(anchor.hash, 'anchor block hash') },
      logs: [],
    };
  }

  const cursorBlock = await rpc('eth_getBlockByNumber', [hex(BigInt(state.cursor.number)), false]);
  if (!cursorBlock || normalizeHash(cursorBlock.hash, 'cursor block hash') !== state.cursor.hash) throw new Error('finalized cursor block changed; reorg detected and replay from trusted bootstrap is required');
  let finalized;
  if (bootstrap.finality.mode === 'tag') {
    finalized = await rpc('eth_getBlockByNumber', [bootstrap.finality.tag, false]);
  } else {
    const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
    if (!latest) throw new Error('latest block unavailable');
    const latestNumber = quantity(latest.number, 'latest block number');
    if (latestNumber < BigInt(bootstrap.finality.depth)) throw new Error('chain is shorter than configured finality depth');
    finalized = await rpc('eth_getBlockByNumber', [hex(latestNumber - BigInt(bootstrap.finality.depth)), false]);
  }
  if (!finalized) throw new Error('configured finality head unavailable');
  const target = quantity(finalized.number, 'finalized block number');
  if (target < BigInt(state.cursor.number)) throw new Error('finality head moved behind persisted cursor');
  const rangeStart = BigInt(state.cursor.number) + 1n;
  const hasNewBlocks = rangeStart <= target;
  const added = [];
  let from = rangeStart;
  let expectedParentHash = state.cursor.hash;
  const canonicalBlockHashes = new Map();
  while (from <= target) {
    const to = from + BigInt(bootstrap.chunkSize) - 1n < target ? from + BigInt(bootstrap.chunkSize) - 1n : target;
    const blocks = new Map();
    for (let blockNumber = from; blockNumber <= to; blockNumber += 1n) {
      const block = await rpc('eth_getBlockByNumber', [hex(blockNumber), true]);
      if (!block || quantity(block.number, 'canonical block number') !== blockNumber) throw new Error('canonical block range is missing or misnumbered');
      const blockHash = normalizeHash(block.hash, 'canonical block hash');
      const parentHash = normalizeHash(block.parentHash, 'canonical block parent hash');
      if (parentHash !== expectedParentHash) throw new Error('canonical block range has a missing or inconsistent parent link');
      if (!Array.isArray(block.transactions)) throw new Error('canonical block is missing its full transaction list');
      const transactions = block.transactions.map((transaction, index) => {
        if (!transaction || typeof transaction !== 'object' || typeof transaction.hash !== 'string') {
          throw new Error('canonical block did not return full transaction objects');
        }
        return { hash: normalizeHash(transaction.hash, 'transaction hash'), index };
      });
      canonicalBlockHashes.set(blockNumber, blockHash);
      blocks.set(blockNumber, { hash: blockHash, transactions });
      expectedParentHash = blockHash;
    }
    const rangeLogs = [];
    for (const contract of bootstrap.contracts) {
      rangeLogs.push(...await rpc('eth_getLogs', [{ address: contract.address, fromBlock: hex(from), toBlock: hex(to) }]));
    }
    const normalized = normalizeLogs(rangeLogs, contractsByAddress, from, to);
    const receiptLogs = [];
    for (const [blockNumber, block] of blocks) {
      for (const transaction of block.transactions) {
        const receipt = await rpc('eth_getTransactionReceipt', [transaction.hash]);
        if (!receipt) throw new Error(`transaction receipt missing for ${transaction.hash}`);
        if (
          normalizeHash(receipt.transactionHash, 'receipt transaction hash') !== transaction.hash
            || normalizeHash(receipt.blockHash, 'receipt block hash') !== block.hash
            || quantity(receipt.blockNumber, 'receipt block number') !== blockNumber
            || quantity(receipt.transactionIndex, 'receipt transaction index') !== BigInt(transaction.index)
        ) throw new Error(`transaction receipt is not bound to its canonical block position: ${transaction.hash}`);
        if (!Array.isArray(receipt.logs)) throw new Error(`transaction receipt logs are missing for ${transaction.hash}`);
        receiptLogs.push(...receipt.logs.filter((log) => contractsByAddress.has(log.address?.toLowerCase())));
      }
    }
    const normalizedReceiptLogs = normalizeLogs(receiptLogs, contractsByAddress, from, to);
    if (canonicalJson(eventProjection(normalized)) !== canonicalJson(eventProjection(normalizedReceiptLogs))) {
      throw new Error('eth_getLogs result differs from logs reconstructed from canonical transaction receipts');
    }
    for (const log of normalized) {
      const blockNumber = quantity(log.blockNumber, 'log.blockNumber');
      if (canonicalBlockHashes.get(blockNumber) !== log.blockHash) throw new Error('log does not match the canonical block hash');
      added.push(log);
    }
    from = to + 1n;
  }
  if (target > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('finalized block exceeds safe persisted block-number range');
  const targetBlock = await rpc('eth_getBlockByNumber', [hex(target), false]);
  if (!targetBlock || normalizeHash(targetBlock.hash, 'finalized target block hash') !== normalizeHash(finalized.hash, 'finalized head hash')) throw new Error('finalized range endpoint changed during synchronization');
  const nextState = {
    ...state,
    cursor: { number: Number(target), hash: normalizeHash(finalized.hash, 'finalized block hash') },
    logs: [...state.logs, ...added],
    lastSync: {
      fromBlock: hasNewBlocks ? Number(rangeStart) : null,
      toBlock: hasNewBlocks ? Number(target) : null,
      observedAt: new Date().toISOString(),
      queriedContractRoles: bootstrap.contracts.map(({ role }) => role),
      blockHeaderCoverage: hasNewBlocks ? 'complete-parent-linked-range; rpc-asserted' : 'no-new-blocks; cursor-revalidated',
      completeness: 'eth_getLogs cross-checked against full-block transaction receipts; rpc-asserted; independent witness reconstruction required',
    },
  };
  await atomicWrite(statePath, nextState);
  return { cursor: nextState.cursor, addedLogs: added.length, totalLogs: nextState.logs.length, statePath };
}

export async function rebuildObserver({ rpcUrl, bootstrap, statePath, fetchImpl = fetch, now = () => new Date().toISOString() }) {
  try {
    return await syncObserver({ rpcUrl, bootstrap, statePath, fetchImpl });
  } catch (error) {
    if (!/finalized cursor block changed; reorg detected/.test(error.message)) throw error;
  }
  const suffix = now().replace(/[^0-9TZ-]/g, '-');
  const archivePath = `${statePath}.reorg-${suffix}`;
  await rename(statePath, archivePath);
  const result = await syncObserver({ rpcUrl, bootstrap, statePath, fetchImpl });
  return { ...result, rebuiltFromTrustedBootstrap: true, reorgArchivePath: archivePath };
}

async function main() {
  const [bootstrapPath, statePath, ...flags] = process.argv.slice(2);
  if (!bootstrapPath || !statePath || flags.some((flag) => flag !== '--rebuild') || !process.env.PRF_EVM_RPC_URL) throw new Error('usage: PRF_EVM_RPC_URL=... node scripts/network-observer.mjs <bootstrap.json> <state.json> [--rebuild]');
  const bootstrap = JSON.parse(await readFile(bootstrapPath, 'utf8'));
  const sync = flags.includes('--rebuild') ? rebuildObserver : syncObserver;
  const result = await sync({ rpcUrl: process.env.PRF_EVM_RPC_URL, bootstrap, statePath });
  console.log(JSON.stringify(result));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
