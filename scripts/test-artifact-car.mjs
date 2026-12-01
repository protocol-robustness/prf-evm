import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { verifyArtifactManifest } from './artifact-manifest.mjs';
import { verifyArtifactCar } from './artifact-car.mjs';

const digest = (bytes) => createHash('sha256').update(bytes).digest();
const varint = (number) => {
  const bytes = [];
  while (number >= 128) {
    bytes.push((number & 0x7f) | 0x80);
    number >>>= 7;
  }
  bytes.push(number);
  return bytes;
};
const base32 = (bytes) => {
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
};
const decodeBase32 = (text) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of text.slice(1)) {
    value = (value << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  return Buffer.from(out);
};
const cborHead = (major, n) => {
  if (n < 24) return Buffer.from([(major << 5) | n]);
  if (n < 256) return Buffer.from([(major << 5) | 24, n]);
  throw new Error('test CBOR length is too large');
};
const cborText = (text) => {
  const bytes = Buffer.from(text);
  return Buffer.concat([cborHead(3, bytes.length), bytes]);
};
const cborBytes = (bytes) => Buffer.concat([cborHead(2, bytes.length), bytes]);
const cborCid = (cid) => Buffer.concat([Buffer.from([0xd8, 0x2a]), cborBytes(Buffer.concat([Buffer.from([0]), decodeBase32(cid)]))]);

function artifact(bytes, codec = 0x55) {
  const byteDigest = digest(bytes);
  return {
    artifactRoot: `sha256:${byteDigest.toString('hex')}`,
    cid: base32(Buffer.from([...varint(1), ...varint(codec), ...varint(0x12), ...varint(32), ...byteDigest])),
    byteLength: bytes.length,
    byteDigest: byteDigest.toString('hex'),
  };
}

function car(artifacts, { blocks = artifacts.map(({ cid }, index) => [cid, Buffer.from(`block-${index}`)]), roots = artifacts.map(({ cid }) => cid) } = {}) {
  const header = Buffer.concat([
    cborHead(5, 2),
    cborText('roots'), cborHead(4, roots.length), ...roots.map(cborCid),
    cborText('version'), Buffer.from([1]),
  ]);
  const sections = blocks.map(([cid, bytes]) => {
    const section = Buffer.concat([decodeBase32(cid), bytes]);
    return Buffer.concat([Buffer.from(varint(section.length)), section]);
  });
  return Buffer.concat([Buffer.from(varint(header.length)), header, ...sections]);
}

test('verifies every manifest raw root block in a CARv1 archive', () => {
  const artifacts = [artifact(Buffer.from('block-0')), artifact(Buffer.from('block-1'))];
  assert.deepEqual(verifyArtifactCar({ carBytes: car(artifacts), artifacts }), {
    verified: true,
    rootCids: artifacts.map(({ cid }) => cid),
    blockCount: 2,
    dagScope: 'complete reachable raw and dag-pb CIDv1 closure',
  });
});

test('rejects a missing root, missing block, tampered block, duplicate block, or unreferenced block', () => {
  const artifacts = [artifact(Buffer.from('block-0')), artifact(Buffer.from('block-1'))];
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { roots: [artifacts[0].cid] }), artifacts }), /root set differs/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('block-0')]] }), artifacts }), /missing linked block/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('tampered')], [artifacts[1].cid, Buffer.from('block-1')]] }), artifacts }), /does not match its CID digest/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('block-0')], [artifacts[0].cid, Buffer.from('block-0')]] }), artifacts }), /duplicate block/);
  const extra = artifact(Buffer.from('extra'));
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [...artifacts.map((item, index) => [item.cid, Buffer.from(`block-${index}`)]), [extra.cid, Buffer.from('extra')]] }), artifacts }), /outside the root DAG closure/);
});

test('rejects malformed and non-canonical CAR framing', () => {
  const artifacts = [artifact(Buffer.from('block-0'))];
  assert.throws(() => verifyArtifactCar({ carBytes: Buffer.from([0x80, 0x00]), artifacts }), /non-canonical CAR varint/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts).subarray(0, 2), artifacts }), /truncated CAR/);
});

test('verifies a complete reachable DAG-PB and raw block closure', () => {
  const leafBytes = Buffer.from('unixfs leaf');
  const leaf = artifact(leafBytes);
  const protoBytes = (field, bytes) => Buffer.concat([Buffer.from(varint(field * 8 + 2)), Buffer.from(varint(bytes.length)), bytes]);
  const unixfsData = Buffer.from([0x08, 0x02, 0x12, 0x01, 0x78]);
  const link = Buffer.concat([
    protoBytes(1, decodeBase32(leaf.cid)),
    protoBytes(2, Buffer.from('leaf')),
    Buffer.from([0x18, ...varint(leafBytes.length)]),
  ]);
  const rootBytes = Buffer.concat([protoBytes(1, unixfsData), protoBytes(2, link)]);
  const rootArtifact = artifact(rootBytes, 0x70);
  const archive = car([rootArtifact], { blocks: [[rootArtifact.cid, rootBytes], [leaf.cid, leafBytes]] });
  assert.deepEqual(verifyArtifactCar({ carBytes: archive, artifacts: [rootArtifact] }), {
    verified: true,
    rootCids: [rootArtifact.cid],
    blockCount: 2,
    dagScope: 'complete reachable raw and dag-pb CIDv1 closure',
  });
});

test('verifies an archive exported by IPFS 0.9 against its pinned root manifest', async () => {
  const manifest = JSON.parse(await readFile(new URL('../test/fixtures/prf-artifact-dag-pb-v1.json', import.meta.url), 'utf8'));
  const archive = await readFile(new URL('../test/fixtures/prf-artifact-dag-pb-v1.car', import.meta.url));
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };
  verifyArtifactManifest(manifest, bootstrap);
  assert.deepEqual(verifyArtifactCar({ carBytes: archive, artifacts: manifest.artifacts }), {
    verified: true,
    rootCids: [manifest.artifacts[0].cid],
    blockCount: 3,
    dagScope: 'complete reachable raw and dag-pb CIDv1 closure',
  });
});

test('rejects missing DAG links, unreachable blocks, and unsupported linked codecs', () => {
  const leafBytes = Buffer.from('unixfs leaf');
  const leaf = artifact(leafBytes);
  const protoBytes = (field, bytes) => Buffer.concat([Buffer.from(varint(field * 8 + 2)), Buffer.from(varint(bytes.length)), bytes]);
  const rootBytes = Buffer.concat([
    protoBytes(1, Buffer.from([0x08, 0x02])),
    protoBytes(2, protoBytes(1, decodeBase32(leaf.cid))),
  ]);
  const rootArtifact = artifact(rootBytes, 0x70);
  const rootOnly = [rootArtifact];
  assert.throws(() => verifyArtifactCar({ carBytes: car(rootOnly, { blocks: [[rootArtifact.cid, rootBytes]] }), artifacts: rootOnly }), /missing linked block/);
  const unreachable = artifact(Buffer.from('unreachable'));
  assert.throws(() => verifyArtifactCar({
    carBytes: car(rootOnly, { blocks: [[rootArtifact.cid, rootBytes], [leaf.cid, leafBytes], [unreachable.cid, Buffer.from('unreachable')]] }),
    artifacts: rootOnly,
  }), /outside the root DAG closure/);

  const unsupportedCid = base32(Buffer.from([...varint(1), ...varint(0x71), ...varint(0x12), ...varint(32), ...digest(leafBytes)]));
  const unsupportedRootBytes = Buffer.concat([
    protoBytes(1, Buffer.from([0x08, 0x02])),
    protoBytes(2, protoBytes(1, decodeBase32(unsupportedCid))),
  ]);
  const unsupportedRoot = artifact(unsupportedRootBytes, 0x70);
  assert.throws(() => verifyArtifactCar({
    carBytes: car([unsupportedRoot], { blocks: [[unsupportedRoot.cid, unsupportedRootBytes]] }),
    artifacts: [unsupportedRoot],
  }), /raw or dag-pb/);
});
