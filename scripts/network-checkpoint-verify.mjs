#!/usr/bin/env node

import { createHash } from 'node:crypto';

const ROOT = /^0x[0-9a-f]{64}$/i;
const UINT64_MAX = (1n << 64n) - 1n;
const DOMAIN = Buffer.from('prf.network-checkpoint.v1', 'utf8');

function bytes(value) {
  return Buffer.from(value);
}

function utf8(value, name) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new Error(`${name} contains invalid UTF-16`);
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new Error(`${name} contains invalid UTF-16`);
  }
  return Buffer.from(value, 'utf8');
}

export function parseCheckpointUint64(value, name = 'checkpoint integer') {
  let integer;
  if (typeof value === 'bigint') integer = value;
  else if (typeof value === 'number' && Number.isSafeInteger(value)) integer = BigInt(value);
  else if (typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value)) integer = BigInt(value);
  else throw new Error(`${name} must be an exact non-negative integer`);
  if (integer < 0n || integer > UINT64_MAX) throw new Error(`${name} is outside uint64`);
  return integer;
}

function varuint(value) {
  let remaining = BigInt(value);
  if (remaining < 0n) throw new Error('varuint cannot encode a negative value');
  const encoded = [];
  do {
    let next = Number(remaining & 0x7fn);
    remaining >>= 7n;
    if (remaining !== 0n) next |= 0x80;
    encoded.push(next);
  } while (remaining !== 0n);
  return Buffer.from(encoded);
}

function typedString(value) {
  const raw = utf8(value, 'checkpoint string');
  return Buffer.concat([Buffer.from([0x20]), varuint(raw.length), raw]);
}

function typedKeyword(value) {
  const raw = bytes(value);
  return Buffer.concat([Buffer.from([0x22]), varuint(raw.length), raw]);
}

function typedInteger(value) {
  const integer = parseCheckpointUint64(value);
  return Buffer.concat([Buffer.from([0x10]), varuint(integer * 2n)]);
}

function typedFrontier(roots) {
  return Buffer.concat([
    Buffer.from([0x30]),
    varuint(roots.length),
    ...roots.map((root) => typedString(rootString(root))),
  ]);
}

export function computeFrontierManifestRoot(roots) {
  if (!Array.isArray(roots)) throw new Error('frontierRoots must be an array');
  const normalized = roots.map((root) => normalizeRoot(root, 'frontier root'));
  for (let i = 1; i < normalized.length; i += 1) {
    if (normalized[i - 1] >= normalized[i]) throw new Error('frontierRoots must be strictly sorted and unique');
  }
  return `0x${createHash('sha256').update(typedFrontier(normalized)).digest('hex')}`;
}

function normalizeRoot(value, name, { allowZero = false } = {}) {
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`invalid ${name}`);
  const normalized = value.toLowerCase();
  if (!allowZero && /^0x0{64}$/.test(normalized)) throw new Error(`${name} cannot be zero`);
  return normalized;
}

function rootString(root) {
  return `sha256:${normalizeRoot(root, 'root').slice(2)}`;
}

function canonicalBody(checkpoint) {
  if (!checkpoint || typeof checkpoint !== 'object' || Array.isArray(checkpoint)) throw new Error('checkpoint must be an object');
  const epoch = parseCheckpointUint64(checkpoint.epoch, 'epoch');
  const resultingEpoch = parseCheckpointUint64(checkpoint.resultingEpoch, 'resultingEpoch');
  const sequence = parseCheckpointUint64(checkpoint.sequence, 'sequence');
  const eventCount = parseCheckpointUint64(checkpoint.eventCount, 'eventCount');
  const predecessor = normalizeRoot(checkpoint.predecessorRoot, 'predecessorRoot', { allowZero: true });
  if (!Array.isArray(checkpoint.frontierRoots)) throw new Error('frontierRoots must be an array');
  const frontier = checkpoint.frontierRoots.map((root) => normalizeRoot(root, 'frontier root'));
  for (let i = 1; i < frontier.length; i += 1) {
    if (frontier[i - 1] >= frontier[i]) throw new Error('frontierRoots must be strictly sorted and unique');
  }
  if (typeof checkpoint.proposerId !== 'string' || checkpoint.proposerId.length === 0) throw new Error('proposerId must be non-empty');
  if (typeof checkpoint.claimedTime !== 'string') throw new Error('claimedTime must be a string');
  utf8(checkpoint.proposerId, 'proposerId');
  utf8(checkpoint.claimedTime, 'claimedTime');

  const entries = [
    ['checkpoint/schema', typedString('network-checkpoint.v1')],
    ['network/genesis-root', typedString(rootString(checkpoint.networkGenesisRoot))],
    ['checkpoint/epoch', typedInteger(epoch)],
    ['checkpoint/resulting-epoch', typedInteger(resultingEpoch)],
    ['checkpoint/sequence', typedInteger(sequence)],
    ['checkpoint/previous-root', predecessor === `0x${'0'.repeat(64)}` ? Buffer.from([0]) : typedString(rootString(predecessor))],
    ['checkpoint/accepted-event-manifest-root', typedString(rootString(checkpoint.eventManifestRoot))],
    ['checkpoint/accepted-event-count', typedInteger(eventCount)],
    ['checkpoint/dag-state-root', typedString(rootString(checkpoint.dagStateRoot))],
    ['checkpoint/frontier-roots', typedFrontier(frontier)],
    ['checkpoint/governing-policy-root', typedString(rootString(checkpoint.policyRoot))],
    ['checkpoint/governing-membership-root', typedString(rootString(checkpoint.membershipRoot))],
    ['checkpoint/resulting-policy-root', typedString(rootString(checkpoint.resultingPolicyRoot))],
    ['checkpoint/resulting-membership-root', typedString(rootString(checkpoint.resultingMembershipRoot))],
    ['checkpoint/proposer-id', typedString(checkpoint.proposerId)],
    ['checkpoint/claimed-time', checkpoint.claimedTime.length === 0 ? Buffer.from([0]) : typedString(checkpoint.claimedTime)],
  ].map(([key, value]) => ({ key: typedKeyword(key), value }));

  entries.sort((left, right) => Buffer.compare(left.key, right.key));
  return Buffer.concat([Buffer.from([0x31]), varuint(entries.length), ...entries.flatMap(({ key, value }) => [key, value])]);
}

export function computeCheckpointRoot(checkpoint) {
  const predecessor = normalizeRoot(checkpoint.predecessorRoot, 'predecessorRoot', { allowZero: true });
  const sequence = parseCheckpointUint64(checkpoint.sequence, 'sequence');
  const epoch = parseCheckpointUint64(checkpoint.epoch, 'epoch');
  const resultingEpoch = parseCheckpointUint64(checkpoint.resultingEpoch, 'resultingEpoch');
  if (sequence === 0n) {
    if (epoch !== resultingEpoch || predecessor !== `0x${'0'.repeat(64)}`) {
      throw new Error('genesis checkpoint must have no predecessor and an unchanged epoch');
    }
  } else if (predecessor === `0x${'0'.repeat(64)}`) {
    throw new Error('non-genesis checkpoint must have a predecessor');
  }
  return `0x${createHash('sha256').update(Buffer.concat([DOMAIN, canonicalBody(checkpoint)])).digest('hex')}`;
}

export function verifyCheckpointRoot(checkpoint, expectedRoot) {
  const expected = normalizeRoot(expectedRoot, 'expected checkpoint root');
  const actual = computeCheckpointRoot(checkpoint);
  if (actual !== expected) throw new Error(`checkpoint root mismatch: expected ${expected}, computed ${actual}`);
  return { valid: true, checkpointRoot: actual };
}
