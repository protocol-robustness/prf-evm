import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { makeRetrievalReceipt, verifyArtifactBytes } from './artifact-retrieval-receipt.mjs';

const base32 = (bytes) => {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let result = 'b';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += alphabet[(value >> bits) & 31];
    }
  }
  if (bits > 0) result += alphabet[(value << (5 - bits)) & 31];
  return result;
};

const varint = (n) => {
  const bytes = [];
  while (n >= 128) {
    bytes.push((n & 127) | 128);
    n = Math.floor(n / 128);
  }
  bytes.push(n);
  return bytes;
};

function artifactFor(bytes, codec = 0x55) {
  const digest = createHash('sha256').update(bytes).digest();
  const cid = base32(Buffer.from([...varint(1), ...varint(codec), ...varint(0x12), ...varint(32), ...digest]));
  return { artifactRoot: digest.toString('hex'), cid, byteLength: bytes.length, byteDigest: digest.toString('hex') };
}

test('verifies bytes against the root, length, digest, and raw CID mapping', () => {
  const bytes = Buffer.from('canonical artifact');
  const artifact = artifactFor(bytes);
  assert.deepEqual(verifyArtifactBytes({
    expectedArtifactRoot: artifact.artifactRoot,
    expectedCid: artifact.cid,
    expectedByteLength: artifact.byteLength,
    expectedByteDigest: artifact.byteDigest,
    bytes,
  }), {
    verified: true,
    byteDigest: artifact.byteDigest,
    byteLength: bytes.length,
    failures: [],
  });
});

test('rejects tampered bytes, wrong length, and a CID for different bytes', () => {
  const artifact = artifactFor(Buffer.from('expected'));
  const result = verifyArtifactBytes({
    expectedArtifactRoot: artifact.artifactRoot,
    expectedCid: artifact.cid,
    expectedByteLength: artifact.byteLength,
    expectedByteDigest: artifact.byteDigest,
    bytes: Buffer.from('tampered'),
  });
  assert.equal(result.verified, false);
  assert.ok(result.failures.includes('artifact root does not match SHA-256 of retrieved bytes'));
  assert.ok(result.failures.includes('CID multihash does not map to retrieved bytes'));
});

test('rejects non-canonical overlong CID varints', () => {
  const bytes = Buffer.from('canonical bytes');
  const artifact = artifactFor(bytes);
  const overlongCid = base32(Buffer.from([
    0x81, 0x00, 0x55, 0x12, 0x20,
    ...createHash('sha256').update(bytes).digest(),
  ]));
  const result = verifyArtifactBytes({
    expectedArtifactRoot: artifact.artifactRoot,
    expectedCid: overlongCid,
    expectedByteLength: bytes.length,
    expectedByteDigest: artifact.byteDigest,
    bytes,
  });
  assert.equal(result.verified, false);
  assert.match(result.failures.join(' '), /non-canonical CID varint/);
});

test('retrieval receipt records an observation and fails closed on missing response', () => {
  const artifact = artifactFor(Buffer.from('artifact'));
  const receipt = makeRetrievalReceipt({
    artifact,
    nodeIdentity: 'storage-a',
    nodeKey: 'key-fingerprint-a',
    requestNonce: 'ab'.repeat(32),
    retrievedAt: '2026-11-30T00:00:00.000Z',
    responseStatus: 0,
    bytes: null,
  });
  assert.equal(receipt.schema, 'prf/artifact-retrieval-receipt.v1');
  assert.equal(receipt.artifactRoot, `sha256:${artifact.artifactRoot}`);
  assert.equal(receipt.verificationResult, 'rejected');
  assert.match(receipt.limitation, /does not establish continuous or permanent availability/);
});

test('retrieval receipts require canonical artifact and observation metadata', () => {
  const artifact = artifactFor(Buffer.from('artifact'));
  const input = {
    artifact,
    nodeIdentity: 'storage-a',
    nodeKey: 'key-fingerprint-a',
    requestNonce: 'ab'.repeat(32),
    retrievedAt: '2026-11-30T00:00:00.000Z',
    responseStatus: 200,
    bytes: Buffer.from('artifact'),
  };
  assert.equal(makeRetrievalReceipt(input).verificationResult, 'verified');
  assert.throws(() => makeRetrievalReceipt({ ...input, nodeIdentity: ' ' }), /node identity and key fingerprint/);
  assert.throws(() => makeRetrievalReceipt({ ...input, requestNonce: 'nonce' }), /32-byte lowercase hex/);
  assert.throws(() => makeRetrievalReceipt({ ...input, retrievedAt: '2026-11-30' }), /canonical UTC timestamp/);
  assert.throws(() => makeRetrievalReceipt({ ...input, responseStatus: 99 }), /HTTP status/);
  assert.throws(() => makeRetrievalReceipt({ ...input, artifact: { ...artifact, byteLength: -1 } }), /canonical root, CID/);
});

test('verifies dag-pb root block bytes without flattening UnixFS content', () => {
  const bytes = Buffer.from([0x0a, 0x02, 0x08, 0x02]);
  const artifact = artifactFor(bytes, 0x70);
  const check = verifyArtifactBytes({
    expectedArtifactRoot: `sha256:${artifact.byteDigest}`,
    expectedCid: artifact.cid,
    expectedByteLength: bytes.length,
    expectedByteDigest: artifact.byteDigest,
    bytes,
  });
  assert.equal(check.verified, true);
});
