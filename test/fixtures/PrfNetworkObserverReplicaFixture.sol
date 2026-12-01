// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.33;

/// @dev Minimal event source for the local two-Anvil observer reproduction.
contract PrfNetworkObserverReplicaFixture {
    event ObservationPublished(uint64 indexed sequence, bytes32 payload);

    function publish(uint64 sequence, bytes32 payload) external {
        emit ObservationPublished(sequence, payload);
    }
}
