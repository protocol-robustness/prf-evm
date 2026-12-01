#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareObserverReplicas } from './compare-observer-replicas.mjs';
import { keccak256Hex } from './network-observer.mjs';

const ROOT_DIR = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ANVIL = process.env.ANVIL_BIN || 'anvil';
const FORGE = process.env.FORGE_BIN || 'forge';
const CAST = process.env.CAST_BIN || 'cast';
// Foundry's documented local Anvil account #0 key. Never use outside local tests.
const LOCAL_TEST_PRIVATE_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const FIXTURE = 'test/fixtures/PrfNetworkObserverReplicaFixture.sol:PrfNetworkObserverReplicaFixture';
const OBSERVER = join(ROOT_DIR, 'scripts/network-observer.mjs');
const REPRODUCIBLE_GENESIS_TIME = '1700000000';
const REPRODUCIBLE_BLOCK_TIMES = [1700000001, 1700000002, 1700000003, 1700000004];

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT_DIR, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error) throw new Error(`could not start ${command}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (exit ${result.status})\n${result.stderr}\n${result.stdout}`);
  return result.stdout;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolveListen));
  const port = server.address().port;
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

function startAnvil(port) {
  const child = spawn(ANVIL, [
    '--host', '127.0.0.1', '--port', String(port), '--chain-id', '84532',
    '--timestamp', REPRODUCIBLE_GENESIS_TIME,
  ], { cwd: ROOT_DIR, stdio: ['ignore', 'ignore', 'pipe'] });
  const stderr = [];
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  child.startupErrors = stderr;
  return child;
}

async function rpc(url, method, params = []) {
  const id = Math.floor(Math.random() * 1_000_000_000) + 1;
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`RPC ${method} returned HTTP ${response.status}`);
  const payload = await response.json();
  if (payload?.jsonrpc !== '2.0' || payload.id !== id) throw new Error(`RPC ${method} response identity mismatch`);
  if (payload.error) throw new Error(`RPC ${method} failed: ${payload.error.message ?? 'unknown error'}`);
  if (!Object.hasOwn(payload, 'result')) throw new Error(`RPC ${method} response has no result`);
  return payload.result;
}

async function waitForAnvil(url, child) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Anvil exited early: ${Buffer.concat(child.startupErrors).toString()}`);
    try { return await rpc(url, 'eth_chainId'); } catch { await new Promise((resolveDelay) => setTimeout(resolveDelay, 100)); }
  }
  throw new Error(`Anvil did not start at ${url}`);
}

async function stop(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  let timer;
  child.kill('SIGTERM');
  try {
    await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Anvil did not stop after SIGTERM')), 5000); })]);
  } finally { clearTimeout(timer); }
}

function observerProcess(url, bootstrapPath, statePath) {
  const result = spawnSync(process.execPath, [OBSERVER, bootstrapPath, statePath], {
    cwd: ROOT_DIR, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, PRF_EVM_RPC_URL: url },
  });
  if (result.error) throw new Error(`observer process failed to start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`observer process failed (exit ${result.status})\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout);
}

async function main() {
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'prf-anvil-observer-replication-'));
  const ports = [await freePort(), await freePort()];
  if (ports[0] === ports[1]) throw new Error('failed to allocate distinct local Anvil ports');
  const urls = ports.map((port) => `http://127.0.0.1:${port}`);
  const daemons = [];
  try {
    for (const port of ports) daemons.push(startAnvil(port));
    await Promise.all(urls.map((url, index) => waitForAnvil(url, daemons[index])));
    const genesisBlocks = await Promise.all(urls.map((url) => rpc(url, 'eth_getBlockByNumber', ['0x0', false])));
    const genesisBlockHash = genesisBlocks[0].hash.toLowerCase();
    if (genesisBlocks.some((block) => block.hash.toLowerCase() !== genesisBlockHash)) throw new Error('local Anvil genesis hashes differ');

    const deployments = [];
    for (const url of urls) {
      await rpc(url, 'evm_setNextBlockTimestamp', [REPRODUCIBLE_BLOCK_TIMES[0]]);
      const output = run(FORGE, ['create', FIXTURE, '--rpc-url', url, '--private-key', LOCAL_TEST_PRIVATE_KEY, '--broadcast']);
      const deployed = output.match(/Deployed to:\s*(0x[0-9a-f]{40})/i);
      if (!deployed) throw new Error(`could not parse fixture address from forge output:\n${output}`);
      deployments.push(deployed[1].toLowerCase());
    }
    if (deployments[0] !== deployments[1]) throw new Error('fixture deployment addresses differ across local chains');
    const fixtureAddress = deployments[0];
    const payloads = [`0x${'1'.repeat(64)}`, `0x${'2'.repeat(64)}`];
    for (const url of urls) {
      for (let index = 0; index < payloads.length; index += 1) {
        await rpc(url, 'evm_setNextBlockTimestamp', [REPRODUCIBLE_BLOCK_TIMES[index + 1]]);
        run(CAST, [
          'send', fixtureAddress, 'publish(uint64,bytes32)', String(index + 1), payloads[index],
          '--rpc-url', url, '--private-key', LOCAL_TEST_PRIVATE_KEY,
        ]);
      }
      await rpc(url, 'evm_setNextBlockTimestamp', [REPRODUCIBLE_BLOCK_TIMES[3]]);
      await rpc(url, 'anvil_mine', ['0x1']);
    }
    const codeByNode = await Promise.all(urls.map((url) => rpc(url, 'eth_getCode', [fixtureAddress, 'latest'])));
    if (codeByNode[0] !== codeByNode[1]) throw new Error('fixture runtime code differs across local chains');
    const runtimeCodeHash = keccak256Hex(codeByNode[0]);
    const bootstrap = {
      schema: 'prf/network-observer-bootstrap.v1',
      chainId: '84532',
      genesisBlockHash,
      startBlock: 1,
      startBlockHash: genesisBlockHash,
      chunkSize: 100,
      artifactManifestRoot: `sha256:${'0'.repeat(64)}`,
      finality: { mode: 'depth', depth: 1 },
      contracts: [{ role: 'observerFixture', address: fixtureAddress, runtimeCodeHash }],
    };
    const bootstrapPath = join(temporaryRoot, 'public-bootstrap.json');
    await writeFile(bootstrapPath, `${JSON.stringify(bootstrap, null, 2)}\n`);
    const statePaths = [join(temporaryRoot, 'observer-a.json'), join(temporaryRoot, 'observer-b.json')];
    const observerRuns = urls.map((url, index) => observerProcess(url, bootstrapPath, statePaths[index]));
    const replicas = await Promise.all(statePaths.map(async (statePath, index) => ({
      identity: `local-anvil-observer-${index + 1}`,
      independenceGroup: `same-host-local-process-${index + 1}`,
      state: JSON.parse(await readFile(statePath, 'utf8')),
    })));
    for (const { state } of replicas) {
      if (!state.lastSync?.completeness?.includes('receipts reproduce each receiptsRoot')) throw new Error('observer state lacks receipt-trie verification evidence');
      if (!state.lastSync?.completeness?.includes('full transactions reproduce each transactionsRoot')) throw new Error('observer state lacks transaction-trie verification evidence');
      if (!state.lastSync?.blockHeaderCoverage?.includes('block-hash-verified')) throw new Error('observer state lacks block-header hash verification evidence');
    }
    const comparison = compareObserverReplicas({ bootstrap, replicas });
    if (comparison.eventCount !== payloads.length) throw new Error(`expected ${payloads.length} observed fixture events, received ${comparison.eventCount}`);
    process.stdout.write(`${JSON.stringify({
      schema: 'prf/local-anvil-observer-replication.v1',
      chainId: bootstrap.chainId,
      genesisBlockHash,
      fixtureAddress,
      runtimeCodeHash,
      observerProcesses: observerRuns.length,
      nodes: urls.length,
      cursor: comparison.cursor,
      eventCount: comparison.eventCount,
      observerStateRoot: comparison.stateRoot,
      rootAgreement: true,
      headerHashVerification: true,
      transactionsTrieRootVerification: true,
      receiptsTrieRootVerification: true,
      ethGetLogsReceiptCrossCheck: true,
      limitation: 'two separately initialized local Anvil chains and observer processes on one host; source identities are local declarations, not authenticated independent operators',
    }, null, 2)}\n`);
  } finally {
    for (const child of daemons) await stop(child).catch(() => child.kill('SIGKILL'));
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
