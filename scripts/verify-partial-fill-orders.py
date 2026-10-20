#!/usr/bin/env python3
"""Validate retained local Foundry evidence for partial-fill claim permutations."""

import argparse
import hashlib
import json
import re
from pathlib import Path


ORDERS = ("ABC", "ACB", "BAC", "BCA", "CAB", "CBA")
RECIPIENTS = {
    "A": "0x1111111111111111111111111111111111111111",
    "B": "0x2222222222222222222222222222222222222222",
    "C": "0x3333333333333333333333333333333333333333",
}
AMOUNTS = {"A": 35, "B": 21, "C": 14}


def marker_objects(log, marker):
    pattern = re.compile(r"^\s*" + re.escape(marker) + r" (\{.*\}|\[.*\])\s*$", re.M)
    return [json.loads(match.group(1)) for match in pattern.finditer(log)]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("log", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--source-revision", required=True)
    parser.add_argument("--source-sha256", required=True)
    args = parser.parse_args()
    log = args.log.read_text()
    require("Suite result: ok. 11 passed; 0 failed; 0 skipped" in log, "expected all 11 focused tests to pass")

    steps = marker_objects(log, "PARTIAL_FILL_ORDER_STEP_JSON")
    summaries = marker_objects(log, "PARTIAL_FILL_ORDER_JSON")
    transfer_sets = marker_objects(log, "PARTIAL_FILL_ORDER_TRANSFERS_JSON")
    funding_records = marker_objects(log, "PARTIAL_FILL_V3_FUNDING_JSON")
    identities = marker_objects(log, "PARTIAL_FILL_V3_IDENTITY_JSON")
    require(len(steps) == 21, "expected 18 permutation and 3 adversarial step projections")
    require(len(summaries) == 6, "expected six permutation summaries")
    require(len(transfer_sets) == 7, "expected transfer projections for six orders and the adversarial order")
    require(funding_records and identities, "missing source-bound funding/identity observations")
    funding = funding_records[0]
    allocator_address = identities[0]["allocator"].lower()
    reserve_address = identities[0]["reserve"].lower()
    require(funding["sponsorTransferObserved"] is True and funding["observedTransferAmount"] == 80, "sponsor funding transfer not observed")
    require(funding["protectedCapital"] == 10 and funding["availableCapital"] == 70, "fixture reserve split mismatch")

    orders = []
    terminal_roots = set()
    execution_ids = set()
    for i, order in enumerate(ORDERS):
        summary = summaries[i]
        require(summary["order"] == order, "permutation summaries out of expected order")
        identity = summary["executionIdentity"].lower()
        require(identity not in execution_ids, "duplicate execution identity")
        execution_ids.add(identity)
        terminal_roots.add(summary["terminalProjectionRoot"].lower())
        order_steps = steps[i * 3 : i * 3 + 3]
        amounts = {"A": 0, "B": 0, "C": 0}
        for step_index, (step, beneficiary) in enumerate(zip(order_steps, order), 1):
            require(step["executionIdentity"].lower() == identity, "step has wrong execution identity")
            require(step["step"] == step_index and step["claim"] == beneficiary, "wrong claim order")
            amounts[beneficiary] = AMOUNTS[beneficiary]
            require(step["reserveBalance"] == 10, "restricted reserve changed before refund")
            require(step["allocatorBalance"] == 70 - sum(amounts.values()), "allocator custody mismatch")
            require(step["aliceBalance"] == amounts["A"], "Alice intermediate balance mismatch")
            require(step["bobBalance"] == amounts["B"], "Bob intermediate balance mismatch")
            require(step["carolBalance"] == amounts["C"], "Carol intermediate balance mismatch")
            require(step["claimedAmount"] + step["outstandingLiability"] == 70, "liability mismatch")
        require(summary["claimedAmount"] == 70 and summary["claimedCount"] == 3, "claim totals mismatch")
        require(summary["outstandingLiability"] == 0, "terminal liability remains")
        require(summary["reserveBalance"] == 0 and summary["allocatorBalance"] == 0, "terminal custody mismatch")
        transfers = transfer_sets[i]
        require(len(transfers) == 4, "expected three claims and one protected refund transfer")
        claim_transfers = [(x["to"].lower(), x["amount"]) for x in transfers[:3]]
        require(claim_transfers == [(RECIPIENTS[c].lower(), AMOUNTS[c]) for c in order], "claim transfer sequence/recipient mismatch")
        require(all(x["from"].lower() == allocator_address for x in transfers[:3]), "claim transfer did not originate at allocator")
        require(transfers[3]["to"].lower() == RECIPIENTS["C"].lower() and transfers[3]["amount"] == 10, "restricted refund mismatch")
        require(transfers[3]["from"].lower() == reserve_address, "restricted refund did not originate at reserve")
        orders.append({
            "order": order,
            "executionIdentity": summary["executionIdentity"],
            "terminalProjectionRoot": summary["terminalProjectionRoot"],
            "claimTransfers": claim_transfers,
            "restrictedRefund": {"recipient": transfers[3]["to"], "amount": transfers[3]["amount"]},
            "intermediateStates": order_steps,
        })
    require(len(terminal_roots) == 1, "permutations do not converge to one normalized terminal projection")

    adversarial_steps = steps[18:]
    adversarial = marker_objects(log, "PARTIAL_FILL_ADVERSARIAL_JSON")
    terminals = marker_objects(log, "PARTIAL_FILL_ADVERSARIAL_TERMINAL_JSON")
    require(len(adversarial) == 1 and adversarial[0]["stateUnchanged"] is True, "failed transfer did not preserve state")
    require(adversarial[0]["reason"] == "controlled transfer rejection", "unexpected transfer failure reason")
    require(len(terminals) == 1, "missing failed-transfer terminal projection")
    adversarial_identity = terminals[0]["executionIdentity"].lower()
    require(adversarial_identity not in execution_ids, "adversarial sequence identity collides with successful orders")
    require([s["claim"] for s in adversarial_steps] == ["B", "C", "A"], "adversarial retry order mismatch")
    running = {"A": 0, "B": 0, "C": 0}
    for step_index, (step, claimant) in enumerate(zip(adversarial_steps, "BCA"), 1):
        running[claimant] = AMOUNTS[claimant]
        require(step["executionIdentity"].lower() == adversarial_identity, "adversarial step identity mismatch")
        require(step["step"] == step_index and step["reserveBalance"] == 10, "adversarial step metadata mismatch")
        require(step["allocatorBalance"] == 70 - sum(running.values()), "adversarial allocator custody mismatch")
        require(step["aliceBalance"] == running["A"] and step["bobBalance"] == running["B"] and step["carolBalance"] == running["C"], "adversarial recipient balances mismatch")
        require(step["claimedAmount"] + step["outstandingLiability"] == 70, "adversarial liability mismatch")
    require(terminals[0]["terminalProjectionRoot"].lower() in terminal_roots, "adversarial sequence has different terminal economics")
    adversarial_transfers = transfer_sets[6]
    require(len(adversarial_transfers) == 4, "failed transfer leaked a transfer event or successful transfer missing")
    require([(x["to"].lower(), x["amount"]) for x in adversarial_transfers[:3]] == [
        (RECIPIENTS[c].lower(), AMOUNTS[c]) for c in "BCA"
    ], "adversarial successful transfers mismatch")
    require(all(x["from"].lower() == allocator_address for x in adversarial_transfers[:3]), "adversarial claims did not originate at allocator")
    require(adversarial_transfers[3]["to"].lower() == RECIPIENTS["C"].lower() and adversarial_transfers[3]["amount"] == 10, "adversarial refund mismatch")
    require(adversarial_transfers[3]["from"].lower() == reserve_address, "adversarial refund did not originate at reserve")

    negatives = marker_objects(log, "PARTIAL_FILL_NEGATIVE_JSON")
    negative_cases = {item["case"]: item for item in negatives}
    for case, reason in {
        "same-entitlement-second-caller": "EntitlementAlreadyConsumed(index=0)",
        "cross-entitlement-reentrancy": "Reentrant()",
        "recipient-substitution": "InvalidTableProof()",
        "unauthorized-finalization": "unauthorized operator",
        "finalize-before-first-claim": "OperationNotClosed()",
        "finalize-with-unclaimed-entitlement": "OperationNotClosed()",
        "finalize-replay": "InvalidState(Finalized)",
    }.items():
        require(case in negative_cases and negative_cases[case].get("revert") == reason, "missing/wrong negative result for " + case)
        require(negative_cases[case].get("stateUnchanged") or negative_cases[case].get("stateUnchangedForTarget"), "negative case changed protected state")

    result = {
        "schema": "prf-evm.partial-fill-v3-parallel-claims.v1",
        "status": "PASS",
        "sourceRevision": args.source_revision,
        "sourceTestSha256": args.source_sha256,
        "rawLogSha256": sha256(args.log),
        "permutationMatrix": orders,
        "normalizedTerminalProjectionRoot": next(iter(terminal_roots)),
        "accountingReconciliation": {
            "initialFunding": {"observed": funding["observedTransferAmount"], "restricted": funding["protectedCapital"], "available": funding["availableCapital"], "holds": funding["observedTransferAmount"] == funding["protectedCapital"] + funding["availableCapital"]},
            "successfulOrderCount": len(orders),
            "allObservedClaimTransfersFromAllocator": True,
            "allOrdersRefund10FromReserveToRecordedCarol": True,
            "custodyAndLiabilityCheckedAfterEveryClaim": True,
            "adversarialFailedTransferProducedNoTransferAndPreservedState": True,
            "adversarialIntermediateStates": adversarial_steps,
            "adversarialTransferSequence": adversarial_transfers,
            "journalScope": "derived from Foundry getter snapshots and token Transfer events; not double-entry accounting or separately mined receipt data",
        },
        "adversarialSequence": {
            "order": "failed-A-then-BCA",
            "executionIdentity": terminals[0]["executionIdentity"],
            "terminalProjectionRoot": terminals[0]["terminalProjectionRoot"],
            "successfulTransfers": adversarial_transfers,
        },
        "negativeOutcomes": negatives,
        "focusedTests": 11,
        "limitations": [
            "Foundry call histories are not separately mined transactions or same-block receipts",
            "No Anvil claim-submission harness exists for this controlled fixture",
            "Three-entitlement fixture on local chain ID 31337 only",
        ],
    }
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    journal = {
        "schema": "eae.partial-fill.v3-observed-accounting-journal.v1",
        "scope": "Order-specific local Foundry state and ERC-20 Transfer event projection for six claim permutations and one failed-transfer/retry history.",
        "journal_kind": "derived_event_projection_not_double_entry",
        "source_revision": args.source_revision,
        "source_test_sha256": args.source_sha256,
        "ordering": "Foundry call order; these entries are not separate mined transaction receipts.",
        "initial_funding": {
            "observed_transfer": funding["observedTransferAmount"],
            "restricted_capital": funding["protectedCapital"],
            "available_capital": funding["availableCapital"],
            "reconciliation_holds": funding["observedTransferAmount"] == funding["protectedCapital"] + funding["availableCapital"],
        },
        "successful_orders": [
            {
                "execution_identity": order["executionIdentity"],
                "claim_order": order["order"],
                "state_observations": order["intermediateStates"],
                "observed_claim_transfers": order["claimTransfers"],
                "restricted_refund": order["restrictedRefund"],
                "terminal_projection_root": order["terminalProjectionRoot"],
                "custody_and_liability_reconcile_each_step": True,
            }
            for order in orders
        ],
        "adversarial_order": {
            "execution_identity": terminals[0]["executionIdentity"],
            "rejected_transfer": {"reason": adversarial[0]["reason"], "state_unchanged": adversarial[0]["stateUnchanged"], "transfer_event_emitted": False},
            "state_observations": adversarial_steps,
            "observed_successful_transfers": adversarial_transfers,
            "terminal_projection_root": terminals[0]["terminalProjectionRoot"],
        },
        "reconciliation": {
            "initial_custody": "80 = 10 restricted reserve + 70 available allocation",
            "permutation_count": len(orders),
            "same_normalized_terminal_projection": len(terminal_roots) == 1,
            "beneficiary_transfers": {"Alice": 35, "Bob": 21, "Carol": 14},
            "funded_liability": "70 claimed + 0 outstanding",
            "restricted_refund": "10 transferred by reserve to fixture-bound Carol after allocator closure",
            "adversarial_sequence_converges": terminals[0]["terminalProjectionRoot"].lower() in terminal_roots,
        },
        "limitations": result["limitations"],
    }
    journal_path = args.output.with_name("accounting-journal.json")
    journal_path.write_text(json.dumps(journal, indent=2) + "\n")
    print(json.dumps({"status": "PASS", "orders": ORDERS, "terminalProjectionRoot": result["normalizedTerminalProjectionRoot"], "output": str(args.output)}, indent=2))


if __name__ == "__main__":
    main()
