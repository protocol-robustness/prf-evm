import { createHash } from 'node:crypto';
import { bootstrapFingerprint, normalizeLogs, validateBootstrap } from './network-observer.mjs';

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const hash = (value) => 'sha256:' + createHash('sha256').update(value).digest('hex');

/** Compare independently persisted observer state files against one pinned bootstrap. */
export function compareObserverReplicas({ bootstrap, replicas }) {
  validateBootstrap(bootstrap);
  if (!Array.isArray(replicas) || replicas.length < 2) throw new Error('at least two observer replicas are required');
  const fingerprint = bootstrapFingerprint(bootstrap);
  const identities = new Set();
  const keyFingerprints = new Set();
  const groups = new Set();
  const contracts = new Map(bootstrap.contracts.map(({ address, role }) => [address.toLowerCase(), role]));
  const normalized = replicas.map((replica, index) => {
    if (!replica || typeof replica !== 'object' || !replica.state || typeof replica.state !== 'object') throw new Error('replica[' + index + '] state is required');
    if (typeof replica.identity !== 'string' || !replica.identity || typeof replica.independenceGroup !== 'string' || !replica.independenceGroup) throw new Error('replica[' + index + '] needs a source identity and independence group');
    if (identities.has(replica.identity) || groups.has(replica.independenceGroup)) throw new Error('observer replicas must have distinct source identities and independence groups');
    const keyFingerprint = replica.keyFingerprint ?? null;
    if (keyFingerprint !== null) {
      if (typeof keyFingerprint !== 'string' || !keyFingerprint.trim()) throw new Error('replica[' + index + '] key fingerprint must be a nonempty string');
      if (keyFingerprints.has(keyFingerprint)) throw new Error('observer replicas must have distinct source key fingerprints');
      keyFingerprints.add(keyFingerprint);
    }
    identities.add(replica.identity);
    groups.add(replica.independenceGroup);

    const state = replica.state;
    if (state.schema !== 'prf/network-observer-state.v1'
        || state.bootstrapFingerprint !== fingerprint
        || state.chainId !== String(bootstrap.chainId)
        || state.genesisBlockHash !== bootstrap.genesisBlockHash.toLowerCase()) {
      throw new Error('replica[' + index + '] is not bound to the trusted bootstrap chain and configuration');
    }
    if (!state.cursor || !Number.isSafeInteger(state.cursor.number) || state.cursor.number < bootstrap.startBlock - 1
        || !/^0x[0-9a-f]{64}$/.test(state.cursor.hash)
        || !Array.isArray(state.logs)) throw new Error('replica[' + index + '] state is malformed');
    const logs = normalizeLogs(state.logs, contracts, BigInt(bootstrap.startBlock), BigInt(state.cursor.number));
    if (canonicalJson(logs) !== canonicalJson(state.logs)) throw new Error('replica[' + index + '] logs are not canonical, unique, and ordered');
    return {
      identity: replica.identity,
      keyFingerprint,
      independenceGroup: replica.independenceGroup,
      cursor: { number: state.cursor.number, hash: state.cursor.hash },
      logs,
    };
  });

  const shared = normalized[0];
  const sharedContent = canonicalJson({ cursor: shared.cursor, logs: shared.logs });
  for (const replica of normalized.slice(1)) {
    if (canonicalJson({ cursor: replica.cursor, logs: replica.logs }) !== sharedContent) {
      throw new Error('observer replicas disagree on finalized cursor or ordered event history');
    }
  }
  const sourceBindings = normalized.map(({ identity, keyFingerprint, independenceGroup }) => ({
    identity, keyFingerprint, independenceGroup,
  })).sort((a, b) => a.identity.localeCompare(b.identity));
  const stateRoot = hash('prf/network-observer-replica-state.v1\n' + canonicalJson({
    bootstrapFingerprint: fingerprint,
    chainId: String(bootstrap.chainId),
    genesisBlockHash: bootstrap.genesisBlockHash.toLowerCase(),
    cursor: shared.cursor,
    logs: shared.logs,
    sourceBindings,
  }));
  return {
    schema: 'prf/network-observer-replica-comparison.v1',
    bootstrapFingerprint: fingerprint,
    chainId: String(bootstrap.chainId),
    genesisBlockHash: bootstrap.genesisBlockHash.toLowerCase(),
    cursor: shared.cursor,
    eventCount: shared.logs.length,
    stateRoot,
    replicas: normalized.map(({ identity, keyFingerprint, independenceGroup }) => ({ identity, keyFingerprint, independenceGroup })),
    limitations: [
      'Source identities and independence groups are caller declarations and need out-of-band authentication.',
      'Matching RPC snapshots do not prove complete event delivery or validate event semantics.',
      'This root is an unsigned comparison result, not an independent witness receipt.',
    ],
  };
}
