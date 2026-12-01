import { createHash } from 'node:crypto';
import { keccak256Hex } from './network-observer.mjs';

const SUBMITTED_SIGNATURE = 'OperationSubmitted(bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,bytes32,uint64,uint64)';
const DISPOSITION_SIGNATURE = 'OperationDispositionRecorded(bytes32,uint8,bytes32,bytes32)';
const DISPOSITIONS = new Map([[1n, 'accepted'], [2n, 'rejected'], [3n, 'expired'], [4n, 'cancelled']]);

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const eventTopic = (signature) => keccak256Hex(`0x${Buffer.from(signature, 'utf8').toString('hex')}`);

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

function hexBytes(value, length, name) {
  if (typeof value !== 'string' || !new RegExp(`^0x[0-9a-f]{${length * 2}}$`, 'i').test(value)) throw new Error(`${name} must be ${length} bytes`);
  return Buffer.from(value.slice(2), 'hex');
}

function uintWord(value, name, bits = 256) {
  let parsed;
  try { parsed = BigInt(value); } catch { throw new Error(`${name} is not an integer`); }
  if (parsed < 0n || parsed >= (1n << BigInt(bits))) throw new Error(`${name} exceeds uint${bits}`);
  const output = Buffer.alloc(32);
  output.writeBigUInt64BE(parsed & ((1n << 64n) - 1n), 24);
  let rest = parsed >> 64n;
  for (let offset = 16; offset >= 0 && rest > 0n; offset -= 8) {
    output.writeBigUInt64BE(rest & ((1n << 64n) - 1n), offset);
    rest >>= 64n;
  }
  return output;
}

function wordAt(data, index, name) {
  const offset = index * 32;
  if (offset + 32 > data.length) throw new Error(`${name} data is truncated`);
  return data.subarray(offset, offset + 32);
}

function normalizeLog(log, index) {
  if (!log || typeof log !== 'object' || !Array.isArray(log.topics) || typeof log.data !== 'string' || !/^0x(?:[0-9a-f]{2})*$/i.test(log.data)) throw new Error(`log[${index}] is malformed`);
  if (typeof log.address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(log.address)) throw new Error(`log[${index}] address is malformed`);
  if (typeof log.contractRole !== 'string' || !log.contractRole) throw new Error(`log[${index}] has no pinned contract role`);
  if (!Array.isArray(log.topics) || log.topics.some((topic) => typeof topic !== 'string' || !/^0x[0-9a-f]{64}$/i.test(topic))) throw new Error(`log[${index}] topics are malformed`);
  hexBytes(log.blockHash, 32, `log[${index}].blockHash`);
  hexBytes(log.transactionHash, 32, `log[${index}].transactionHash`);
  for (const field of ['blockNumber', 'transactionIndex', 'logIndex']) {
    if (typeof log[field] !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(log[field])) throw new Error(`log[${index}] ${field} is malformed`);
  }
  return { ...log, topics: log.topics.map((topic) => topic.toLowerCase()), data: log.data.toLowerCase() };
}

function operationId({ genesisRoot, chainId, operationsAddress, scopeId, useCaseRevisionRoot, policyRoot, inputRoot, evidenceRoot, submitter, nonce, validUntil }) {
  return `0x${sha256(Buffer.concat([
    Buffer.from('prf.operation.v1', 'utf8'),
    hexBytes(genesisRoot, 32, 'genesisRoot'),
    uintWord(chainId, 'chainId'),
    hexBytes(operationsAddress, 20, 'operationsAddress'),
    hexBytes(scopeId, 32, 'scopeId'),
    hexBytes(useCaseRevisionRoot, 32, 'useCaseRevisionRoot'),
    hexBytes(policyRoot, 32, 'policyRoot'),
    hexBytes(inputRoot, 32, 'inputRoot'),
    hexBytes(evidenceRoot, 32, 'evidenceRoot'),
    hexBytes(submitter, 32, 'submitter'),
    uintWord(nonce, 'nonce', 64),
    uintWord(validUntil, 'validUntil', 64),
  ]))}`;
}

/** Reconstruct operation lifecycle from exact ordered logs in a trusted observer state. */
export function replayOperationLifecycle(bootstrap, logs) {
  if (bootstrap?.schema !== 'prf/network-bootstrap.v1' && bootstrap?.schema !== 'prf/network-observer-bootstrap.v1') throw new Error('trusted network bootstrap is required');
  if (!/^sha256:[0-9a-f]{64}$/.test(bootstrap.prfGenesisRoot ?? '')) throw new Error('bootstrap must pin a PRF genesis root');
  if (!/^(0|[1-9][0-9]*)$/.test(String(bootstrap.chainId))) throw new Error('bootstrap chainId must be a decimal string');
  const operations = bootstrap.contracts?.filter(({ role }) => role === 'operations') ?? [];
  if (operations.length !== 1) throw new Error('bootstrap must pin exactly one operations contract');
  const operationsAddress = operations[0].address.toLowerCase();
  hexBytes(operationsAddress, 20, 'operations contract address');

  const rows = new Map();
  const normalizedLogs = logs.map(normalizeLog);
  const seenLogIds = new Set();
  for (const [index, log] of normalizedLogs.entries()) {
    if (index > 0) {
      const previous = normalizedLogs[index - 1];
      const previousKey = [previous.blockNumber, previous.transactionIndex, previous.logIndex].map((value) => BigInt(value));
      const currentKey = [log.blockNumber, log.transactionIndex, log.logIndex].map((value) => BigInt(value));
      const outOfOrder = previousKey[0] > currentKey[0]
        || (previousKey[0] === currentKey[0] && previousKey[1] > currentKey[1])
        || (previousKey[0] === currentKey[0] && previousKey[1] === currentKey[1] && previousKey[2] > currentKey[2]);
      if (outOfOrder) throw new Error('operation replay logs are not in canonical event order');
    }
    const logId = `${log.blockHash}:${log.transactionHash}:${log.logIndex}`;
    if (seenLogIds.has(logId)) throw new Error(`duplicate EVM log in operation replay: ${logId}`);
    seenLogIds.add(logId);
    const logAddress = typeof log.address === 'string' ? log.address.toLowerCase() : '';
    if (log.contractRole === 'operations' && logAddress !== operationsAddress) throw new Error('operations log address differs from the trusted bootstrap');
    if (logAddress === operationsAddress && log.contractRole !== 'operations') throw new Error('operations log role differs from the trusted bootstrap');
    if (log.contractRole !== 'operations') continue;
    const topic0 = log.topics[0];
    if (topic0 === eventTopic(SUBMITTED_SIGNATURE)) {
      if (log.topics.length !== 4 || log.data.length !== 2 + 6 * 64) throw new Error(`OperationSubmitted log[${index}] has invalid encoding`);
      const operationId = log.topics[1];
      const submission = {
        operationId,
        scopeId: log.topics[2],
        useCaseRevisionRoot: log.topics[3],
        policyRoot: `0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 0, 'policyRoot').toString('hex')}`,
        inputRoot: `0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 1, 'inputRoot').toString('hex')}`,
        evidenceRoot: `0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 2, 'evidenceRoot').toString('hex')}`,
        submitter: `0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 3, 'submitter').toString('hex')}`,
        nonce: BigInt(`0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 4, 'nonce').toString('hex')}`).toString(),
        validUntil: BigInt(`0x${wordAt(Buffer.from(log.data.slice(2), 'hex'), 5, 'validUntil').toString('hex')}`).toString(),
        status: 'pending',
        dispositionRoot: null,
      };
      const recomputed = operationIdFromSubmission(bootstrap, operationsAddress, submission);
      if (operationId !== recomputed) throw new Error(`OperationSubmitted operationId does not match its committed fields: ${operationId}`);
      if (rows.has(operationId)) throw new Error(`duplicate OperationSubmitted effect: ${operationId}`);
      rows.set(operationId, submission);
    } else if (topic0 === eventTopic(DISPOSITION_SIGNATURE)) {
      if (log.topics.length !== 2 || log.data.length !== 2 + 3 * 64) throw new Error(`OperationDispositionRecorded log[${index}] has invalid encoding`);
      const operationId = log.topics[1];
      const submission = rows.get(operationId);
      if (!submission) throw new Error(`operation disposition precedes or lacks its submission: ${operationId}`);
      if (submission.status !== 'pending') throw new Error(`duplicate operation disposition effect: ${operationId}`);
      const data = Buffer.from(log.data.slice(2), 'hex');
      const dispositionValue = BigInt(`0x${wordAt(data, 0, 'disposition').toString('hex')}`);
      const status = DISPOSITIONS.get(dispositionValue);
      if (!status) throw new Error(`operation disposition has an invalid enum value: ${dispositionValue}`);
      const dispositionRoot = `0x${wordAt(data, 1, 'dispositionRoot').toString('hex')}`;
      const policyRoot = `0x${wordAt(data, 2, 'policyRoot').toString('hex')}`;
      if (policyRoot !== submission.policyRoot) throw new Error(`operation disposition policy differs from submission: ${operationId}`);
      const deterministicRoot = status === 'expired'
        ? sha256(Buffer.concat([Buffer.from('prf.operation-expiry.v1'), hexBytes(operationId, 32, 'operationId'), hexBytes(policyRoot, 32, 'policyRoot'), uintWord(submission.validUntil, 'validUntil')]))
        : status === 'cancelled'
          ? sha256(Buffer.concat([Buffer.from('prf.operation-cancel.v1'), hexBytes(operationId, 32, 'operationId'), hexBytes(policyRoot, 32, 'policyRoot'), hexBytes(submission.evidenceRoot, 32, 'evidenceRoot')]))
          : null;
      if (deterministicRoot != null && dispositionRoot !== `0x${deterministicRoot}`) throw new Error(`operation ${status} root does not match its deterministic evidence: ${operationId}`);
      submission.status = status;
      submission.dispositionRoot = dispositionRoot;
    } else {
      throw new Error(`unknown event from pinned operations contract at log[${index}]: ${topic0 ?? '<no topic>'}`);
    }
  }

  const result = [...rows.values()];
  const commitment = `sha256:${sha256(Buffer.from(`prf.operation-lifecycle.v1\n${canonicalJson(result)}`, 'utf8'))}`;
  return { schema: 'prf/operation-lifecycle-replay.v1', operationCount: result.length, operations: result, lifecycleRoot: commitment };
}

function operationIdFromSubmission(bootstrap, operationsAddress, submission) {
  return operationId({
    genesisRoot: `0x${bootstrap.prfGenesisRoot.slice(7)}`,
    chainId: bootstrap.chainId,
    operationsAddress,
    ...submission,
  }).toLowerCase();
}
