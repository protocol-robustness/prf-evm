import { computeCheckpointRoot, computeFrontierManifestRoot, parseCheckpointUint64 } from './network-checkpoint-verify.mjs';

const ZERO_ROOT = `0x${'0'.repeat(64)}`;
const normalizeRoot = (value, name) => {
  if (typeof value !== 'string' || !/^0x[0-9a-f]{64}$/i.test(value)) throw new Error(`invalid ${name}`);
  return value.toLowerCase();
};
const sameRoot = (left, right, name) => {
  if (normalizeRoot(left, name) !== normalizeRoot(right, name)) throw new Error(`${name} differs between event and stored checkpoint`);
};
const sameUint = (left, right, name) => {
  if (parseCheckpointUint64(left, `event ${name}`) !== parseCheckpointUint64(right, `checkpoint ${name}`)) throw new Error(`${name} differs between event and stored checkpoint`);
};

function verifyEventBody(event, checkpoint) {
  const root = normalizeRoot(event.checkpointRoot, 'event.checkpointRoot');
  const bodyRoot = computeCheckpointRoot(checkpoint);
  if (root !== bodyRoot) throw new Error(`checkpoint body does not reproduce certified root ${root}`);
  sameRoot(event.predecessorRoot, checkpoint.predecessorRoot, 'predecessorRoot');
  sameUint(event.sequence, checkpoint.sequence, 'sequence');
  sameUint(event.epoch, checkpoint.epoch, 'epoch');
  sameRoot(event.eventManifestRoot, checkpoint.eventManifestRoot, 'eventManifestRoot');
  sameUint(event.eventCount, checkpoint.eventCount, 'eventCount');
  sameRoot(event.dagStateRoot, checkpoint.dagStateRoot, 'dagStateRoot');
  sameRoot(event.frontierManifestRoot, computeFrontierManifestRoot(checkpoint.frontierRoots), 'frontierManifestRoot');
  sameRoot(event.policyRoot, checkpoint.policyRoot, 'policyRoot');
  sameRoot(event.membershipRoot, checkpoint.membershipRoot, 'membershipRoot');
  sameRoot(event.resultingPolicyRoot, checkpoint.resultingPolicyRoot, 'resultingPolicyRoot');
  sameRoot(event.resultingMembershipRoot, checkpoint.resultingMembershipRoot, 'resultingMembershipRoot');
  return root;
}

/** Replay contiguous CheckpointCertified events with their independently loaded stored bodies.
 * This checks body/event consistency and chain linkage; it does not validate EVM log completeness,
 * checkpoint signatures, historical signer eligibility, or event-manifest contents.
 */
export function replayCheckpointCertificates({ events, initialCheckpointRoot, initialSequence = 0 }) {
  if (!Array.isArray(events)) throw new Error('events must be an array');
  let headRoot = normalizeRoot(initialCheckpointRoot, 'initialCheckpointRoot');
  let sequence = parseCheckpointUint64(initialSequence, 'initialSequence');
  if (sequence < 0n || sequence >= (1n << 64n)) throw new Error('initialSequence is outside uint64');
  const seenRoots = new Set([headRoot]);
  const verified = [];

  for (const event of events) {
    if (!event || typeof event !== 'object' || !event.checkpoint || typeof event.checkpoint !== 'object') {
      throw new Error('each certificate event must include its loaded checkpoint body');
    }
    const root = verifyEventBody(event, event.checkpoint);
    if (seenRoots.has(root)) throw new Error(`duplicate checkpoint root ${root}`);
    const predecessor = normalizeRoot(event.predecessorRoot, 'event.predecessorRoot');
    const actualSequence = parseCheckpointUint64(event.sequence, 'event sequence');
    if (predecessor !== headRoot) throw new Error(`checkpoint ${root} does not extend the current replay head`);
    if (actualSequence !== sequence + 1n) throw new Error(`checkpoint sequence gap: expected ${sequence + 1n}, got ${actualSequence}`);
    if (predecessor === ZERO_ROOT) throw new Error('checkpoint chain cannot transition from a zero predecessor');
    seenRoots.add(root);
    headRoot = root;
    sequence = actualSequence;
    verified.push({ checkpointRoot: root, sequence: sequence.toString() });
  }

  return { valid: true, headRoot, sequence: sequence.toString(), verified };
}
