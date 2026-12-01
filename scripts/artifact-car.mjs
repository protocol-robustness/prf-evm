import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyArtifactManifest } from './artifact-manifest.mjs';
import { cidSha256, verifyArtifactBytes } from './artifact-retrieval-receipt.mjs';

const createSha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readVarint(bytes, offset) {
  let value = 0n;
  let shift = 0n;
  for (let index = offset; index < bytes.length && shift <= 63n; index += 1) {
    const byte = bytes[index];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const length = index + 1 - offset;
      if (length > 1 && value < (1n << BigInt(7 * (length - 1)))) throw new Error('non-canonical CAR varint');
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CAR varint exceeds the supported safe integer range');
      return { value: Number(value), offset: index + 1 };
    }
    shift += 7n;
  }
  throw new Error('truncated or oversized CAR varint');
}

function readCborArgument(bytes, offset, additional) {
  if (additional < 24) return { value: additional, offset };
  const sizes = new Map([[24, 1], [25, 2], [26, 4], [27, 8]]);
  const size = sizes.get(additional);
  if (!size || offset + size > bytes.length) throw new Error('unsupported or truncated CAR header CBOR');
  let value = 0n;
  for (let index = 0; index < size; index += 1) value = (value << 8n) | BigInt(bytes[offset + index]);
  const minimum = size === 1 ? 24n : 1n << BigInt(8 * (size - 1));
  if (value < minimum || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('non-canonical or oversized CAR header CBOR integer');
  return { value: Number(value), offset: offset + size };
}

function readCbor(bytes, offset = 0) {
  if (offset >= bytes.length) throw new Error('truncated CAR header CBOR');
  const initial = bytes[offset++];
  const major = initial >> 5;
  const additional = initial & 31;
  if (major === 7) {
    if (additional === 20) return { value: false, offset };
    if (additional === 21) return { value: true, offset };
    if (additional === 22) return { value: null, offset };
    throw new Error('unsupported CAR header CBOR simple value');
  }
  const arg = readCborArgument(bytes, offset, additional);
  offset = arg.offset;
  if (major === 0) return { value: arg.value, offset };
  if (major === 2 || major === 3) {
    if (offset + arg.value > bytes.length) throw new Error('truncated CAR header CBOR string');
    const content = bytes.subarray(offset, offset + arg.value);
    return { value: major === 2 ? Buffer.from(content) : new TextDecoder('utf-8', { fatal: true }).decode(content), offset: offset + arg.value };
  }
  if (major === 4) {
    if (arg.value > 10_000) throw new Error('CAR header CBOR array is too large');
    const value = [];
    for (let index = 0; index < arg.value; index += 1) {
      const item = readCbor(bytes, offset);
      value.push(item.value);
      offset = item.offset;
    }
    return { value, offset };
  }
  if (major === 5) {
    if (arg.value > 100) throw new Error('CAR header CBOR map is too large');
    const value = {};
    for (let index = 0; index < arg.value; index += 1) {
      const key = readCbor(bytes, offset);
      offset = key.offset;
      if (typeof key.value !== 'string' || Object.hasOwn(value, key.value)) throw new Error('CAR header map keys must be unique strings');
      const item = readCbor(bytes, offset);
      offset = item.offset;
      value[key.value] = item.value;
    }
    return { value, offset };
  }
  if (major === 6) {
    const item = readCbor(bytes, offset);
    return { value: { tag: arg.value, value: item.value }, offset: item.offset };
  }
  throw new Error('unsupported CAR header CBOR type');
}

function base32(bytes) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = 'b';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += alphabet[(value >> bits) & 31];
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

function cidFromBytes(bytes) {
  const version = readVarint(bytes, 0);
  const codec = readVarint(bytes, version.offset);
  const hashCode = readVarint(bytes, codec.offset);
  const size = readVarint(bytes, hashCode.offset);
  const end = size.offset + size.value;
  if (end !== bytes.length) throw new Error('CID has trailing or truncated bytes');
  if (version.value !== 1 || ![0x55, 0x70].includes(codec.value) || hashCode.value !== 0x12 || size.value !== 32) {
    throw new Error('CAR block CID must be CIDv1 raw or dag-pb with a sha2-256 multihash');
  }
  return { cid: base32(bytes), codec: codec.value, digest: bytes.subarray(size.offset, end).toString('hex') };
}

function cidFromSection(section) {
  let cursor = readVarint(section, 0).offset; // CID version
  cursor = readVarint(section, cursor).offset; // codec
  cursor = readVarint(section, cursor).offset; // multihash code
  const size = readVarint(section, cursor);
  cursor = size.offset + size.value;
  if (cursor > section.length) throw new Error('truncated CID in CAR block section');
  const parsed = cidFromBytes(section.subarray(0, cursor));
  return { ...parsed, cidLength: cursor };
}

function readProtoVarint(bytes, offset, label) {
  let value = 0n;
  let shift = 0n;
  for (let index = offset; index < bytes.length && shift <= 63n; index += 1) {
    const byte = bytes[index];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const length = index + 1 - offset;
      if (length > 1 && value < (1n << BigInt(7 * (length - 1)))) throw new Error(`non-canonical DAG-PB ${label} varint`);
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`DAG-PB ${label} exceeds supported size`);
      return { value: Number(value), offset: index + 1 };
    }
    shift += 7n;
  }
  throw new Error(`truncated or oversized DAG-PB ${label} varint`);
}

function readProtoBytes(bytes, offset, label) {
  const length = readProtoVarint(bytes, offset, `${label} length`);
  const end = length.offset + length.value;
  if (end > bytes.length) throw new Error(`truncated DAG-PB ${label}`);
  return { value: bytes.subarray(length.offset, end), offset: end };
}

function parseDagPbLink(bytes) {
  let offset = 0;
  let hash = null;
  const seen = new Set();
  while (offset < bytes.length) {
    const tag = readProtoVarint(bytes, offset, 'link tag');
    offset = tag.offset;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (field >= 1 && field <= 3 && seen.has(field)) throw new Error('DAG-PB link has a duplicate singleton field');
    if (field >= 1 && field <= 3) seen.add(field);
    if (field === 1 && wire === 2) {
      if (hash != null) throw new Error('DAG-PB link has duplicate Hash fields');
      const value = readProtoBytes(bytes, offset, 'link Hash');
      hash = cidFromBytes(value.value).cid;
      offset = value.offset;
    } else if (field === 2 && wire === 2) {
      const value = readProtoBytes(bytes, offset, 'link Name');
      new TextDecoder('utf-8', { fatal: true }).decode(value.value);
      offset = value.offset;
    } else if (field === 3 && wire === 0) {
      const value = readProtoVarint(bytes, offset, 'link Tsize');
      offset = value.offset;
    } else {
      throw new Error('DAG-PB link contains an unsupported or malformed field');
    }
  }
  if (!hash) throw new Error('DAG-PB link lacks a Hash CID');
  return hash;
}

function parseDagPbLinks(bytes) {
  let offset = 0;
  let dataSeen = false;
  const links = [];
  while (offset < bytes.length) {
    const tag = readProtoVarint(bytes, offset, 'node tag');
    offset = tag.offset;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;
    if (field === 1 && wire === 2) {
      if (dataSeen) throw new Error('DAG-PB node has duplicate Data fields');
      const value = readProtoBytes(bytes, offset, 'node Data');
      if (value.value.length === 0) throw new Error('DAG-PB node Data must not be empty');
      dataSeen = true;
      offset = value.offset;
    } else if (field === 2 && wire === 2) {
      const value = readProtoBytes(bytes, offset, 'node Link');
      links.push(parseDagPbLink(value.value));
      offset = value.offset;
    } else {
      throw new Error('DAG-PB node contains an unsupported or malformed field');
    }
  }
  if (!dataSeen) throw new Error('DAG-PB node lacks Data');
  return links;
}

/** Verify the complete raw and DAG-PB closure rooted at manifest-pinned CIDs. */
export function verifyArtifactCar({ carBytes, artifacts }) {
  const bytes = Buffer.from(carBytes);
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new Error('artifacts must be a non-empty array');
  const expectedByCid = new Map();
  for (const artifact of artifacts) {
    if (expectedByCid.has(artifact.cid)) throw new Error('manifest artifact CIDs must be unique');
    expectedByCid.set(artifact.cid, artifact);
  }

  const headerLength = readVarint(bytes, 0);
  const headerEnd = headerLength.offset + headerLength.value;
  if (headerEnd > bytes.length) throw new Error('truncated CAR header');
  const header = readCbor(bytes.subarray(headerLength.offset, headerEnd));
  if (header.offset !== headerEnd - headerLength.offset || !header.value || Array.isArray(header.value)) throw new Error('invalid CARv1 header');
  if (Object.keys(header.value).sort().join('|') !== 'roots|version' || header.value.version !== 1 || !Array.isArray(header.value.roots)) {
    throw new Error('CAR header must contain only roots and version 1');
  }
  const roots = header.value.roots.map((entry) => {
    if (!entry || entry.tag !== 42 || !Buffer.isBuffer(entry.value) || entry.value[0] !== 0) throw new Error('CAR roots must be CID tag-42 byte strings');
    const cid = base32(entry.value.subarray(1));
    cidSha256(cid);
    return cid;
  });
  if (new Set(roots).size !== roots.length || roots.length !== expectedByCid.size || roots.some((cid) => !expectedByCid.has(cid))) {
    throw new Error('CAR root set differs from the artifact manifest');
  }

  const blocks = new Map();
  let offset = headerEnd;
  while (offset < bytes.length) {
    const sectionLength = readVarint(bytes, offset);
    const end = sectionLength.offset + sectionLength.value;
    if (end > bytes.length || sectionLength.value === 0) throw new Error('truncated or empty CAR block section');
    const section = bytes.subarray(sectionLength.offset, end);
    const { cid, codec, digest, cidLength: prefixLength } = cidFromSection(section);
    if (blocks.has(cid)) throw new Error(`CAR contains a duplicate block: ${cid}`);
    const block = section.subarray(prefixLength);
    if (cidSha256(cid) !== createSha256(block)) throw new Error(`CAR block ${cid} does not match its CID digest`);
    const artifact = expectedByCid.get(cid);
    if (artifact) {
      const check = verifyArtifactBytes({
        expectedArtifactRoot: artifact.artifactRoot,
        expectedCid: artifact.cid,
        expectedByteLength: artifact.byteLength,
        expectedByteDigest: artifact.byteDigest,
        bytes: block,
      });
      if (!check.verified) throw new Error(`CAR root block ${cid} failed verification: ${check.failures.join('; ')}`);
    }
    blocks.set(cid, { codec, bytes: block });
    offset = end;
  }
  const reachable = new Set();
  const visiting = new Set();
  const visit = (cid) => {
    if (reachable.has(cid)) return;
    if (visiting.has(cid)) throw new Error(`CAR DAG contains a cycle at ${cid}`);
    const block = blocks.get(cid);
    if (!block) throw new Error(`CAR is missing linked block ${cid}`);
    visiting.add(cid);
    if (block.codec === 0x70) for (const link of parseDagPbLinks(block.bytes)) visit(link);
    reachable.add(cid);
    visiting.delete(cid);
  };
  for (const cid of roots) visit(cid);
  if (reachable.size !== blocks.size) throw new Error('CAR contains one or more blocks outside the root DAG closure');
  return { verified: true, rootCids: roots, blockCount: blocks.size, dagScope: 'complete reachable raw and dag-pb CIDv1 closure' };
}

async function main() {
  const [manifestPath, bootstrapPath, carPath] = process.argv.slice(2);
  if (!manifestPath || !bootstrapPath || !carPath) throw new Error('usage: node scripts/artifact-car.mjs <manifest.json> <trusted-bootstrap.json> <archive.car>');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const bootstrap = JSON.parse(await readFile(bootstrapPath, 'utf8'));
  verifyArtifactManifest(manifest, bootstrap);
  const result = verifyArtifactCar({ carBytes: await readFile(carPath), artifacts: manifest.artifacts });
  process.stdout.write(`${JSON.stringify({ manifestRoot: manifest.manifestRoot, ...result }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
