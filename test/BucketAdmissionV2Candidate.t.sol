// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Test} from "forge-std/Test.sol";
import {ISP1Verifier} from "../src/verification/interfaces/ISP1Verifier.sol";
import {BucketAdmissionV2Candidate} from "../src/applications/pro-rata/BucketAdmissionV2Candidate.sol";

contract BucketAdmissionV2MockVerifier is ISP1Verifier {
    bytes32 public immutable expectedVKey;
    bytes32 public immutable expectedProofHash;
    bytes32 public immutable expectedPublicValuesHash;

    constructor(bytes32 vkey, bytes32 proofHash, bytes32 publicValuesHash) {
        expectedVKey = vkey;
        expectedProofHash = proofHash;
        expectedPublicValuesHash = publicValuesHash;
    }

    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proof)
        external
        view
        override
    {
        require(programVKey == expectedVKey, "wrong vkey");
        require(keccak256(proof) == expectedProofHash, "wrong proof");
        require(keccak256(publicValues) == expectedPublicValuesHash, "wrong public values");
    }
}

contract BucketAdmissionV2ControllerCaller {
    function verify(
        BucketAdmissionV2Candidate adapter,
        bytes calldata proof,
        bytes calldata publicValues,
        BucketAdmissionV2Candidate.ProposalContext calldata context
    ) external view returns (bytes32) {
        return adapter.verifyAdmission(proof, publicValues, context);
    }
}

contract BucketAdmissionV2CandidateTest is Test {
    bytes32 private constant VKEY = keccak256("isolated-test-vkey");
    bytes32 private constant ELF = keccak256("isolated-test-elf");
    bytes private constant PROOF = hex"01020304";

    function test_verifies_exact_statement_and_returns_context_bound_digest() external {
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2MockVerifier verifier = _mock(publicValues);
        BucketAdmissionV2Candidate adapter = _adapter(verifier);

        bytes32 digest = _verify(adapter, PROOF, publicValues, context);
        assertTrue(digest != bytes32(0));

        context.consentPolicyId = bytes32(uint256(0x9911));
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueMismatch.selector,
                uint8(13),
                _contextRoot(context),
                values.proposalContextRoot
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        BucketAdmissionV2ControllerCaller controller = new BucketAdmissionV2ControllerCaller();
        context = _context(address(0x1234));
        context.controller = address(0x1234);
        vm.expectRevert(
            abi.encodeWithSelector(BucketAdmissionV2Candidate.UnauthorizedController.selector, address(controller))
        );
        controller.verify(adapter, PROOF, publicValues, context);
    }

    function test_rejectsReusedProofWhenContributionConsentContextChanges() external {
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2Candidate adapter = _adapter(_mock(publicValues));

        assertTrue(_verify(adapter, PROOF, publicValues, context) != bytes32(0));

        context.contributionSlicesRoot = bytes32(uint256(0x123456));
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.proposalNonce++;
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.validAfter++;
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);
    }

    function test_rejects_wrong_roots_count_total_length_and_proof() external {
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2MockVerifier verifier = _mock(publicValues);
        BucketAdmissionV2Candidate adapter = _adapter(verifier);
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));

        context.entitlementTableRoot = bytes32(uint256(0x9911));
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueMismatch.selector,
                uint8(7),
                bytes32(uint256(0x9911)),
                values.entitlementTableRoot
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.beneficiaryMapRoot = bytes32(uint256(0xbbbb));
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueMismatch.selector,
                uint8(6),
                bytes32(uint256(0xbbbb)),
                values.beneficiaryMapRoot
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.entitlementCount = 3;
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueAmountMismatch.selector, uint8(9), uint256(3), uint256(2)
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.activatedTotal = 8;
        context.exactEntitlementSum = 8;
        context.lockedTotal = 8;
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueAmountMismatch.selector, uint8(10), uint256(8), uint256(7)
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.minimumProofMode = 1;
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueMismatch.selector,
                uint8(11),
                0x50ac7c3985c2c85c916445931c4127f7968cfe21d311aedd37f4f4b8e6df95f1,
                values.executionContextRoot
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        values.minimumProofMode = 1;
        publicValues = abi.encode(values);
        verifier = _mock(publicValues);
        adapter = _adapter(verifier);
        context = _context(address(0x4444444444444444444444444444444444444444));
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.PublicValueAmountMismatch.selector, uint8(12), uint256(0), uint256(1)
            )
        );
        _verify(adapter, PROOF, publicValues, context);

        values = _values();
        publicValues = abi.encode(values);
        verifier = _mock(publicValues);
        adapter = _adapter(verifier);
        context = _context(address(0x4444444444444444444444444444444444444444));
        vm.expectRevert(
            abi.encodeWithSelector(BucketAdmissionV2Candidate.InvalidPublicValuesLength.selector, uint256(415))
        );
        _verify(adapter, PROOF, new bytes(415), context);

        vm.expectRevert("wrong proof");
        _verify(adapter, hex"deadbeef", publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.admissionProfileId = bytes32(uint256(0xbeef));
        vm.expectRevert(BucketAdmissionV2Candidate.InvalidProposalContext.selector);
        _verify(adapter, PROOF, publicValues, context);
    }

    function test_refuses_unpinned_verifier_codehash() external {
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2MockVerifier verifier = _mock(publicValues);
        vm.expectRevert(
            abi.encodeWithSelector(
                BucketAdmissionV2Candidate.VerifierCodeHashMismatch.selector,
                bytes32(uint256(1)),
                address(verifier).codehash
            )
        );
        new BucketAdmissionV2Candidate(ISP1Verifier(address(verifier)), bytes32(uint256(1)), VKEY, ELF);
    }

    function test_binds_required_proof_mode_into_admission_context() external {
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        values.minimumProofMode = 1;
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2MockVerifier verifier = _mock(publicValues);
        BucketAdmissionV2Candidate adapter = _adapter(verifier);
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));
        context.minimumProofMode = 1;
        values.executionContextRoot = 0x50ac7c3985c2c85c916445931c4127f7968cfe21d311aedd37f4f4b8e6df95f1;
        values.proposalContextRoot = _contextRoot(context);
        publicValues = abi.encode(values);
        verifier = _mock(publicValues);
        adapter = _adapter(verifier);

        bytes32 digest = _verify(adapter, PROOF, publicValues, context);
        assertTrue(digest != bytes32(0));
    }

    function test_rejects_execution_domain_substitution() external {
        BucketAdmissionV2Candidate.PublicValues memory values = _values();
        bytes memory publicValues = abi.encode(values);
        BucketAdmissionV2Candidate adapter = _adapter(_mock(publicValues));
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));

        context.settlement = address(0x7777777777777777777777777777777777777777);
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.token = address(0x8888888888888888888888888888888888888888);
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);

        context = _context(address(0x4444444444444444444444444444444444444444));
        context.operationId = bytes32(uint256(0x1234));
        vm.expectRevert();
        _verify(adapter, PROOF, publicValues, context);
    }

    function _verify(
        BucketAdmissionV2Candidate adapter,
        bytes memory proof,
        bytes memory publicValues,
        BucketAdmissionV2Candidate.ProposalContext memory context
    ) private returns (bytes32 digest) {
        vm.prank(context.controller);
        digest = adapter.verifyAdmission(proof, publicValues, context);
    }

    function _adapter(BucketAdmissionV2MockVerifier verifier) private returns (BucketAdmissionV2Candidate) {
        return new BucketAdmissionV2Candidate(ISP1Verifier(address(verifier)), address(verifier).codehash, VKEY, ELF);
    }

    function _mock(bytes memory publicValues) private returns (BucketAdmissionV2MockVerifier) {
        return new BucketAdmissionV2MockVerifier(VKEY, keccak256(PROOF), keccak256(publicValues));
    }

    function _values() private pure returns (BucketAdmissionV2Candidate.PublicValues memory) {
        BucketAdmissionV2Candidate.ProposalContext memory context =
            _context(address(0x4444444444444444444444444444444444444444));
        return BucketAdmissionV2Candidate.PublicValues({
            fairnessSpecRoot: 0xe0650cf27f9ba13f2c1799ad0ee09ba79214edd1b80a625b5e63f75a7bc5c7f4,
            conformanceCorpusRoot: 0xa6d723b27f154d6981cc41a7837ef7a9278ed3265eb98e4a480871845c5b97c1,
            exactVerificationInputRoot: 0x729afe8dd457a0fb64d988a995c1174038fd624602fe2881c1dd4c7c55b8e23b,
            allocatorRequestRoot: 0x73570a92e4c4a72d519a2a6e4eaf409e9dfe7c8d083432973abe84acf0e6bd3f,
            allocatorResultRoot: 0xc97dccdaa3c38b7346801b9b99c73dbb1db173c121d00c11c46cf1283f6e2b2b,
            economicAllocationRoot: 0x2770b397469b2c086295bee2d1adaf5873f0ccfa6d15518cb70ae51070b556eb,
            beneficiaryMapRoot: 0x954cab61ac549bf8b9ef23ccc94fa9130f5b5b49729c64b8170a290b5f29a4cb,
            entitlementTableRoot: 0xc06d142f4ccae6f040424fb9d6039b77022270c760c5b9249657e290f7dd2536,
            allocationClaimRoot: 0xe885b6004ea2758c0cce0c38b4173b0265bb0cae3781ed4e5f42669b7237b228,
            entitlementCount: 2,
            exactTotal: 7,
            executionContextRoot: 0x2220ce77777e284750e32ce60416eaba391752b8e8df2500cd04b2c21c975073,
            minimumProofMode: 0,
            proposalContextRoot: _contextRoot(context)
        });
    }

    function _contextRoot(BucketAdmissionV2Candidate.ProposalContext memory context) private pure returns (bytes32) {
        return keccak256(abi.encode(keccak256("prf/bucket-admission-proposal-context.candidate.v3"), context));
    }

    function _context(address controller)
        private
        pure
        returns (BucketAdmissionV2Candidate.ProposalContext memory context)
    {
        context = BucketAdmissionV2Candidate.ProposalContext({
            chainId: 31337,
            controller: controller,
            settlement: address(0x5555555555555555555555555555555555555555),
            operationId: 0x1111111111111111111111111111111111111111111111111111111111111111,
            reservePolicyRoot: bytes32(uint256(0x2)),
            chainInstanceRoot: 0x3333333333333333333333333333333333333333333333333333333333333333,
            token: address(0x6666666666666666666666666666666666666666),
            sourceAssetIdHash: keccak256("eip155:31337/erc20:0x6666666666666666666666666666666666666666"),
            baseUnitScale: 6,
            economicProfileId: keccak256("bucket-economic.candidate.v1"),
            allocatorPolicyId: keccak256("portable-pro-rata-allocation.v1"),
            entitlementProfileId: keccak256("deployment-scoped-claim-v2.candidate.v2"),
            admissionProfileId: keccak256("bucket-admission.candidate.v7"),
            deploymentProfileId: keccak256("bucket-execution.candidate.v1"),
            deploymentId: 0x2222222222222222222222222222222222222222222222222222222222222222,
            allocationId: keccak256("bucket-projection-v1"),
            policyProfile: 0x1eee74b6e0eb61d2f7b766be3491edd29ce887787d198db66e185c0137875766,
            economicAllocationRoot: 0x2770b397469b2c086295bee2d1adaf5873f0ccfa6d15518cb70ae51070b556eb,
            exactVerificationInputRoot: 0x729afe8dd457a0fb64d988a995c1174038fd624602fe2881c1dd4c7c55b8e23b,
            allocatorRequestRoot: 0x73570a92e4c4a72d519a2a6e4eaf409e9dfe7c8d083432973abe84acf0e6bd3f,
            allocatorResultRoot: 0xc97dccdaa3c38b7346801b9b99c73dbb1db173c121d00c11c46cf1283f6e2b2b,
            beneficiaryMapRoot: 0x954cab61ac549bf8b9ef23ccc94fa9130f5b5b49729c64b8170a290b5f29a4cb,
            entitlementTableRoot: 0xc06d142f4ccae6f040424fb9d6039b77022270c760c5b9249657e290f7dd2536,
            allocationClaimRoot: 0xe885b6004ea2758c0cce0c38b4173b0265bb0cae3781ed4e5f42669b7237b228,
            entitlementCount: 2,
            exactEntitlementSum: 7,
            activatedTotal: 7,
            minimumProofMode: 0,
            contributionSlicesRoot: bytes32(uint256(0xb)),
            contributionCount: 1,
            lockCount: 1,
            lockedTotal: 7,
            consentPolicyId: bytes32(uint256(0xc)),
            activationProofPolicyId: bytes32(uint256(0xd)),
            proposalNonce: 1,
            validAfter: 1,
            expiresAt: 100,
            maximumLockDuration: 100
        });
    }
}
