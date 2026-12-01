import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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

function artifact(bytes) {
  const byteDigest = digest(bytes);
  return {
    artifactRoot: `sha256:${byteDigest.toString('hex')}`,
    cid: base32(Buffer.from([...varint(1), ...varint(0x55), ...varint(0x12), ...varint(32), ...byteDigest])),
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
    dagScope: 'raw-block roots only; UnixFS and linked codecs are unsupported',
  });
});

test('rejects a missing root, missing block, tampered block, duplicate block, or unlisted block', () => {
  const artifacts = [artifact(Buffer.from('block-0')), artifact(Buffer.from('block-1'))];
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { roots: [artifacts[0].cid] }), artifacts }), /root set differs/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('block-0')]] }), artifacts }), /missing one or more/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('tampered')], [artifacts[1].cid, Buffer.from('block-1')]] }), artifacts }), /failed verification/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [[artifacts[0].cid, Buffer.from('block-0')], [artifacts[0].cid, Buffer.from('block-0')]] }), artifacts }), /duplicate block/);
  const extra = artifact(Buffer.from('extra'));
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts, { blocks: [...artifacts.map((item, index) => [item.cid, Buffer.from(`block-${index}`)]), [extra.cid, Buffer.from('extra')]] }), artifacts }), /outside the manifest/);
});

test('rejects malformed and non-canonical CAR framing', () => {
  const artifacts = [artifact(Buffer.from('block-0'))];
  assert.throws(() => verifyArtifactCar({ carBytes: Buffer.from([0x80, 0x00]), artifacts }), /non-canonical CAR varint/);
  assert.throws(() => verifyArtifactCar({ carBytes: car(artifacts).subarray(0, 2), artifacts }), /truncated CAR/);
});
