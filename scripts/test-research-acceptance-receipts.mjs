import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApplicabilityAssessment, composeResearchAcceptanceReceipt } from './research-acceptance-receipts.mjs';

const root = (n) => `sha256:${n.toString(16).padStart(64, '0')}`;
const categories = ['publication', 'registryAcceptance', 'policyActivation', 'proofAdmission', 'operationDisposition', 'researchRatification', 'checkpoint', 'artifactAvailability', 'observerSync', 'acceptancePolicy'];

function input() {
  const targetRoot = root(1);
  const policyRoot = root(2);
  const contributions = [
    { contributionRoot: root(3), targetRoot, policyRoot, researcherId: 'r1', signingKeyId: 'key1', signature: 'sig1', kind: 'approve' },
    { contributionRoot: root(4), targetRoot, policyRoot, researcherId: 'r2', signingKeyId: 'key2', signature: 'sig2', kind: 'dissent', dissentReason: 'counterexample', evidenceRoot: root(5) },
    { contributionRoot: root(6), targetRoot, policyRoot, researcherId: 'r3', signingKeyId: 'key3', signature: 'sig3', kind: 'challenge', evidenceRoot: root(7) },
  ];
  return {
    targetRoot, useCasePolicyVersionRoot: policyRoot, currentPolicyRoot: policyRoot,
    eligibilityRoot: root(8), contributions, availableEvidenceRoots: [root(5), root(7)],
    ratificationArtifact: { schemaVersion: 'prf/research-ratification-evidence-export.v1' },
    supportingReceiptRoots: Object.fromEntries(categories.map((category, i) => [category, root(20 + i)])),
    applicabilityAssessmentRoot: root(40), currentCheckpointRoot: root(41),
  };
}

const verifyRatification = async (_artifact, context) => ({
  valid: true, status: 'accepted', targetRoot: context.targetRoot,
  policyRoot: context.policyRoot, contributionRoots: context.contributionRoots,
  policyAuthorityVerified: true, operationalAuthority: false, root: root(50),
});
const verifyReceipt = async (receiptRoot, { category, targetRoot, policyRoot }) => {
  const binding = { valid: true, receiptRoot, category, targetRoot, policyRoot };
  if (category === 'checkpoint') return { ...binding, checkpointRoot: root(41) };
  if (category === 'applicabilityAssessment') return {
    ...binding, outcome: 'current-observed', subjectRoot: targetRoot,
    assessmentPolicyRoot: policyRoot, asOfCheckpointRoot: root(41),
  };
  return binding;
};

test('composes exact target and policy, verifies receipt references, and retains dissent/challenges', async () => {
  const receipt = await composeResearchAcceptanceReceipt(input(), { verifyRatification, verifyReceipt });
  assert.equal(receipt.outcome, 'policy-scoped-accepted');
  assert.equal(receipt.operationalAuthority, false);
  assert.equal(receipt.dissent[0].dissentReason, 'counterexample');
  assert.deepEqual(receipt.challenges, [{ contributionRoot: root(6), evidenceRoot: root(7) }]);
  assert.equal(receipt.supportingReceiptRoots.applicabilityAssessment, root(40));
});

test('duplicate signer and wrong target fail closed', async () => {
  const duplicate = input();
  duplicate.contributions[1].researcherId = duplicate.contributions[0].researcherId;
  await assert.rejects(composeResearchAcceptanceReceipt(duplicate, { verifyRatification, verifyReceipt }), /duplicate signer/);
  const duplicateKey = input();
  duplicateKey.contributions[1].signingKeyId = duplicateKey.contributions[0].signingKeyId;
  await assert.rejects(composeResearchAcceptanceReceipt(duplicateKey, { verifyRatification, verifyReceipt }), /duplicate signing key/);
  const wrongTarget = input();
  wrongTarget.contributions[0].targetRoot = root(99);
  await assert.rejects(composeResearchAcceptanceReceipt(wrongTarget, { verifyRatification, verifyReceipt }), /target or policy/);
});

test('stale policy, missing evidence, or unsupported verifier receipts cannot produce acceptance', async () => {
  const stale = input(); stale.currentPolicyRoot = root(99);
  const staleResult = await composeResearchAcceptanceReceipt(stale, { verifyRatification, verifyReceipt });
  assert.equal(staleResult.outcome, 'finding-pending-qualification');
  assert.ok(staleResult.unresolvedPrerequisites.includes('currentPolicyRoot'));
  const noEvidence = input(); noEvidence.availableEvidenceRoots = [];
  const evidenceResult = await composeResearchAcceptanceReceipt(noEvidence, { verifyRatification, verifyReceipt });
  assert.equal(evidenceResult.outcome, 'finding-pending-qualification');
  assert.ok(evidenceResult.unresolvedPrerequisites.some((item) => item.startsWith('missingEvidence:')));
  const unverified = await composeResearchAcceptanceReceipt(input(), { verifyRatification, verifyReceipt: async (_root, { category }) => category !== 'checkpoint' });
  assert.equal(unverified.outcome, 'finding-pending-qualification');
  assert.ok(unverified.unresolvedPrerequisites.includes('checkpoint'));
});

test('non-accepted ratification remains a permissionless finding without authority', async () => {
  const result = await composeResearchAcceptanceReceipt(input(), {
    verifyRatification: async (_artifact, context) => ({ ...await verifyRatification(_artifact, context), status: 'pending' }),
    verifyReceipt,
  });
  assert.equal(result.outcome, 'permissionless-finding');
  assert.equal(result.operationalAuthority, false);
});

test('ratification and evidence verifier verdicts require explicit positive results', async () => {
  for (const verdict of ['false', 1, 'yes']) {
    await assert.rejects(composeResearchAcceptanceReceipt(input(), {
      verifyRatification: async (_artifact, context) => ({ ...await verifyRatification(_artifact, context), valid: verdict }),
      verifyReceipt,
    }), /pinned PRF ratification verifier rejected/);
  }
  const positiveObject = await composeResearchAcceptanceReceipt(input(), {
    verifyRatification,
    verifyReceipt: async (receiptRoot, context) => context.category === 'evidence'
      ? { valid: true, receiptRoot, category: context.category, targetRoot: context.targetRoot, policyRoot: context.policyRoot }
      : verifyReceipt(receiptRoot, context),
  });
  assert.equal(positiveObject.outcome, 'policy-scoped-accepted');
  const negativeObject = await composeResearchAcceptanceReceipt(input(), {
    verifyRatification,
    verifyReceipt: async (receiptRoot, context) => context.category === 'evidence'
      ? { valid: false }
      : verifyReceipt(receiptRoot, context),
  });
  assert.equal(negativeObject.outcome, 'finding-pending-qualification');
  assert.ok(negativeObject.unresolvedPrerequisites.some((item) => item.startsWith('evidence:')));
});

test('supporting and evidence receipts must bind their exact root, category, target, and policy', async () => {
  const mutations = [
    ['receiptRoot', root(999)],
    ['category', 'wrong-category'],
    ['targetRoot', root(998)],
    ['policyRoot', root(997)],
  ];
  for (const [field, value] of mutations) {
    const mismatched = await composeResearchAcceptanceReceipt(input(), {
      verifyRatification,
      verifyReceipt: async (receiptRoot, context) => ({
        ...await verifyReceipt(receiptRoot, context),
        [field]: value,
      }),
    });
    assert.equal(mismatched.outcome, 'finding-pending-qualification', field);
    assert.ok(mismatched.unresolvedPrerequisites.includes('publication'), field);
    assert.ok(mismatched.unresolvedPrerequisites.includes('applicabilityAssessment'), field);
    assert.ok(mismatched.unresolvedPrerequisites.some((item) => item.startsWith('evidence:')), field);
  }
});

test('current applicability requires two verifier-approved independent source groups', async () => {
  const base = {
    subjectRoot: root(60), historicalReceiptRoots: [root(61)], assessmentPolicyRoot: root(62),
    currentPolicyRoot: root(62), dependencyChangeRoots: [], impactedClaimRoots: [root(63)],
    unaffectedClaimRoots: [root(64)], asOfCheckpointRoot: root(65), outcome: 'current-observed',
    headObservations: [
      { root: root(66), sourceIdentity: 'a', independenceGroup: 'operator-a', checkpointRoot: root(65) },
      { root: root(67), sourceIdentity: 'b', independenceGroup: 'operator-b', checkpointRoot: root(65) },
    ],
  };
  const verifyObservation = async (receiptRoot, observation) => ({
    valid: true,
    receiptRoot,
    sourceIdentity: observation.sourceIdentity,
    independenceGroup: observation.independenceGroup,
    checkpointRoot: observation.checkpointRoot,
  });
  const assessment = await buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => true,
    verifyHeadObservation: verifyObservation,
  });
  assert.equal(assessment.outcome, 'current-observed');
  assert.equal(assessment.historyDisposition, 'historical receipts are retained; this assessment does not overwrite them');
  const sameOperator = { ...base, headObservations: base.headObservations.map((entry) => ({ ...entry, independenceGroup: 'operator-a' })) };
  await assert.rejects(buildApplicabilityAssessment(sameOperator, { verifyAssessmentPolicy: async () => true, verifyHeadObservation: verifyObservation }), /distinct configured independence groups/);
  await assert.rejects(buildApplicabilityAssessment({ ...base, outcome: 'invalidated' }, { verifyAssessmentPolicy: async () => true, verifyHeadObservation: verifyObservation }), /dependency-change roots/);
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => true,
    verifyHeadObservation: async () => ({ valid: true }),
  }), /binding differs from the receipt root, identity/);
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => true,
    verifyHeadObservation: async (receiptRoot, observation) => ({
      valid: true,
      receiptRoot,
      sourceIdentity: observation.sourceIdentity,
      independenceGroup: 'one-shared-group',
      checkpointRoot: observation.checkpointRoot,
    }),
  }), /binding differs from the receipt root, identity/);
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => true,
    verifyHeadObservation: async (_receiptRoot, observation) => ({
      valid: true,
      receiptRoot: root(999),
      sourceIdentity: observation.sourceIdentity,
      independenceGroup: observation.independenceGroup,
      checkpointRoot: observation.checkpointRoot,
    }),
  }), /binding differs from the receipt root/);
});

test('structured negative policy and head-observation verifier results fail closed', async () => {
  const base = {
    subjectRoot: root(70), historicalReceiptRoots: [root(71)], assessmentPolicyRoot: root(72),
    currentPolicyRoot: root(72), asOfCheckpointRoot: root(73), outcome: 'current-observed',
    headObservations: [
      { root: root(74), sourceIdentity: 'source-a', independenceGroup: 'operator-a', checkpointRoot: root(73) },
      { root: root(75), sourceIdentity: 'source-b', independenceGroup: 'operator-b', checkpointRoot: root(73) },
    ],
  };
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => ({ valid: true }),
    verifyHeadObservation: async () => ({ valid: false }),
  }), /head observation verifier rejected/);
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => ({ valid: false }),
    verifyHeadObservation: async (receiptRoot, observation) => ({
      valid: true,
      receiptRoot,
      sourceIdentity: observation.sourceIdentity,
      independenceGroup: observation.independenceGroup,
      checkpointRoot: observation.checkpointRoot,
    }),
  }), /assessment policy verifier rejected/);
  await assert.rejects(buildApplicabilityAssessment(base, {
    verifyAssessmentPolicy: async () => ({ accepted: false }),
    verifyHeadObservation: async (receiptRoot, observation) => ({
      valid: true,
      receiptRoot,
      sourceIdentity: observation.sourceIdentity,
      independenceGroup: observation.independenceGroup,
      checkpointRoot: observation.checkpointRoot,
    }),
  }), /assessment policy verifier rejected/);
  await assert.rejects(buildApplicabilityAssessment({
    ...base,
    outcome: 'invalidated',
    dependencyChangeRoots: [root(76)],
  }, {
    verifyAssessmentPolicy: async () => true,
    verifyHeadObservation: async () => ({ valid: false }),
  }), /head observation verifier rejected/);
});

test('applicability recovery verifies predecessor and evidence bindings before restoring current status', async () => {
  const predecessorRoot = root(90);
  const recoveryRoot = root(91);
  const base = {
    subjectRoot: root(92), historicalReceiptRoots: [root(93)], assessmentPolicyRoot: root(94),
    currentPolicyRoot: root(94), asOfCheckpointRoot: root(95), outcome: 'current-observed',
    headObservations: [
      { root: root(96), sourceIdentity: 'source-a', independenceGroup: 'operator-a', checkpointRoot: root(95) },
      { root: root(97), sourceIdentity: 'source-b', independenceGroup: 'operator-b', checkpointRoot: root(95) },
    ],
  };
  const verifyObservation = async (receiptRoot, observation) => ({
    valid: true, sourceIdentity: observation.sourceIdentity,
    receiptRoot,
    independenceGroup: observation.independenceGroup, checkpointRoot: observation.checkpointRoot,
  });
  const verifyPredecessorAssessment = async (assessmentRoot) => ({
    valid: true, assessmentRoot, subjectRoot: base.subjectRoot,
    assessmentPolicyRoot: base.assessmentPolicyRoot, outcome: 'invalidated',
  });
  const verifyRecoveryEvidence = async (receiptRoot, context) => ({ valid: true, receiptRoot, ...context });
  const options = { verifyAssessmentPolicy: async () => true, verifyHeadObservation: verifyObservation };

  await assert.rejects(buildApplicabilityAssessment({ ...base, predecessorAssessmentRoot: predecessorRoot }, {
    ...options, verifyPredecessorAssessment,
  }), /requires verified recovery evidence/);
  const assessment = await buildApplicabilityAssessment({
    ...base, predecessorAssessmentRoot: predecessorRoot, recoveryEvidenceRoots: [recoveryRoot],
  }, { ...options, verifyPredecessorAssessment, verifyRecoveryEvidence });
  assert.deepEqual(assessment.recoveryEvidenceRoots, [recoveryRoot]);

  await assert.rejects(buildApplicabilityAssessment({
    ...base, predecessorAssessmentRoot: predecessorRoot, recoveryEvidenceRoots: [recoveryRoot],
  }, {
    ...options,
    verifyPredecessorAssessment: async (assessmentRoot) => ({
      valid: true, assessmentRoot, subjectRoot: root(999),
      assessmentPolicyRoot: base.assessmentPolicyRoot, outcome: 'invalidated',
    }),
    verifyRecoveryEvidence,
  }), /predecessor assessment verifier binding/);
  await assert.rejects(buildApplicabilityAssessment({
    ...base, predecessorAssessmentRoot: predecessorRoot, recoveryEvidenceRoots: [recoveryRoot],
  }, {
    ...options,
    verifyPredecessorAssessment: async (assessmentRoot) => ({
      valid: true, assessmentRoot, subjectRoot: base.subjectRoot,
      assessmentPolicyRoot: root(999), outcome: 'historical-valid',
    }),
    verifyRecoveryEvidence,
  }), /predecessor assessment verifier binding/);
  await assert.rejects(buildApplicabilityAssessment({
    ...base, predecessorAssessmentRoot: predecessorRoot, recoveryEvidenceRoots: [recoveryRoot],
  }, {
    ...options,
    verifyPredecessorAssessment: async (assessmentRoot) => ({
      valid: true, assessmentRoot, subjectRoot: base.subjectRoot,
      assessmentPolicyRoot: base.assessmentPolicyRoot, outcome: 'unknown',
    }),
    verifyRecoveryEvidence,
  }), /predecessor assessment verifier binding/);
  await assert.rejects(buildApplicabilityAssessment({
    ...base, predecessorAssessmentRoot: predecessorRoot, recoveryEvidenceRoots: [recoveryRoot],
  }, {
    ...options,
    verifyPredecessorAssessment,
    verifyRecoveryEvidence: async (receiptRoot, context) => ({ ...await verifyRecoveryEvidence(receiptRoot, context), subjectRoot: root(999) }),
  }), /recovery evidence verifier binding/);
});
