#!/usr/bin/env node

import { createHash, randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function decodeBase32Cid(cid) {
  if (typeof cid !== 'string' || !cid.startsWith('b')) throw new Error('only CIDv1 base32 identifiers are supported');
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  const out = [];
  for (const char of cid.slice(1)) {
    const digit = alphabet.indexOf(char);
    if (digit < 0) throw new Error('invalid base32 CID');
    value = (value << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((value >> bits) & 0xff);
    }
  }
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) throw new Error('non-canonical base32 CID');
  return Buffer.from(out);
}

function readVarint(bytes, offset) {
  let value = 0n;
  let shift = 0n;
  for (let i = offset; i < bytes.length && shift <= 63n; i += 1) {
    const byte = bytes[i];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      const length = i + 1 - offset;
      if (length > 1 && value < (1n << BigInt(7 * (length - 1)))) throw new Error('non-canonical CID varint');
      if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('CID varint exceeds the supported safe integer range');
      return { value: Number(value), offset: i + 1 };
    }
    shift += 7n;
  }
  throw new Error('truncated or oversized CID varint');
}

function parseSha256Cid(cid) {
  const bytes = decodeBase32Cid(cid);
  const version = readVarint(bytes, 0);
  const codec = readVarint(bytes, version.offset);
  const hashCode = readVarint(bytes, codec.offset);
  const digestLength = readVarint(bytes, hashCode.offset);
  if (version.value !== 1 || ![0x55, 0x70].includes(codec.value) || hashCode.value !== 0x12 || digestLength.value !== 32) {
    throw new Error('CID must be CIDv1 raw or dag-pb codec with a sha2-256 multihash');
  }
  const digest = bytes.subarray(digestLength.offset);
  if (digest.length !== 32) throw new Error('CID has an invalid sha2-256 digest length');
  return { codec: codec.value, digest: digest.toString('hex') };
}

export function cidSha256(cid) { return parseSha256Cid(cid).digest; }

export function cidRawSha256(cid) {
  const parsed = parseSha256Cid(cid);
  if (parsed.codec !== 0x55) throw new Error('CID must use the raw codec');
  return parsed.digest;
}

export function verifyArtifactBytes({ expectedArtifactRoot, expectedCid, expectedByteLength, expectedByteDigest, bytes }) {
  const body = Buffer.from(bytes);
  const actualDigest = sha256(body);
  const expectedRoot = typeof expectedArtifactRoot === 'string' && expectedArtifactRoot.startsWith('sha256:')
    ? expectedArtifactRoot.slice('sha256:'.length)
    : expectedArtifactRoot;
  const failures = [];
  if (actualDigest !== expectedRoot) failures.push('artifact root does not match SHA-256 of retrieved bytes');
  if (actualDigest !== expectedByteDigest) failures.push('byte digest does not match retrieved bytes');
  if (body.length !== expectedByteLength) failures.push('byte length does not match retrieved bytes');
  try {
    if (cidSha256(expectedCid) !== actualDigest) failures.push('CID multihash does not map to retrieved bytes');
  } catch (error) {
    failures.push(`CID is unsupported or invalid: ${error.message}`);
  }
  return { verified: failures.length === 0, byteDigest: actualDigest, byteLength: body.length, failures };
}

export function makeRetrievalReceipt({ artifact, nodeIdentity, nodeKey, requestNonce, retrievedAt, responseStatus, bytes }) {
  if (!artifact || typeof artifact !== 'object'
    || !/^(?:sha256:)?[0-9a-f]{64}$/.test(artifact.artifactRoot ?? '')
    || typeof artifact.cid !== 'string' || !artifact.cid
    || !Number.isSafeInteger(artifact.byteLength) || artifact.byteLength < 0
    || !/^[0-9a-f]{64}$/.test(artifact.byteDigest ?? '')) {
    throw new Error('artifact must contain a canonical root, CID, byte length, and SHA-256 digest');
  }
  if (typeof nodeIdentity !== 'string' || !nodeIdentity.trim()
    || typeof nodeKey !== 'string' || !nodeKey.trim()) throw new Error('node identity and key fingerprint are required');
  if (typeof requestNonce !== 'string' || !/^[0-9a-f]{64}$/.test(requestNonce)) throw new Error('requestNonce must be 32-byte lowercase hex');
  if (typeof retrievedAt !== 'string' || !Number.isFinite(Date.parse(retrievedAt))
    || new Date(retrievedAt).toISOString() !== retrievedAt) throw new Error('retrievedAt must be a canonical UTC timestamp');
  if (!Number.isSafeInteger(responseStatus) || responseStatus < 0 || (responseStatus > 0 && responseStatus < 100) || responseStatus > 599) {
    throw new Error('responseStatus must be zero or an HTTP status from 100 through 599');
  }
  const check = responseStatus === 200 && bytes != null
    ? verifyArtifactBytes({
      expectedArtifactRoot: artifact.artifactRoot,
      expectedCid: artifact.cid,
      expectedByteLength: artifact.byteLength,
      expectedByteDigest: artifact.byteDigest,
      bytes,
    })
    : { verified: false, byteDigest: null, byteLength: null, failures: [`retrieval failed with HTTP status ${responseStatus}`] };
  return {
    schema: 'prf/artifact-retrieval-receipt.v1',
    artifactRoot: artifact.artifactRoot.startsWith('sha256:') ? artifact.artifactRoot : `sha256:${artifact.artifactRoot}`,
    cid: artifact.cid,
    byteLength: check.byteLength,
    byteDigest: check.byteDigest,
    nodeIdentity,
    nodeKey,
    requestNonce,
    retrievedAt,
    responseStatus,
    verificationResult: check.verified ? 'verified' : 'rejected',
    failures: check.failures,
    limitation: 'observed retrieval only; does not establish continuous or permanent availability',
  };
}

async function main() {
  const [manifestPath, outputPath, ...nodeArgs] = process.argv.slice(2);
  if (!manifestPath || !outputPath || nodeArgs.length === 0) {
    throw new Error('usage: node scripts/artifact-retrieval-receipt.mjs <manifest.json> <receipts.json> <base-url,identity,key>...');
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) throw new Error('manifest.artifacts must be a non-empty array');
  const receipts = [];
  for (const artifact of manifest.artifacts) {
    if (!artifact.artifactRoot || !artifact.cid || !Number.isSafeInteger(artifact.byteLength) || !artifact.byteDigest) {
      throw new Error('each artifact requires artifactRoot, cid, byteLength, and byteDigest');
    }
    for (const descriptor of nodeArgs) {
      const [baseUrl, nodeIdentity, nodeKey] = descriptor.split(',');
      if (!baseUrl || !nodeIdentity || !nodeKey) throw new Error('node descriptors must be base-url,identity,key');
      const requestNonce = randomBytes(32).toString('hex');
      let responseStatus = 0;
      let bytes = null;
      try {
        const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/v0/block/get?arg=${encodeURIComponent(artifact.cid)}`, { method: 'POST' });
        responseStatus = response.status;
        if (response.ok) bytes = Buffer.from(await response.arrayBuffer());
      } catch {
        responseStatus = 0;
      }
      receipts.push(makeRetrievalReceipt({ artifact, nodeIdentity, nodeKey, requestNonce, retrievedAt: new Date().toISOString(), responseStatus, bytes }));
    }
  }
  await writeFile(outputPath, `${JSON.stringify({ schema: 'prf/artifact-retrieval-receipts.v1', receipts }, null, 2)}\n`, { flag: 'wx' });
  if (receipts.some((receipt) => receipt.verificationResult !== 'verified')) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 2;
  });
}

