import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapFingerprint } from './network-observer.mjs';
import { syncObserverReplicas, validateHeadSources } from './sync-observer-replicas.mjs';

const hash = (char) => `0x${char.repeat(64)}`;
const sources = () => [
  { url: 'https://rpc-one.example', identity: 'source-one', keyFingerprint: `sha256:${'1'.repeat(64)}`, independenceGroup: 'operator-one' },
  { url: 'https://rpc-two.example', identity: 'source-two', keyFingerprint: `sha256:${'2'.repeat(64)}`, independenceGroup: 'operator-two' },
];

function bootstrap() {
  return {
    schema: 'prf/network-observer-bootstrap.v1', chainId: '84532', genesisBlockHash: hash('a'), startBlockHash: hash('a'),
    startBlock: 1, chunkSize: 10, artifactManifestRoot: `sha256:${'0'.repeat(64)}`,
    finality: { mode: 'tag', tag: 'finalized' }, contracts: [{ role: 'operations', address: `0x${'b'.repeat(40)}`, runtimeCodeHash: hash('c') }],
    headSources: sources(),
  };
}

test('head sources require distinct credential-free HTTPS origins, identities, key fingerprints, and groups', () => {
  assert.equal(validateHeadSources(sources()).length, 2);
  assert.throws(() => validateHeadSources([sources()[0]]), /at least two/);
  assert.throws(() => validateHeadSources([sources()[0], { ...sources()[1], url: 'https://rpc-one.example/other' }]), /distinct origins/);
  assert.throws(() => validateHeadSources([sources()[0], { ...sources()[1], independenceGroup: 'operator-one' }]), /distinct origins/);
  assert.throws(() => validateHeadSources([sources()[0], { ...sources()[1], keyFingerprint: sources()[0].keyFingerprint }]), /distinct origins/);
  assert.throws(() => validateHeadSources([{ ...sources()[0], url: 'https://user:secret@rpc-one.example' }, sources()[1]]), /credential-free HTTPS/);
  assert.throws(() => validateHeadSources([{ ...sources()[0], keyFingerprint: ' ' }, sources()[1]]), /key fingerprint/);
});

test('runner creates separate observer process invocations and compares bootstrap-bound state', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'prf-observer-replicas-'));
  const bootstrapPath = join(folder, 'public-bootstrap.json');
  const stateDirectory = join(folder, 'states');
  const config = bootstrap();
  await writeFile(bootstrapPath, JSON.stringify(config));
  const invocations = [];
  const spawn = (command, args, options) => {
    invocations.push({ command, args, options });
    const source = config.headSources[invocations.length - 1];
    const state = {
      schema: 'prf/network-observer-state.v1', chainId: config.chainId,
      genesisBlockHash: config.genesisBlockHash, bootstrapFingerprint: bootstrapFingerprint(config),
      cursor: { number: 0, hash: config.genesisBlockHash }, logs: [],
    };
    const statePath = args[2];
    writeFileSync(statePath, JSON.stringify({ ...state, sourceIdentity: source.identity }));
    return { status: 0, stdout: '', stderr: '' };
  };
  try {
    const result = await syncObserverReplicas({ bootstrapPath, stateDirectory, spawn });
    assert.equal(result.eventCount, 0);
    assert.equal(result.replicas.length, 2);
    assert.deepEqual(result.replicas.map(({ keyFingerprint }) => keyFingerprint), sources().map((source) => source.keyFingerprint));
    assert.deepEqual(invocations.map(({ options }) => options.env.PRF_EVM_RPC_URL), sources().map((source) => source.url));
    assert.notEqual(invocations[0].args[2], invocations[1].args[2]);
    assert.equal(JSON.parse(await readFile(invocations[1].args[2], 'utf8')).sourceIdentity, 'source-two');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
