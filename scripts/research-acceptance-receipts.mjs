#!/usr/bin/env node

const ROOT = /^sha256:[0-9a-f]{64}$/;
const REQUIRED_ACCEPTANCE_RECEIPTS = [
  'publication', 'registryAcceptance', 'policyActivation', 'proofAdmission',
  'operationDisposition', 'researchRatification', 'checkpoint',
  'artifactAvailability', 'observerSync', 'acceptancePolicy',
];

function requireRoot(value, name) {
  if (typeof value !== 'string' || !ROOT.test(value)) throw new Error(`${name} must be a lowercase sha256 root`);
  return value;
}

function verifierAccepted(result) {
  return result === true || (result !== null && typeof result === 'object' && result.valid === true);
}

function receiptVerifierAccepted(result, receiptRoot, category, targetRoot, policyRoot) {
  return result !== null && typeof result === 'object' && result.valid === true
    && result.receiptRoot === receiptRoot
    && result.category === category
    && result.targetRoot === targetRoot
    && result.policyRoot === policyRoot;
}

function uniqueRoots(values, name, { allowEmpty = false } = {}) {
  if (!Array.isArray(values) || (!allowEmpty && values.length === 0)) throw new Error(`${name} must be ${allowEmpty ? 'an array' : 'a non-empty array'}`);
  for (const value of values) requireRoot(value, name);
  if (new Set(values).size !== values.length) throw new Error(`${name} contains duplicate roots`);
  return [...values];
}

export async function composeResearchAcceptanceReceipt(input, { verifyRatification, verifyReceipt }) {
  const targetRoot = requireRoot(input.targetRoot, 'targetRoot');
  const policyRoot = requireRoot(input.useCasePolicyVersionRoot, 'useCasePolicyVersionRoot');
  const eligibilityRoot = requireRoot(input.eligibilityRoot, 'eligibilityRoot');
  if (typeof verifyRatification !== 'function' || typeof verifyReceipt !== 'function') throw new Error('pinned PRF ratification and receipt verifiers are required');
  if (!Array.isArray(input.contributions) || input.contributions.length === 0) throw new Error('signed contributions are required');
  const contributionRoots = [];
  const signers = new Set();
  const signingKeys = new Set();
  const evidenceRoots = [];
  for (const contribution of input.contributions) {
    requireRoot(contribution.contributionRoot, 'contributionRoot');
    requireRoot(contribution.targetRoot, 'contribution.targetRoot');
    requireRoot(contribution.policyRoot, 'contribution.policyRoot');
    if (contribution.targetRoot !== targetRoot || contribution.policyRoot !== policyRoot) throw new Error('contribution target or policy does not match this acceptance receipt');
    if (!contribution.researcherId || !contribution.signingKeyId || !contribution.signature) throw new Error('each contribution must preserve researcher, signing key, and signature');
    if (!['approve', 'dissent', 'challenge', 'reproduction'].includes(contribution.kind)) throw new Error('unsupported research contribution kind');
    const signer = contribution.researcherId;
    if (signers.has(signer)) throw new Error('duplicate signer contribution');
    if (signingKeys.has(contribution.signingKeyId)) throw new Error('duplicate signing key contribution');
    signers.add(signer);
    signingKeys.add(contribution.signingKeyId);
    contributionRoots.push(contribution.contributionRoot);
    if (contribution.evidenceRoot) evidenceRoots.push(requireRoot(contribution.evidenceRoot, 'contribution.evidenceRoot'));
    if (['challenge', 'reproduction'].includes(contribution.kind) && !contribution.evidenceRoot) throw new Error(`${contribution.kind} contributions require evidence`);
    if (contribution.kind === 'dissent' && (typeof contribution.dissentReason !== 'string' || !contribution.dissentReason.trim())) throw new Error('dissent reason must be preserved');
  }
  uniqueRoots(contributionRoots, 'contributionRoots');
  uniqueRoots(input.availableEvidenceRoots ?? [], 'availableEvidenceRoots', { allowEmpty: true });
  const availableEvidence = new Set(input.availableEvidenceRoots);
  const missingEvidenceRoots = [...new Set(evidenceRoots)].filter((root) => !availableEvidence.has(root));

  const ratification = await verifyRatification(input.ratificationArtifact, {
    targetRoot, policyRoot, contributionRoots: [...contributionRoots], eligibilityRoot,
    contributions: input.contributions,
  });
  if (ratification === null || typeof ratification !== 'object' || ratification.valid !== true) throw new Error('pinned PRF ratification verifier rejected the artifact');
  if (ratification.targetRoot !== targetRoot || ratification.policyRoot !== policyRoot) throw new Error('verified ratification is bound to a different target or policy');
  if (ratification.operationalAuthority === true) throw new Error('research ratification cannot grant operational authority');
  if (!Array.isArray(ratification.contributionRoots) || [...ratification.contributionRoots].sort().join('|') !== [...contributionRoots].sort().join('|')) throw new Error('verified ratification contribution set differs from supplied signed contributions');

  const support = {};
  const unresolved = [];
  if (ratification.status !== 'accepted') unresolved.push('ratification-policy-acceptance');
  if (ratification.policyAuthorityVerified !== true) unresolved.push('policyAuthority');
  if (input.currentPolicyRoot !== policyRoot) unresolved.push('currentPolicyRoot');
  if (!input.currentCheckpointRoot || !ROOT.test(input.currentCheckpointRoot)) unresolved.push('currentCheckpointRoot');
  for (const evidenceRoot of missingEvidenceRoots) unresolved.push(`missingEvidence:${evidenceRoot}`);
  for (const category of REQUIRED_ACCEPTANCE_RECEIPTS) {
    const receiptRoot = input.supportingReceiptRoots?.[category];
    if (!receiptRoot) {
      unresolved.push(category);
      continue;
    }
    requireRoot(receiptRoot, `supportingReceiptRoots.${category}`);
    const verified = await verifyReceipt(receiptRoot, { category, targetRoot, policyRoot });
    if (category === 'checkpoint') {
      if (!receiptVerifierAccepted(verified, receiptRoot, category, targetRoot, policyRoot) || verified.checkpointRoot !== input.currentCheckpointRoot) unresolved.push(category);
      else support[category] = receiptRoot;
    } else if (!receiptVerifierAccepted(verified, receiptRoot, category, targetRoot, policyRoot)) unresolved.push(category);
    else support[category] = receiptRoot;
  }
  if (input.applicabilityAssessmentRoot) {
    const root = requireRoot(input.applicabilityAssessmentRoot, 'applicabilityAssessmentRoot');
    const verified = await verifyReceipt(root, { category: 'applicabilityAssessment', targetRoot, policyRoot });
    if (receiptVerifierAccepted(verified, root, 'applicabilityAssessment', targetRoot, policyRoot) && verified.outcome === 'current-observed' && verified.subjectRoot === targetRoot && verified.assessmentPolicyRoot === policyRoot && verified.asOfCheckpointRoot === input.currentCheckpointRoot) support.applicabilityAssessment = root;
    else unresolved.push('applicabilityAssessment');
  } else unresolved.push('applicabilityAssessment');
  for (const root of new Set(evidenceRoots)) {
    const verified = await verifyReceipt(root, { category: 'evidence', targetRoot, policyRoot });
    if (!receiptVerifierAccepted(verified, root, 'evidence', targetRoot, policyRoot)) unresolved.push(`evidence:${root}`);
  }

  const outcome = ratification.status !== 'accepted'
    ? 'permissionless-finding'
    : unresolved.length === 0 ? 'policy-scoped-accepted' : 'finding-pending-qualification';
  return {
    schema: 'prf/network-research-acceptance-receipt.v1',
    targetRoot,
    useCasePolicyVersionRoot: policyRoot,
    eligibilityRoot,
    ratificationRoot: requireRoot(ratification.root, 'verified ratification root'),
    contributionRoots,
    evidenceRoots: [...new Set(evidenceRoots)],
    dissent: input.contributions.filter(({ kind }) => kind === 'dissent').map(({ contributionRoot, dissentReason, evidenceRoot }) => ({ contributionRoot, dissentReason, evidenceRoot })),
    challenges: input.contributions.filter(({ kind }) => kind === 'challenge').map(({ contributionRoot, evidenceRoot }) => ({ contributionRoot, evidenceRoot })),
    supportingReceiptRoots: support,
    applicabilityAssessmentRoot: input.applicabilityAssessmentRoot == null ? null : requireRoot(input.applicabilityAssessmentRoot, 'applicabilityAssessmentRoot'),
    outcome,
    unresolvedPrerequisites: unresolved,
    operationalAuthority: false,
    limitation: 'composition records verifier outputs; each verifier and its trust roots must be independently reproduced',
  };
}

export async function buildApplicabilityAssessment(input, {
  verifyAssessmentPolicy, verifyHeadObservation, verifyPredecessorAssessment, verifyRecoveryEvidence,
}) {
  if (typeof verifyAssessmentPolicy !== 'function' || typeof verifyHeadObservation !== 'function') throw new Error('assessment-policy and head-observation verifiers are required');
  const subjectRoot = requireRoot(input.subjectRoot, 'subjectRoot');
  const assessmentPolicyRoot = requireRoot(input.assessmentPolicyRoot, 'assessmentPolicyRoot');
  const historicalReceiptRoots = uniqueRoots(input.historicalReceiptRoots, 'historicalReceiptRoots');
  const dependencyChangeRoots = uniqueRoots(input.dependencyChangeRoots ?? [], 'dependencyChangeRoots', { allowEmpty: true });
  const impactedClaimRoots = uniqueRoots(input.impactedClaimRoots ?? [], 'impactedClaimRoots', { allowEmpty: true });
  const unaffectedClaimRoots = uniqueRoots(input.unaffectedClaimRoots ?? [], 'unaffectedClaimRoots', { allowEmpty: true });
  const recoveryEvidenceRoots = uniqueRoots(input.recoveryEvidenceRoots ?? [], 'recoveryEvidenceRoots', { allowEmpty: true });
  if (impactedClaimRoots.some((root) => unaffectedClaimRoots.includes(root))) throw new Error('a claim cannot be both impacted and unaffected');
  if (!['historical-valid', 'current-observed', 'requires-requalification', 'invalidated', 'stale-or-unknown', 'conflicting'].includes(input.outcome)) throw new Error('unsupported applicability outcome');
  if (input.outcome === 'invalidated' && dependencyChangeRoots.length === 0) throw new Error('invalidation requires observed dependency-change roots');
  if (input.predecessorAssessmentRoot != null) requireRoot(input.predecessorAssessmentRoot, 'predecessorAssessmentRoot');
  if (recoveryEvidenceRoots.length > 0 && !input.predecessorAssessmentRoot) throw new Error('recovery evidence requires a predecessor assessment');

  let predecessorAssessment = null;
  if (input.predecessorAssessmentRoot != null) {
    if (typeof verifyPredecessorAssessment !== 'function') throw new Error('predecessor assessment verifier is required');
    predecessorAssessment = await verifyPredecessorAssessment(input.predecessorAssessmentRoot, {
      subjectRoot, assessmentPolicyRoot,
    });
    if (predecessorAssessment === null || typeof predecessorAssessment !== 'object' || predecessorAssessment.valid !== true) {
      throw new Error('predecessor assessment verifier rejected the assessment');
    }
    if (predecessorAssessment.assessmentRoot !== input.predecessorAssessmentRoot
      || predecessorAssessment.subjectRoot !== subjectRoot
      || predecessorAssessment.assessmentPolicyRoot !== assessmentPolicyRoot
      || !['historical-valid', 'current-observed', 'requires-requalification', 'invalidated', 'stale-or-unknown', 'conflicting'].includes(predecessorAssessment.outcome)) {
      throw new Error('predecessor assessment verifier binding differs from the predecessor root, subject, policy, or outcome');
    }
    if (input.outcome === 'current-observed'
      && ['invalidated', 'requires-requalification', 'stale-or-unknown', 'conflicting'].includes(predecessorAssessment.outcome)
      && recoveryEvidenceRoots.length === 0) {
      throw new Error('requalification from the predecessor outcome requires verified recovery evidence');
    }
  }
  if (recoveryEvidenceRoots.length > 0) {
    if (typeof verifyRecoveryEvidence !== 'function') throw new Error('recovery-evidence verifier is required');
    for (const recoveryEvidenceRoot of recoveryEvidenceRoots) {
      const verified = await verifyRecoveryEvidence(recoveryEvidenceRoot, {
        predecessorAssessmentRoot: input.predecessorAssessmentRoot,
        subjectRoot,
        assessmentPolicyRoot,
      });
      if (verified === null || typeof verified !== 'object' || verified.valid !== true) {
        throw new Error(`recovery evidence verifier rejected ${recoveryEvidenceRoot}`);
      }
      if (verified.receiptRoot !== recoveryEvidenceRoot
        || verified.predecessorAssessmentRoot !== input.predecessorAssessmentRoot
        || verified.subjectRoot !== subjectRoot
        || verified.assessmentPolicyRoot !== assessmentPolicyRoot) {
        throw new Error('recovery evidence verifier binding differs from the receipt, predecessor, subject, or assessment policy');
      }
    }
  }

  const asOfCheckpointRoot = input.asOfCheckpointRoot == null ? null : requireRoot(input.asOfCheckpointRoot, 'asOfCheckpointRoot');
  if (input.outcome === 'current-observed' && input.currentPolicyRoot !== assessmentPolicyRoot) throw new Error('current-observed cannot be claimed under a stale or unknown assessment policy');
  const observations = input.headObservations ?? [];
  if (!Array.isArray(observations)) throw new Error('headObservations must be an array');
  if (input.outcome === 'current-observed') {
    if (!asOfCheckpointRoot || observations.length < 2) throw new Error('current-observed requires a checkpoint and two head observations');
  }
  const sources = new Set();
  const independenceGroups = new Set();
  const observationRoots = new Set();
  for (const observation of observations) {
    const observationRoot = requireRoot(observation.root, 'headObservation.root');
    if (observationRoots.has(observationRoot)) throw new Error('duplicate head-observation receipt');
    observationRoots.add(observationRoot);
    if (!asOfCheckpointRoot || !observation.sourceIdentity || !observation.independenceGroup || observation.checkpointRoot !== asOfCheckpointRoot) {
      throw new Error('head observations must identify independent sources reporting the assessed checkpoint');
    }
    const verified = await verifyHeadObservation(observationRoot, observation);
    if (verified === null || typeof verified !== 'object' || verified.valid !== true) {
      throw new Error('head observation verifier rejected a receipt');
    }
    if (
      verified.receiptRoot !== observationRoot
        || verified.sourceIdentity !== observation.sourceIdentity
        || verified.independenceGroup !== observation.independenceGroup
        || verified.checkpointRoot !== asOfCheckpointRoot
    ) throw new Error('head observation verifier binding differs from the receipt root, identity, group, or checkpoint');
    sources.add(verified.sourceIdentity);
    independenceGroups.add(verified.independenceGroup);
  }
  if (input.outcome === 'current-observed' && (sources.size < 2 || independenceGroups.size < 2)) {
    throw new Error('current-observed requires two distinct configured independence groups');
  }
  if (!verifierAccepted(await verifyAssessmentPolicy(input))) throw new Error('assessment policy verifier rejected the applicability outcome');

  return {
    schema: 'prf/applicability-assessment.v1', subjectRoot, historicalReceiptRoots,
    assessmentPolicyRoot, dependencyChangeRoots, asOfCheckpointRoot,
    headObservationRoots: observations.map(({ root }) => requireRoot(root, 'headObservation.root')),
    impactedClaimRoots, unaffectedClaimRoots, outcome: input.outcome,
    predecessorAssessmentRoot: input.predecessorAssessmentRoot ?? null,
    recoveryEvidenceRoots,
    historyDisposition: 'historical receipts are retained; this assessment does not overwrite them',
    authorization: 'assessment-policy-scoped; no operational authority',
  };
}
