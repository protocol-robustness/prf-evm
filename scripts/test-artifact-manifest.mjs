import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  bindArtifactManifestVerifier,
  computeNetworkBootstrapRoot,
  createArtifactManifest,
  verifyArtifactManifest,
} from './artifact-manifest.mjs';

const root = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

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

const varint = (number) => {
  const bytes = [];
  while (number >= 128) {
    bytes.push((number & 0x7f) | 0x80);
    number >>>= 7;
  }
  bytes.push(number);
  return bytes;
};

function artifact(bytes, codec = 0x55) {
  const digest = createHash('sha256').update(bytes).digest();
  return {
    artifactRoot: `sha256:${digest.toString('hex')}`,
    cid: base32(Buffer.from([...varint(1), ...varint(codec), ...varint(0x12), ...varint(32), ...digest])),
    byteLength: bytes.length,
    byteDigest: digest.toString('hex'),
  };
}

test('manifest root commits to the complete canonical artifact set and bootstrap pin', () => {
  const artifacts = [artifact(Buffer.from('second')), artifact(Buffer.from('first'))];
  const manifest = createArtifactManifest(artifacts);
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };
  const verified = verifyArtifactManifest(manifest, bootstrap);
  assert.deepEqual(verified.artifactRoots, [...manifest.artifacts].map(({ artifactRoot }) => artifactRoot));
  assert.deepEqual(manifest.artifacts.map(({ artifactRoot }) => artifactRoot),
    manifest.artifacts.map(({ artifactRoot }) => artifactRoot).toSorted());
  assert.equal(manifest.manifestRoot, `sha256:${createHash('sha256').update('prf.artifact-manifest.v1\n' + canonicalJson({
    artifacts: manifest.artifacts,
    schema: manifest.schema,
  })).digest('hex')}`);
});

test('manifest verifier rejects tampering, duplicate roots, bad CID mapping, and bootstrap substitution', () => {
  const first = artifact(Buffer.from('first'));
  const second = artifact(Buffer.from('second'));
  const manifest = createArtifactManifest([first, second]);
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };

  const tampered = structuredClone(manifest);
  tampered.artifacts[0].byteLength += 1;
  assert.throws(() => verifyArtifactManifest(tampered, bootstrap), /manifest root does not match/);

  assert.throws(() => createArtifactManifest([first, first]), /roots must be unique/);
  assert.throws(() => createArtifactManifest([{ ...first, cid: second.cid }]), /CID does not map/);
  assert.throws(() => createArtifactManifest([{ ...first, provenance: 'uncommitted' }]), /unknown fields/);
  assert.throws(() => verifyArtifactManifest(manifest, { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: root('different') }), /not pinned/);
});

test('manifest loader requires an exact trusted bootstrap root', async () => {
  const manifest = createArtifactManifest([artifact(Buffer.from('block'))]);
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };
  const bootstrapRoot = computeNetworkBootstrapRoot(bootstrap);
  const verifier = bindArtifactManifestVerifier(async (root) => root === bootstrapRoot ? bootstrap : null);
  assert.equal(await verifier(manifest, bootstrapRoot), true);
  assert.equal(await verifier(manifest, root('untrusted')), false);
  const unpinnedVerifier = bindArtifactManifestVerifier(async () => ({ ...bootstrap, artifactManifestRoot: root('wrong') }));
  assert.equal(await unpinnedVerifier(manifest, bootstrapRoot), false);
});

test('manifest accepts a dag-pb root whose CID commits to the exact block bytes', () => {
  const rootBlock = Buffer.from([0x0a, 0x02, 0x08, 0x02]);
  const manifest = createArtifactManifest([artifact(rootBlock, 0x70)]);
  const bootstrap = { schema: 'prf/network-bootstrap.v1', artifactManifestRoot: manifest.manifestRoot };
  assert.equal(verifyArtifactManifest(manifest, bootstrap).artifactRoots.length, 1);
});
