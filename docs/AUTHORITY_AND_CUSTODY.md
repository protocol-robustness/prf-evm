# Authority and custody

This repository contains PRF/SEW control-plane contracts and separate application contracts. Read each deployed composition independently: no single “user-controlled” property applies to every component.

## Who can do what

| Actor | Implemented authority |
|---|---|
| SEW Governor + Timelock | Authorizes configuration transitions and verifier registry changes. There is no parallel PRF administrator. |
| Allocator operation authority / bound reserve | Creates and funds operations; controls cancellation/refund while the operation remains in its refundable state; activates entitlements where the integration delegates that action to it. Authority binding and exact call paths vary by allocator version and reserve integration. |
| Beneficiary | Can submit an entitlement claim after activation. A valid claim pays only the committed beneficiary and amount, subject to proof-mode and state checks. |
| PRF proof verifier/admission | Checks the encoded statement and verifier/configuration facts it is designed to check. It does not choose an allocation or establish its completeness, fairness, or authorization. |

The allocator holds ERC-20 tokens. Calling it “non-custodial” without explaining authority and recovery would be misleading. Funding is authority-controlled, not an unrestricted depositor withdrawal facility.

## Activation and refunds

For the `ProductionProRataAllocatorV2` entitlement path, an authority can cancel/refund funded capital while it remains in the funded state. Activation changes the operation into entitlement settlement; the contract exposes no ordinary refund or generic rescue path after that transition. Claims are full withdrawals, not partial redemptions.

A signed activation proposal does not itself change this allocator's state or disable its implemented refund path. A policy that makes signing the proposal the withdrawal cutoff belongs to a proposed reserve lifecycle unless the deployed contracts explicitly enforce it. Check the exact reserve/controller composition and version before relying on a cutoff.

## What the contracts establish

On-chain checks can enforce committed roots, proof validity under the configured verifier, entitlement membership, one-time claim consumption, exact token balance deltas, and state transitions. They cannot by themselves establish that off-chain inputs were complete or that an allocation was authorized under a real-world policy. Those claims depend on external evidence, admission rules, governance decisions, and operational review.

Other operational limits include live proof-mode source availability during withdrawals, permanent authority selection, incompatible token behavior being rejected, public transaction data, no partial withdrawals, and possible loss of tokens sent directly to a contract outside its funding flow.
