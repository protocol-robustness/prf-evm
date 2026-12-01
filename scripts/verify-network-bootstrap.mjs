#!/usr/bin/env node

import { randomUUID } from 'node:crypto';
import { link, open, readFile, rm, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { keccak256Hex } from './network-observer.mjs';

const ROOT = /^sha256:[0-9a-f]{64}$/;
const HASH = /^0x[0-9a-f]{64}$/i;
const ADDRESS = /^0x[0-9a-f]{40}$/i;
export const REQUIRED_NETWORK_CONTRACT_ROLES = [
  'genesis', 'authorityAdapter', 'configurationExecutor', 'verifierRegistry',
  'statementAdmission', 'evidenceAnchor', 'registry', 'operationPolicy',
  'operations', 'checkpointAuthority', 'checkpoint',
];

function requireRoot(value, label) {
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`${label} must be a lowercase sha256 root`);
}

async function writeExclusiveAtomic(outputPath, contents) {
  const temporaryPath = join(dirname(outputPath), `.${basename(outputPath)}.${randomUUID()}.tmp`);
  const handle = await open(temporaryPath, 'wx', 0o644);
  try {
    await handle.writeFile(contents);
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(temporaryPath, { force: true });
    throw error;
  }
  await handle.close();
  try {
    // Hard-link creation is atomic and fails if the destination already exists.
    await link(temporaryPath, outputPath);
  } finally {
    await unlink(temporaryPath).catch(() => {});
  }
}

export function validateBootstrapCandidate(candidate) {
  if (candidate?.schema !== 'prf/network-bootstrap-candidate.v1') throw new Error('unsupported bootstrap candidate schema');
  if (candidate.network?.chainId !== '84532') throw new Error('pilot bootstrap must pin Base Sepolia chain ID 84532');
  if (!HASH.test(candidate.network.genesisBlockHash ?? '')) throw new Error('network genesis block hash is required');
  if (!Number.isSafeInteger(candidate.network.startBlock) || candidate.network.startBlock < 1) throw new Error('network startBlock must be a positive safe integer');
  if (!HASH.test(candidate.network.startBlockHash ?? '')) throw new Error('network startBlockHash is required');
  if (candidate.network.startBlock === 1 && candidate.network.startBlockHash.toLowerCase() !== candidate.network.genesisBlockHash.toLowerCase()) {
    throw new Error('network startBlockHash must equal genesisBlockHash when startBlock is 1');
  }
  if (!Number.isSafeInteger(candidate.network.chunkSize) || candidate.network.chunkSize < 1 || candidate.network.chunkSize > 10_000) throw new Error('network chunkSize must be from 1 through 10000');
  const finality = candidate.network.finality;
  const hasFinalityTag = finality && Object.hasOwn(finality, 'tag');
  const hasFinalityDepth = finality && Object.hasOwn(finality, 'depth');
  if (Boolean(hasFinalityTag) === Boolean(hasFinalityDepth) || Object.keys(finality ?? {}).length !== 1) {
    throw new Error('network finality must specify exactly one tag or depth');
  }
  if (hasFinalityTag && !['finalized', 'safe'].includes(finality.tag)) throw new Error('network finality tag must be finalized or safe');
  if (hasFinalityDepth && !(Number.isSafeInteger(finality.depth) && finality.depth > 0)) throw new Error('network finality depth must be a positive safe integer');
  requireRoot(candidate.prfGenesisRoot, 'prfGenesisRoot');
  requireRoot(candidate.initialPolicyRoot, 'initialPolicyRoot');
  requireRoot(candidate.initialMembershipRoot, 'initialMembershipRoot');
  requireRoot(candidate.artifactManifestRoot, 'artifactManifestRoot');
  if (!Array.isArray(candidate.contracts) || candidate.contracts.length < REQUIRED_NETWORK_CONTRACT_ROLES.length) throw new Error('bootstrap needs the full pinned foundation dependency closure');
  const contractAddresses = new Set();
  const contractRoles = new Set();
  for (const contract of candidate.contracts) {
    if (!contract.role || !ADDRESS.test(contract.address ?? '') || !HASH.test(contract.runtimeCodeHash ?? '') || !Array.isArray(contract.dependencies)) throw new Error('each contract needs a role, address, runtime code hash, and dependency list');
    if (/^0x0{40}$/i.test(contract.address)) throw new Error(`${contract.role} deployment address must be nonzero`);
    if (contractAddresses.has(contract.address.toLowerCase()) || contractRoles.has(contract.role)) throw new Error('contract roles and addresses must be unique');
    contractAddresses.add(contract.address.toLowerCase());
    contractRoles.add(contract.role);
  }
  for (const role of REQUIRED_NETWORK_CONTRACT_ROLES) if (!contractRoles.has(role)) throw new Error(`missing required ${role} deployment`);
  const byRole = new Map(candidate.contracts.map((contract) => [contract.role, contract]));
  for (const contract of candidate.contracts) {
    for (const dependency of contract.dependencies) if (!byRole.has(dependency)) throw new Error(`${contract.role} has unresolved dependency ${dependency}`);
  }
  const visiting = new Set();
  const visited = new Set();
  const visit = (role) => {
    if (visiting.has(role)) throw new Error(`deployment dependency cycle includes ${role}`);
    if (visited.has(role)) return;
    visiting.add(role);
    for (const dependency of byRole.get(role).dependencies) visit(dependency);
    visiting.delete(role);
    visited.add(role);
  };
  for (const role of byRole.keys()) visit(role);
  if (!Array.isArray(candidate.storage?.nodes) || candidate.storage.nodes.length < 2) throw new Error('two storage operators are required');
  if (!Number.isSafeInteger(candidate.storage.retentionDays) || candidate.storage.retentionDays < 90) throw new Error('pilot artifact retention must be at least 90 days');
  if (!Array.isArray(candidate.headSources) || candidate.headSources.length < 2) throw new Error('two head observation sources are required');
  for (const [label, endpoints] of [['storage', candidate.storage.nodes], ['head source', candidate.headSources]]) {
    const identities = new Set();
    const fingerprints = new Set();
    const groups = new Set();
    const origins = new Set();
    for (const endpoint of endpoints) {
      let url;
      try {
        if (typeof endpoint.url !== 'string') throw new Error('not a string');
        url = new URL(endpoint.url);
      } catch { throw new Error(`${label} URL is invalid`); }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !endpoint.identity || !endpoint.keyFingerprint || !endpoint.independenceGroup) {
        throw new Error(`${label} needs a credential-free HTTPS URL, identity, key fingerprint, and independence group`);
      }
      if (identities.has(endpoint.identity) || fingerprints.has(endpoint.keyFingerprint) || groups.has(endpoint.independenceGroup) || origins.has(url.origin)) {
        throw new Error(`${label} entries must use distinct origins, identities, key fingerprints, and independence groups`);
      }
      identities.add(endpoint.identity);
      fingerprints.add(endpoint.keyFingerprint);
      groups.add(endpoint.independenceGroup);
      origins.add(url.origin);
    }
  }
  if (!candidate.sourcePins || !/^[0-9a-f]{40}$/.test(candidate.sourcePins.evmCommit ?? '') || !/^[0-9a-f]{40}$/.test(candidate.sourcePins.prfCommit ?? '')) throw new Error('exact EVM and PRF source commits must be pinned');
  return candidate;
}

export async function verifyAndWriteBootstrap({ candidate, rpcUrl, outputPath, dryRun = false, fetchImpl = fetch, now = () => new Date().toISOString() }) {
  validateBootstrapCandidate(candidate);
  let primaryUrl;
  try {
    primaryUrl = new URL(rpcUrl);
  } catch {
    throw new Error('primary RPC URL must be a credential-free HTTPS URL');
  }
  if (primaryUrl.protocol !== 'https:' || primaryUrl.username || primaryUrl.password || primaryUrl.search || primaryUrl.hash) {
    throw new Error('primary RPC URL must be a credential-free HTTPS URL');
  }
  if (!dryRun && !outputPath) throw new Error('outputPath is required outside dry-run mode');
  let id = 0;
  const rpc = async (method, params, endpoint = rpcUrl) => {
    const requestId = ++id;
    const response = await fetchImpl(endpoint, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`RPC HTTP ${response.status} for ${method}`);
    const result = await response.json();
    if (result?.jsonrpc !== '2.0' || result.id !== requestId) throw new Error(`RPC ${method} failed: response version or ID does not match request`);
    if (result.error || !Object.hasOwn(result, 'result')) throw new Error(`RPC ${method} failed: ${result.error?.message ?? 'invalid response'}`);
    return result.result;
  };
  const chainId = BigInt(await rpc('eth_chainId', []));
  if (chainId !== BigInt(candidate.network.chainId)) throw new Error('RPC chain ID differs from candidate bootstrap');
  const genesis = await rpc('eth_getBlockByNumber', ['0x0', false]);
  if (!genesis || genesis.hash?.toLowerCase() !== candidate.network.genesisBlockHash.toLowerCase()) throw new Error('RPC genesis block hash differs from candidate bootstrap');
  const anchor = await rpc('eth_getBlockByNumber', [`0x${(candidate.network.startBlock - 1).toString(16)}`, false]);
  if (!anchor || anchor.hash?.toLowerCase() !== candidate.network.startBlockHash.toLowerCase()) throw new Error('RPC event-range anchor block hash differs from candidate bootstrap');
  const contractChecks = [];
  for (const contract of candidate.contracts) {
    const code = await rpc('eth_getCode', [contract.address, 'latest']);
    if (typeof code !== 'string' || !/^0x[0-9a-f]+$/i.test(code) || code === '0x') throw new Error(`runtime code missing for ${contract.role}`);
    const actualHash = keccak256Hex(code);
    if (actualHash.toLowerCase() !== contract.runtimeCodeHash.toLowerCase()) throw new Error(`runtime code mismatch for ${contract.role}`);
    contractChecks.push({ role: contract.role, address: contract.address, runtimeCodeHash: actualHash });
  }
  const headSourceChecks = [];
  for (const source of candidate.headSources) {
    const sourceChainId = BigInt(await rpc('eth_chainId', [], source.url));
    if (sourceChainId !== BigInt(candidate.network.chainId)) throw new Error(`head source ${source.identity} chain ID differs from candidate bootstrap`);
    const sourceGenesis = await rpc('eth_getBlockByNumber', ['0x0', false], source.url);
    if (!sourceGenesis || sourceGenesis.hash?.toLowerCase() !== candidate.network.genesisBlockHash.toLowerCase()) {
      throw new Error(`head source ${source.identity} genesis block hash differs from candidate bootstrap`);
    }
    const sourceAnchor = await rpc('eth_getBlockByNumber', [`0x${(candidate.network.startBlock - 1).toString(16)}`, false], source.url);
    if (!sourceAnchor || sourceAnchor.hash?.toLowerCase() !== candidate.network.startBlockHash.toLowerCase()) {
      throw new Error(`head source ${source.identity} event-range anchor differs from candidate bootstrap`);
    }
    const sourceContractChecks = [];
    for (const contract of candidate.contracts) {
      const code = await rpc('eth_getCode', [contract.address, 'latest'], source.url);
      if (typeof code !== 'string' || !/^0x[0-9a-f]+$/i.test(code) || code === '0x') {
        throw new Error(`head source ${source.identity} has no runtime code for ${contract.role}`);
      }
      const actualHash = keccak256Hex(code);
      if (actualHash.toLowerCase() !== contract.runtimeCodeHash.toLowerCase()) {
        throw new Error(`head source ${source.identity} runtime code mismatch for ${contract.role}`);
      }
      sourceContractChecks.push({ role: contract.role, address: contract.address, runtimeCodeHash: actualHash });
    }
    headSourceChecks.push({
      identity: source.identity,
      keyFingerprint: source.keyFingerprint,
      independenceGroup: source.independenceGroup,
      chainId: sourceChainId.toString(),
      genesisBlockHash: sourceGenesis.hash.toLowerCase(),
      startBlockHash: sourceAnchor.hash.toLowerCase(),
      contractChecks: sourceContractChecks,
    });
  }
  const bootstrap = {
    schema: 'prf/network-bootstrap.v1',
    network: candidate.network,
    chainId: candidate.network.chainId,
    genesisBlockHash: candidate.network.genesisBlockHash.toLowerCase(),
    startBlock: candidate.network.startBlock,
    startBlockHash: candidate.network.startBlockHash.toLowerCase(),
    chunkSize: candidate.network.chunkSize,
    finality: candidate.network.finality.tag
      ? { mode: 'tag', tag: candidate.network.finality.tag }
      : { mode: 'depth', depth: candidate.network.finality.depth },
    prfGenesisRoot: candidate.prfGenesisRoot,
    initialPolicyRoot: candidate.initialPolicyRoot,
    initialMembershipRoot: candidate.initialMembershipRoot,
    artifactManifestRoot: candidate.artifactManifestRoot,
    contracts: candidate.contracts,
    storage: candidate.storage,
    headSources: candidate.headSources,
    sourcePins: candidate.sourcePins,
    verification: {
      verifiedAt: now(), chainId: chainId.toString(),
      genesisBlockHash: genesis.hash.toLowerCase(), contractChecks,
      headSourceChecks,
      endpointIndependence: 'operator-asserted and must be confirmed out of band',
    },
  };
  if (!dryRun) {
    await writeExclusiveAtomic(outputPath, `${JSON.stringify(bootstrap, null, 2)}\n`);
  }
  return bootstrap;
}

async function main() {
  const [candidatePath, outputPath, ...flags] = process.argv.slice(2);
  const dryRun = flags.includes('--dry-run');
  if (!candidatePath || flags.some((flag) => flag !== '--dry-run') || (!dryRun && !outputPath) || !process.env.PRF_EVM_RPC_URL) throw new Error('usage: PRF_EVM_RPC_URL=... node scripts/verify-network-bootstrap.mjs <candidate.json> [new-bootstrap.json] [--dry-run]');
  const candidate = JSON.parse(await readFile(candidatePath, 'utf8'));
  const result = await verifyAndWriteBootstrap({ candidate, rpcUrl: process.env.PRF_EVM_RPC_URL, outputPath, dryRun });
  console.log(JSON.stringify({ schema: result.schema, chainId: result.network.chainId, contractCount: result.verification.contractChecks.length, dryRun, outputPath: dryRun ? null : outputPath }));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
