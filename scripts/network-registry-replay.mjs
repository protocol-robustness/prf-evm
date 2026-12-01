import { createHash } from 'node:crypto';
import { keccak256Hex } from './network-observer.mjs';

const DOMAIN = Buffer.from('prf.registry-definition.v1', 'utf8');
const PUBLISHED = 'DefinitionPublished(bytes32,bytes32,bytes32,address,bytes32,bytes32,bytes32,bytes32,uint64)';
const OWNER_COMMITTED = 'DefinitionOwnerCommitted(bytes32,bytes32,bytes32,address)';
const SELECTED = 'CanonicalRevisionSelected(bytes32,bytes32,bytes32,address,bytes32,uint64)';
const topic = (signature) => keccak256Hex(`0x${Buffer.from(signature, 'utf8').toString('hex')}`);
const ROOT = /^0x[0-9a-f]{64}$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function compareText(left, right) { return left < right ? -1 : left > right ? 1 : 0; }

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function word(data, index, label) {
  const offset = index * 32;
  if (offset + 32 > data.length) throw new Error(`${label} event data is truncated`);
  return data.subarray(offset, offset + 32);
}

function indexed(topics, index, label) {
  const value = topics[index];
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`${label} indexed field is malformed`);
  return value.toLowerCase();
}

function addressWord(value, label) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(`${label} address word is malformed`);
  const raw = `0x${value.slice(-40).toLowerCase()}`;
  if (!/^0x[0-9a-f]{40}$/.test(raw) || !/^0x0{24}[0-9a-f]{40}$/i.test(value)) throw new Error(`${label} address word has non-canonical padding`);
  if (raw === `0x${'0'.repeat(40)}`) throw new Error(`${label} must not be zero`);
  return raw;
}

function uint64Word(value, label) {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(`${label} uint64 word is malformed`);
  const number = BigInt(value);
  if (number > (1n << 64n) - 1n) throw new Error(`${label} exceeds uint64`);
  if (number === 0n) throw new Error(`${label} must be positive`);
  return number;
}

function zeroBytes32(value) { return value === `0x${'0'.repeat(64)}`; }

function revisionRoot(definition) {
  const version = Buffer.alloc(32);
  version.writeBigUInt64BE(definition.version, 24);
  return `0x${sha256(Buffer.concat([
    DOMAIN,
    Buffer.from(definition.scopeId.slice(2), 'hex'),
    Buffer.from(definition.definitionId.slice(2), 'hex'),
    Buffer.from(definition.kind.slice(2), 'hex'),
    Buffer.from(definition.contentRoot.slice(2), 'hex'),
    Buffer.from(definition.policyRoot.slice(2), 'hex'),
    Buffer.from(definition.predecessorRoot.slice(2), 'hex'),
    version,
    Buffer.from(definition.owner.slice(2), 'hex'),
  ]))}`;
}

function logKey(log) {
  try { return [BigInt(log.blockNumber), BigInt(log.transactionIndex), BigInt(log.logIndex)]; }
  catch { throw new Error('registry replay log has invalid event-order fields'); }
}

function isOutOfOrder(previous, current) {
  const a = logKey(previous); const b = logKey(current);
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]) || (a[0] === b[0] && a[1] === b[1] && a[2] > b[2]);
}

/** Reconstruct registry definitions and owner-governed canonical pointers from ordered logs. */
export function replayRegistry(bootstrap, logs) {
  if (!['prf/network-bootstrap.v1', 'prf/network-observer-bootstrap.v1'].includes(bootstrap?.schema)) throw new Error('trusted network bootstrap is required');
  const registryContracts = bootstrap.contracts?.filter(({ role }) => role === 'registry') ?? [];
  if (registryContracts.length !== 1 || !ADDRESS.test(registryContracts[0].address ?? '')) throw new Error('bootstrap must pin exactly one registry contract');
  const registryAddress = registryContracts[0].address.toLowerCase();
  const revisions = new Map();
  const canonical = new Map();
  const scopeOwners = new Map();
  const selections = [];
  const seen = new Set();

  for (const [index, log] of logs.entries()) {
    if (!log || typeof log !== 'object' || !Array.isArray(log.topics) || !/^0x(?:[0-9a-f]{2})*$/i.test(log.data ?? '')) throw new Error(`registry replay log[${index}] is malformed`);
    if (typeof log.address !== 'string' || !ADDRESS.test(log.address) || !/^0x[0-9a-f]{64}$/i.test(log.blockHash ?? '') || !/^0x[0-9a-f]{64}$/i.test(log.transactionHash ?? '')) throw new Error(`registry replay log[${index}] identity is malformed`);
    for (const field of ['blockNumber', 'transactionIndex', 'logIndex']) if (typeof log[field] !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(log[field])) throw new Error(`registry replay log[${index}] ${field} is malformed`);
    if (index > 0 && isOutOfOrder(logs[index - 1], log)) throw new Error('registry replay logs are not in canonical event order');
    const id = `${log.blockHash}:${log.transactionHash}:${log.logIndex}`;
    if (seen.has(id)) throw new Error(`duplicate registry replay log ${id}`);
    seen.add(id);
    const address = typeof log.address === 'string' ? log.address.toLowerCase() : '';
    if (log.contractRole === 'registry' && address !== registryAddress) throw new Error('registry log address differs from trusted bootstrap');
    if (address === registryAddress && log.contractRole !== 'registry') throw new Error('registry log role differs from trusted bootstrap');
    if (log.contractRole !== 'registry') continue;

    const data = Buffer.from(log.data.slice(2), 'hex');
    const eventTopic = log.topics[0]?.toLowerCase();
    if (eventTopic === topic(PUBLISHED)) {
      if (log.topics.length !== 4 || data.length !== 6 * 32) throw new Error(`DefinitionPublished log[${index}] has invalid encoding`);
      const scopeId = indexed(log.topics, 1, 'DefinitionPublished scopeId');
      const definitionId = indexed(log.topics, 2, 'DefinitionPublished definitionId');
      const root = indexed(log.topics, 3, 'DefinitionPublished revisionRoot');
      const version = uint64Word(`0x${word(data, 5, 'DefinitionPublished version').toString('hex')}`, 'DefinitionPublished version');
      const definition = {
        scopeId,
        definitionId,
        kind: `0x${word(data, 1, 'DefinitionPublished kind').toString('hex')}`,
        contentRoot: `0x${word(data, 2, 'DefinitionPublished contentRoot').toString('hex')}`,
        policyRoot: `0x${word(data, 3, 'DefinitionPublished policyRoot').toString('hex')}`,
        predecessorRoot: `0x${word(data, 4, 'DefinitionPublished predecessorRoot').toString('hex')}`,
        version,
        publisher: addressWord(`0x${word(data, 0, 'DefinitionPublished publisher').toString('hex')}`, 'DefinitionPublished publisher'),
        owner: null,
      };
      if ([definition.scopeId, definition.definitionId, definition.kind, definition.contentRoot, definition.policyRoot].some(zeroBytes32)) throw new Error(`DefinitionPublished log[${index}] has a zero required root`);
      if (revisions.has(root)) throw new Error(`duplicate DefinitionPublished event for ${root}`);
      revisions.set(root, { ...definition, revisionRoot: root });
    } else if (eventTopic === topic(OWNER_COMMITTED)) {
      if (log.topics.length !== 4 || data.length !== 32) throw new Error(`DefinitionOwnerCommitted log[${index}] has invalid encoding`);
      const root = indexed(log.topics, 3, 'DefinitionOwnerCommitted revisionRoot');
      const definition = revisions.get(root);
      if (!definition || definition.owner != null) throw new Error(`DefinitionOwnerCommitted has no unique preceding publication: ${root}`);
      if (indexed(log.topics, 1, 'DefinitionOwnerCommitted scopeId') !== definition.scopeId || indexed(log.topics, 2, 'DefinitionOwnerCommitted definitionId') !== definition.definitionId) throw new Error(`DefinitionOwnerCommitted scope differs from its publication: ${root}`);
      definition.owner = addressWord(`0x${word(data, 0, 'DefinitionOwnerCommitted owner').toString('hex')}`, 'DefinitionOwnerCommitted owner');
      if (revisionRoot(definition) !== root) throw new Error(`published revision root does not match reconstructed definition: ${root}`);
    } else if (eventTopic === topic(SELECTED)) {
      if (log.topics.length !== 4 || data.length !== 3 * 32) throw new Error(`CanonicalRevisionSelected log[${index}] has invalid encoding`);
      const scopeId = indexed(log.topics, 1, 'CanonicalRevisionSelected scopeId');
      const definitionId = indexed(log.topics, 2, 'CanonicalRevisionSelected definitionId');
      const root = indexed(log.topics, 3, 'CanonicalRevisionSelected revisionRoot');
      const definition = revisions.get(root);
      if (!definition || definition.owner == null || definition.scopeId !== scopeId || definition.definitionId !== definitionId) throw new Error(`canonical selection references an unknown or mismatched revision: ${root}`);
      const selector = addressWord(`0x${word(data, 0, 'CanonicalRevisionSelected owner').toString('hex')}`, 'CanonicalRevisionSelected owner');
      const previousRoot = `0x${word(data, 1, 'CanonicalRevisionSelected previousRoot').toString('hex')}`;
      const version = uint64Word(`0x${word(data, 2, 'CanonicalRevisionSelected version').toString('hex')}`, 'CanonicalRevisionSelected version');
      const pointerKey = `${scopeId}:${definitionId}`;
      const currentRoot = canonical.get(pointerKey) ?? `0x${'0'.repeat(64)}`;
      const currentScopeOwner = scopeOwners.get(scopeId) ?? null;
      if (root === currentRoot) throw new Error(`canonical revision is already selected: ${root}`);
      if (previousRoot !== currentRoot || definition.predecessorRoot !== currentRoot) throw new Error(`canonical selection has a stale predecessor: ${root}`);
      const expectedVersion = currentRoot === `0x${'0'.repeat(64)}` ? 1n : revisions.get(currentRoot).version + 1n;
      if (version !== definition.version || version !== expectedVersion) throw new Error(`canonical selection has a stale version: ${root}`);
      const expectedSelector = currentScopeOwner ?? definition.owner;
      if (selector !== expectedSelector) throw new Error(`canonical selection is unauthorized for scope ${scopeId}`);
      if (currentRoot === `0x${'0'.repeat(64)}` && definition.owner !== selector) throw new Error(`initial canonical owner differs from definition owner: ${root}`);
      if (currentRoot === `0x${'0'.repeat(64)}` && currentScopeOwner != null && definition.owner !== currentScopeOwner) throw new Error(`new definition owner differs from scope owner: ${root}`);
      canonical.set(pointerKey, root);
      scopeOwners.set(scopeId, definition.owner);
      selections.push({ scopeId, definitionId, revisionRoot: root, previousRoot, selector, version: version.toString() });
    } else {
      throw new Error(`unknown event from pinned registry contract at log[${index}]: ${eventTopic ?? '<no topic>'}`);
    }
  }

  for (const [root, definition] of revisions) {
    if (definition.owner == null) throw new Error(`published definition lacks its owner commitment: ${root}`);
  }
  const definitions = [...revisions.values()].sort((a, b) => compareText(a.revisionRoot, b.revisionRoot)).map((value) => ({ ...value, version: value.version.toString() }));
  const canonicalRevisions = [...canonical.entries()].map(([key, revisionRoot]) => {
    const [scopeId, definitionId] = key.split(':');
    return { scopeId, definitionId, revisionRoot };
  }).sort((a, b) => compareText(`${a.scopeId}:${a.definitionId}`, `${b.scopeId}:${b.definitionId}`));
  const state = { schema: 'prf/registry-replay.v1', definitions, canonicalRevisions, scopeOwners: Object.fromEntries([...scopeOwners.entries()].sort(([a], [b]) => compareText(a, b))), selections };
  return { ...state, replayRoot: `sha256:${sha256(Buffer.from(`prf.registry-replay.v1\n${canonicalJson(state)}`, 'utf8'))}` };
}
