// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

import {Script, console2} from "forge-std/Script.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PrfSourceBoundEntitlementVerifierAdapterV1} from "../src/verification/adapters/PrfSourceBoundEntitlementVerifierAdapterV1.sol";
import {ProductionProRataAllocatorV2} from "../src/applications/pro-rata/ProductionProRataAllocatorV2.sol";
import {OnchainShortfallReserveV2} from "../src/applications/shortfall/OnchainShortfallReserveV2.sol";
import {SourceBoundProRataControllerV2} from "../src/applications/shortfall/SourceBoundProRataControllerV2.sol";
import {SourceBoundEntitlementV1Commitments} from "../src/verification/SourceBoundEntitlementV1Commitments.sol";

/// @notice Prepares one operation and reserve snapshot on the already deployed
///         C1 bounded configuration. This script deploys no protocol contracts.
contract PrepareBoundedConfigurationW6 is Script {
    function run() external {
        require(block.chainid == 31337, "W6 local chain only");
        uint256 key = vm.envUint("PRIVATE_KEY");
        bytes32 operationId = vm.envBytes32("W6_OPERATION_ID");
        address token = vm.envAddress("W6_TOKEN");
        address reserve = vm.envAddress("W6_RESERVE");
        address allocator = vm.envAddress("W6_ALLOCATOR");
        address preparedAddress = vm.envAddress("W6_PREPARED_CONTROLLER");
        address adapterAddress = vm.envAddress("W6_SOURCE_ADAPTER");
        bytes32 configurationRoot = vm.envBytes32("W6_CONFIGURATION_ROOT");
        bytes32 policyRoot = vm.envBytes32("W6_POLICY_ROOT");
        bytes32 verifierId = vm.envBytes32("W6_VERIFIER_ID");
        address residualRecipient = vm.envAddress("W6_RESIDUAL_RECIPIENT");

        require(operationId != bytes32(0) && configurationRoot != bytes32(0), "W6 invalid identity");
        address initiator = vm.addr(key);
        PrfSourceBoundEntitlementVerifierAdapterV1 adapter =
            PrfSourceBoundEntitlementVerifierAdapterV1(adapterAddress);
        SourceBoundEntitlementV1Commitments.PreparedOperation memory operation;
        operation.operationId = operationId;
        operation.initiator = initiator;
        operation.chainId = uint128(block.chainid);
        operation.reserve = reserve;
        operation.token = token;
        operation.allocator = allocator;
        operation.configurationRoot = configurationRoot;
        operation.configurationEpoch = 1;
        operation.sourceVerifierId = verifierId;
        operation.executionVerifierId = verifierId;
        operation.sourceProgramVKey = adapter.programVKey();
        operation.sourceProgramElfSha256 = adapter.programElfSha256();
        operation.sourceStatementSchema = adapter.statementSchemaVersion();
        operation.sourcePublicValuesSchema = adapter.publicValuesSchema();
        operation.executionStatementSchema = adapter.statementSchemaVersion();
        operation.executionPublicValuesSchema = adapter.publicValuesSchema();
        operation.policyRoot = policyRoot;
        operation.beneficiaryProfile = SourceBoundEntitlementV1Commitments.BeneficiaryProfile.SmartAccountV1;
        operation.residualRecipient = residualRecipient;

        vm.startBroadcast(key);
        bytes32 preparedRoot = SourceBoundProRataControllerV2(preparedAddress)
            .prepareEntitlementOperation(operation);
        require(IERC20(token).approve(reserve, 80), "W6 token approval failed");
        OnchainShortfallReserveV2(reserve).deposit(80);
        OnchainShortfallReserveV2(reserve).reserveForOtherObligation(
            keccak256("prf-bounded-demo-unrelated-reservation-v1"), 10, block.timestamp + 1 days
        );
        vm.stopBroadcast();

        OnchainShortfallReserveV2.EconomicState memory state =
            OnchainShortfallReserveV2(reserve).economicState(preparedRoot);
        require(
            state.grossBalance == 80 && state.reservedBefore == 10 && state.protectedAmount == 0
                && state.availableAmount == 70,
            "W6 reserve state"
        );
        console2.log("W6_OPERATION_ID", vm.toString(operationId));
        console2.log("W6_PREPARED_OPERATION_ROOT", vm.toString(preparedRoot));
        console2.log("W6_RESERVE_STATE_COMMITMENT", vm.toString(state.commitment));
        console2.log("W6_RESERVE_GROSS", state.grossBalance);
        console2.log("W6_RESERVE_PROTECTED", state.protectedAmount);
        console2.log("W6_RESERVE_RESERVED", state.reservedBefore);
        console2.log("W6_RESERVE_AVAILABLE", state.availableAmount);
    }
}
