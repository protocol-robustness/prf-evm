#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyArtifactCar } from './artifact-car.mjs';
import { verifyArtifactManifest } from './artifact-manifest.mjs';

const rootDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const ipfs = process.env.IPFS_BIN || 'ipfs';
const carPath = join(rootDir, 'test/fixtures/prf-artifact-dag-pb-v1.car');
const manifestPath = join(rootDir, 'test/fixtures/prf-artifact-dag-pb-v1.json');

function runIpfs(repo, args, { binary = false } = {}) {
  const result = spawnSync(ipfs, args, {
    cwd: rootDir,
    env: { ...process.env, ...(repo ? { IPFS_PATH: repo } : {}) },
    encoding: binary ? null : 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw new Error(`could not start ${ipfs}: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${ipfs} ${args.join(' ')} failed (exit ${result.status})\n${result.stderr?.toString() ?? ''}`);
  return result.stdout;
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
  return port;
}

function startDaemon(repo) {
  const child = spawn(ipfs, ['daemon'], {
    cwd: rootDir,
    env: { ...process.env, IPFS_PATH: repo },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const errorOutput = [];
  child.stderr.on('data', (chunk) => errorOutput.push(chunk));
  child.failureOutput = errorOutput;
  return child;
}

function readCarVarint(bytes, offset) {
  let value = 0n;
  let shift = 0n;
  for (let index = offset; index < bytes.length && shift <= 63n; index += 1) {
    const byte = bytes[index];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const length = index + 1 - offset;
      if (length > 1 && value < (1n << BigInt(7 * (length - 1)))) throw new Error('non-canonical CAR varint in exported archive');
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CAR varint exceeds safe integer range');
      return { value: Number(value), offset: index + 1 };
    }
    shift += 7n;
  }
  throw new Error('truncated or oversized CAR varint in exported archive');
}

function removeLastCarSection(carBytes) {
  const header = readCarVarint(carBytes, 0);
  const headerEnd = header.offset + header.value;
  if (headerEnd > carBytes.length) throw new Error('truncated CAR header in exported archive');
  const sections = [];
  let offset = headerEnd;
  while (offset < carBytes.length) {
    const sectionStart = offset;
    const section = readCarVarint(carBytes, offset);
    offset = section.offset + section.value;
    if (offset > carBytes.length) throw new Error('truncated CAR block section in exported archive');
    sections.push(carBytes.subarray(sectionStart, offset));
  }
  if (sections.length < 2) throw new Error('exported CAR needs at least two sections for a missing-block negative');
  return Buffer.concat([carBytes.subarray(0, headerEnd), ...sections.slice(0, -1)]);
}

async function waitForApi(apiUrl, child) {
  const deadline = Date.now() + 20_000;
  let lastError;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Kubo daemon exited early: ${Buffer.concat(child.failureOutput).toString()}`);
    try {
      const response = await fetch(`${apiUrl}/api/v0/id`, { method: 'POST', signal: AbortSignal.timeout(1000) });
      if (response.ok) return response.json();
      lastError = new Error(`Kubo API returned HTTP ${response.status}`);
    } catch (error) { lastError = error; }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  throw new Error(`Kubo API did not become ready: ${lastError?.message ?? 'timeout'}`);
}

async function stopDaemon(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
  let timer;
  child.kill('SIGTERM');
  try {
    await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Kubo daemon did not stop after SIGTERM')), 10_000); })]);
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const version = runIpfs('', ['version']).toString().trim();
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  verifyArtifactManifest(manifest, { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot });
  const temporaryRoot = await mkdtemp(join(tmpdir(), 'prf-kubo-replication-'));
  const repos = [
    join(temporaryRoot, 'node-a'), join(temporaryRoot, 'node-b'),
    join(temporaryRoot, 'fresh-client-from-b'), join(temporaryRoot, 'fresh-client-from-a'),
  ];
  const ports = [];
  const selectedPorts = new Set();
  const allocatePort = async () => {
    let port;
    do { port = await freePort(); } while (selectedPorts.has(port));
    selectedPorts.add(port);
    return port;
  };
  for (let index = 0; index < repos.length; index += 1) {
    ports.push({ api: await allocatePort(), gateway: await allocatePort(), swarm: await allocatePort() });
  }
  const daemons = [];
  try {
    for (const [index, repo] of repos.entries()) {
      runIpfs(repo, ['init', '--empty-repo']);
      runIpfs(repo, ['config', 'Addresses.API', `/ip4/127.0.0.1/tcp/${ports[index].api}`]);
      runIpfs(repo, ['config', 'Addresses.Gateway', `/ip4/127.0.0.1/tcp/${ports[index].gateway}`]);
      runIpfs(repo, ['config', '--json', 'Addresses.Swarm', JSON.stringify([`/ip4/127.0.0.1/tcp/${ports[index].swarm}`])]);
      runIpfs(repo, ['bootstrap', 'rm', '--all']);
    }
    const apiUrls = ports.map(({ api }) => `http://127.0.0.1:${api}`);
    for (const repo of repos.slice(0, 2)) daemons.push(startDaemon(repo));
    const nodes = await Promise.all(apiUrls.slice(0, 2).map((url, index) => waitForApi(url, daemons[index])));
    runIpfs(repos[0], ['dag', 'import', carPath]);
    const peerAddress = `/ip4/127.0.0.1/tcp/${ports[0].swarm}/p2p/${nodes[0].ID}`;
    runIpfs(repos[1], ['swarm', 'connect', peerAddress]);
    runIpfs(repos[1], ['pin', 'add', manifest.artifacts[0].cid, '--progress=false']);
    await stopDaemon(daemons[0]);
    const freshClient = startDaemon(repos[2]);
    daemons.push(freshClient);
    const freshClientNode = await waitForApi(apiUrls[2], freshClient);
    const replicaAddress = `/ip4/127.0.0.1/tcp/${ports[1].swarm}/p2p/${nodes[1].ID}`;
    runIpfs(repos[2], ['swarm', 'connect', replicaAddress]);
    runIpfs(repos[2], ['pin', 'add', manifest.artifacts[0].cid, '--progress=false']);
    const replicatedCar = runIpfs(repos[2], ['dag', 'export', manifest.artifacts[0].cid, '--progress=false'], { binary: true });
    const verified = verifyArtifactCar({ carBytes: replicatedCar, artifacts: manifest.artifacts });
    if (!verified.verified) throw new Error('replicated DAG CAR failed artifact verification');
    await stopDaemon(daemons[1]);
    const restartedOrigin = startDaemon(repos[0]);
    daemons.push(restartedOrigin);
    await waitForApi(apiUrls[0], restartedOrigin);
    const secondFreshClient = startDaemon(repos[3]);
    daemons.push(secondFreshClient);
    const secondFreshClientNode = await waitForApi(apiUrls[3], secondFreshClient);
    if (freshClientNode.ID === secondFreshClientNode.ID
      || [nodes[0].ID, nodes[1].ID].includes(freshClientNode.ID)
      || [nodes[0].ID, nodes[1].ID].includes(secondFreshClientNode.ID)) {
      throw new Error('fresh-client Kubo identities must be distinct from each other and both storage nodes');
    }
    const originAddress = `/ip4/127.0.0.1/tcp/${ports[0].swarm}/p2p/${nodes[0].ID}`;
    runIpfs(repos[3], ['swarm', 'connect', originAddress]);
    runIpfs(repos[3], ['pin', 'add', manifest.artifacts[0].cid, '--progress=false']);
    const originCar = runIpfs(repos[3], ['dag', 'export', manifest.artifacts[0].cid, '--progress=false'], { binary: true });
    const originVerified = verifyArtifactCar({ carBytes: originCar, artifacts: manifest.artifacts });
    if (!originVerified.verified || originVerified.blockCount !== verified.blockCount) {
      throw new Error('origin DAG CAR failed artifact verification after replica shutdown');
    }
    const tamperedCar = Buffer.from(replicatedCar);
    tamperedCar[tamperedCar.length - 1] ^= 0x01;
    let tamperRejected = false;
    try {
      verifyArtifactCar({ carBytes: tamperedCar, artifacts: manifest.artifacts });
    } catch (error) {
      if (!/does not match its CID digest/.test(error.message)) throw error;
      tamperRejected = true;
    }
    if (!tamperRejected) throw new Error('replicated CAR verifier accepted a tampered block');
    let missingBlockRejected = false;
    try {
      verifyArtifactCar({ carBytes: removeLastCarSection(replicatedCar), artifacts: manifest.artifacts });
    } catch (error) {
      if (!/CAR root block .*failed verification|CAR is missing linked block/.test(error.message)) throw error;
      missingBlockRejected = true;
    }
    if (!missingBlockRejected) throw new Error('replicated CAR verifier accepted a missing block');
    process.stdout.write(`${JSON.stringify({
      schema: 'prf/local-kubo-replication-reproduction.v1',
      kuboVersion: version,
      nodeProcesses: 4,
      separateRepositoryPaths: true,
      originNodeStoppedBeforeFreshClientFetch: true,
      replicaStoppedBeforeSecondFreshClientFetch: true,
      freshClients: 2,
      freshClientIdentities: [freshClientNode.ID, secondFreshClientNode.ID],
      artifactManifestRoot: manifest.manifestRoot,
      rootCids: verified.rootCids,
      verifiedBlocks: verified.blockCount,
      replicaBServedWithOriginOffline: true,
      originServedWithReplicaOffline: true,
      tamperRejected,
      missingBlockRejected,
      result: 'node B fetched and pinned the CAR closure over local Bitswap; separate empty clients retrieved and verified it from node B with node A stopped, then from node A with node B stopped; tampered and missing-block exports were rejected',
      limitation: 'four Kubo processes use independent local repositories on one host; this does not prove independent operators, production storage, retention, signed node identities, or deployment availability',
    }, null, 2)}\n`);
  } finally {
    for (const child of daemons) await stopDaemon(child).catch(() => child.kill('SIGKILL'));
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
