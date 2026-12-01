#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { readFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareObserverReplicas } from './compare-observer-replicas.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export function validateHeadSources(sources) {
  if (!Array.isArray(sources) || sources.length < 2) throw new Error('bootstrap must declare at least two head sources');
  const identities = new Set();
  const keys = new Set();
  const groups = new Set();
  const origins = new Set();
  for (const source of sources) {
    let url;
    try {
      if (typeof source?.url !== 'string') throw new Error('missing URL');
      url = new URL(source.url);
    } catch { throw new Error('each head source needs a valid HTTPS URL'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
        || typeof source.identity !== 'string' || !source.identity
        || typeof source.independenceGroup !== 'string' || !source.independenceGroup
        || typeof source.keyFingerprint !== 'string' || !source.keyFingerprint.trim()) {
      throw new Error('each head source needs a credential-free HTTPS URL, identity, key fingerprint, and independence group');
    }
    if (identities.has(source.identity) || keys.has(source.keyFingerprint) || groups.has(source.independenceGroup) || origins.has(url.origin)) {
      throw new Error('head sources must use distinct origins, identities, key fingerprints, and independence groups');
    }
    identities.add(source.identity);
    keys.add(source.keyFingerprint);
    groups.add(source.independenceGroup);
    origins.add(url.origin);
  }
  return sources;
}

export async function syncObserverReplicas({ bootstrapPath, stateDirectory, spawn = spawnSync }) {
  const absoluteBootstrapPath = resolve(bootstrapPath);
  const bootstrap = JSON.parse(await readFile(absoluteBootstrapPath, 'utf8'));
  const sources = validateHeadSources(bootstrap.headSources);
  await mkdir(stateDirectory, { recursive: true });
  const observerPath = join(HERE, 'network-observer.mjs');
  const replicas = [];
  for (const [index, source] of sources.entries()) {
    const statePath = resolve(stateDirectory, `observer-${index}.json`);
    const result = spawn(process.execPath, [observerPath, absoluteBootstrapPath, statePath], {
      cwd: process.cwd(),
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, PRF_EVM_RPC_URL: source.url },
    });
    if (result.error) throw new Error(`${source.identity}: observer process failed to start: ${result.error.message}`);
    if (result.status !== 0) throw new Error(`${source.identity}: observer process failed (exit ${result.status})\n${result.stderr}\n${result.stdout}`);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    replicas.push({
      identity: source.identity,
      keyFingerprint: source.keyFingerprint,
      independenceGroup: source.independenceGroup,
      state,
    });
  }
  return compareObserverReplicas({ bootstrap, replicas });
}

async function main() {
  const [bootstrapPath, stateDirectory] = process.argv.slice(2);
  if (!bootstrapPath || !stateDirectory || process.argv.length !== 4) {
    throw new Error('usage: node scripts/sync-observer-replicas.mjs <public-bootstrap.json> <state-directory>');
  }
  console.log(JSON.stringify(await syncObserverReplicas({ bootstrapPath, stateDirectory }), null, 2));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
