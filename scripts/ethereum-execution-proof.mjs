import { keccak256Hex } from './ethereum-keccak.mjs';

const EMPTY_TRIE_ROOT = '0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421';
const HEX_BYTES = /^0x(?:[0-9a-f]{2})*$/i;

function lengthBytes(value) {
  const bytes = [];
  for (let remaining = value; remaining > 0; remaining = Math.floor(remaining / 256)) bytes.unshift(remaining & 0xff);
  return Buffer.from(bytes);
}

function encodeLength(length, shortBase, longBase) {
  if (length <= 55) return Buffer.from([shortBase + length]);
  const size = lengthBytes(length);
  return Buffer.concat([Buffer.from([longBase + size.length]), size]);
}

export function encodeRlp(value) {
  if (value && typeof value === 'object' && !Buffer.isBuffer(value) && value.raw instanceof Buffer) return value.raw;
  if (Array.isArray(value)) {
    const payload = Buffer.concat(value.map(encodeRlp));
    return Buffer.concat([encodeLength(payload.length, 0xc0, 0xf7), payload]);
  }
  const bytes = Buffer.from(value);
  if (bytes.length === 1 && bytes[0] < 0x80) return bytes;
  return Buffer.concat([encodeLength(bytes.length, 0x80, 0xb7), bytes]);
}

function rpcBytes(value, name, exactLength) {
  if (typeof value !== 'string' || !HEX_BYTES.test(value)) throw new Error(`${name} must be even-length hex bytes`);
  const bytes = Buffer.from(value.slice(2), 'hex');
  if (exactLength != null && bytes.length !== exactLength) throw new Error(`${name} must be ${exactLength} bytes`);
  return bytes;
}

function rpcQuantity(value, name) {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][0-9a-f]*)$/i.test(value)) throw new Error(`${name} must be a canonical RPC quantity`);
  return BigInt(value);
}

function integerBytes(value) {
  let integer = BigInt(value);
  if (integer < 0n) throw new Error('RLP integer cannot be negative');
  if (integer === 0n) return Buffer.alloc(0);
  const bytes = [];
  while (integer > 0n) {
    bytes.unshift(Number(integer & 0xffn));
    integer >>= 8n;
  }
  return Buffer.from(bytes);
}

function nibbles(bytes) {
  return [...bytes].flatMap((byte) => [byte >> 4, byte & 0x0f]);
}

function compactPath(path, leaf) {
  const odd = path.length % 2 === 1;
  const flags = leaf ? 2 : 0;
  const pairs = odd ? [flags + 1, ...path] : [flags, 0, ...path];
  const output = [];
  for (let i = 0; i < pairs.length; i += 2) output.push((pairs[i] << 4) | pairs[i + 1]);
  return Buffer.from(output);
}

function commonPrefix(entries) {
  let length = 0;
  while (entries.every(({ key }) => key.length > length && key[length] === entries[0].key[length])) length += 1;
  return length;
}

function encodeTrieNode(entries) {
  if (entries.length === 1) {
    const [{ key, value }] = entries;
    return encodeRlp([compactPath(key, true), value]);
  }
  const prefixLength = commonPrefix(entries);
  if (prefixLength > 0) {
    const prefix = entries[0].key.slice(0, prefixLength);
    const children = entries.map(({ key, value }) => ({ key: key.slice(prefixLength), value }));
    return encodeRlp([compactPath(prefix, false), trieChildReference(children)]);
  }
  const branch = new Array(17).fill(null).map(() => Buffer.alloc(0));
  const groups = Array.from({ length: 16 }, () => []);
  for (const entry of entries) {
    if (entry.key.length === 0) {
      if (branch[16].length !== 0) throw new Error('duplicate Merkle-Patricia trie key');
      branch[16] = entry.value;
    } else groups[entry.key[0]].push({ key: entry.key.slice(1), value: entry.value });
  }
  for (let nibble = 0; nibble < 16; nibble += 1) {
    if (groups[nibble].length > 0) branch[nibble] = trieChildReference(groups[nibble]);
  }
  return encodeRlp(branch);
}

function trieChildReference(entries) {
  const encoded = encodeTrieNode(entries);
  if (encoded.length < 32) return { raw: encoded };
  return Buffer.from(keccak256Hex(`0x${encoded.toString('hex')}`).slice(2), 'hex');
}

function computeTrieRoot(entries) {
  if (entries.length === 0) return EMPTY_TRIE_ROOT;
  const encoded = encodeTrieNode(entries);
  return keccak256Hex(`0x${encoded.toString('hex')}`);
}

function receiptBytes(receipt) {
  if (!receipt || typeof receipt !== 'object' || !Array.isArray(receipt.logs)) throw new Error('transaction receipt is missing its logs');
  const statusOrRoot = receipt.root != null
    ? rpcBytes(receipt.root, 'receipt root', 32)
    : integerBytes(rpcQuantity(receipt.status, 'receipt status'));
  const cumulativeGasUsed = integerBytes(rpcQuantity(receipt.cumulativeGasUsed, 'receipt cumulativeGasUsed'));
  const logsBloom = rpcBytes(receipt.logsBloom, 'receipt logsBloom', 256);
  const logs = receipt.logs.map((log) => [
    rpcBytes(log.address, 'receipt log address', 20),
    log.topics.map((topic) => rpcBytes(topic, 'receipt log topic', 32)),
    rpcBytes(log.data, 'receipt log data'),
  ]);
  const payload = encodeRlp([statusOrRoot, cumulativeGasUsed, logsBloom, logs]);
  const type = receipt.type == null ? 0n : rpcQuantity(receipt.type, 'receipt type');
  if (type === 0n) return payload;
  if (type > 0x7fn) throw new Error('unsupported typed transaction receipt envelope');
  return Buffer.concat([Buffer.from([Number(type)]), payload]);
}

export function computeReceiptsTrieRoot(receipts) {
  if (!Array.isArray(receipts)) throw new Error('block receipts must be an array');
  const entries = receipts.map((receipt, index) => ({
    key: nibbles(encodeRlp(integerBytes(index))),
    value: receiptBytes(receipt),
  }));
  return computeTrieRoot(entries);
}

function requiredHex(value, name, bytes) {
  return rpcBytes(value, name, bytes);
}

function addQuantity(fields, value, name) {
  fields.push(integerBytes(rpcQuantity(value, name)));
}

export function computeEthereumHeaderHash(header) {
  if (!header || typeof header !== 'object') throw new Error('full Ethereum block header is required');
  const beneficiary = header.miner ?? header.beneficiary;
  const randomness = header.mixHash ?? header.prevRandao;
  const fields = [
    requiredHex(header.parentHash, 'header parentHash', 32),
    requiredHex(header.sha3Uncles ?? header.ommersHash, 'header ommersHash', 32),
    requiredHex(beneficiary, 'header beneficiary', 20),
    requiredHex(header.stateRoot, 'header stateRoot', 32),
    requiredHex(header.transactionsRoot, 'header transactionsRoot', 32),
    requiredHex(header.receiptsRoot, 'header receiptsRoot', 32),
    requiredHex(header.logsBloom, 'header logsBloom', 256),
  ];
  for (const [field, name] of [['difficulty', 'difficulty'], ['number', 'number'], ['gasLimit', 'gasLimit'], ['gasUsed', 'gasUsed'], ['timestamp', 'timestamp']]) {
    addQuantity(fields, header[field], `header ${name}`);
  }
  fields.push(requiredHex(header.extraData, 'header extraData'));
  fields.push(requiredHex(randomness, 'header mixHash/prevRandao', 32));
  fields.push(requiredHex(header.nonce, 'header nonce', 8));
  if (header.baseFeePerGas != null) addQuantity(fields, header.baseFeePerGas, 'header baseFeePerGas');
  if (header.withdrawalsRoot != null) fields.push(requiredHex(header.withdrawalsRoot, 'header withdrawalsRoot', 32));
  if ((header.blobGasUsed == null) !== (header.excessBlobGas == null)) throw new Error('header blobGasUsed and excessBlobGas must appear together');
  if (header.blobGasUsed != null) {
    addQuantity(fields, header.blobGasUsed, 'header blobGasUsed');
    addQuantity(fields, header.excessBlobGas, 'header excessBlobGas');
  }
  if (header.parentBeaconBlockRoot != null) fields.push(requiredHex(header.parentBeaconBlockRoot, 'header parentBeaconBlockRoot', 32));
  if (header.requestsHash != null) fields.push(requiredHex(header.requestsHash, 'header requestsHash', 32));
  return keccak256Hex(`0x${encodeRlp(fields).toString('hex')}`);
}

export function verifyEthereumBlockHeader(header) {
  if (typeof header?.hash !== 'string') throw new Error('header hash is missing');
  const computedHash = computeEthereumHeaderHash(header);
  if (computedHash.toLowerCase() !== header.hash.toLowerCase()) throw new Error('block header hash does not match its encoded header fields');
  return { valid: true, blockHash: computedHash, receiptsRoot: header.receiptsRoot.toLowerCase() };
}
