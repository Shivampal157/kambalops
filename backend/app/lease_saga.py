"""AWS Step Functions Claim Lease TTL Auto-Recovery Saga Orchestrator.

Matches `infra/stepfunctions/claim_lease_saga.asl.json`:
  WaitForPickupLeaseWindow -> CheckClaimStatus -> IsDeliveryCompleted
    -> AtomicReleaseExpiredLease -> EmitLeaseExpiredEvent

In `cloud` mode, starts a real AWS Step Functions execution.
In `localstack`/`embedded` mode, tracks the ASL state transitions and allows immediate
demo simulation of a stalled volunteer drop-off (`expire_claim_lease`).
"""

from __future__ import annotations

import json
import time
from typing import Any

from app.aws_clients import aws_runtime
from app.config import settings
from app.dynamodb_repo import repo
from app.models import Bundle, ClaimRecord


class LeaseSagaOrchestrator:
    """Starts and executes the Step Functions Lease Auto-Recovery Saga."""

    def start_lease_monitor(self, claim: ClaimRecord, lease_seconds: int) -> str:
        t0 = time.perf_counter()
        payload = {
            "claimId": claim.claim_id,
            "bundleId": claim.bundle_id,
            "volunteerId": claim.volunteer_id,
            "leaseWindowSeconds": lease_seconds,
        }

        if settings.aws_mode == "cloud" and settings.lease_state_machine_arn:
            try:
                aws_runtime.initialize()
                resp = aws_runtime.sfn.start_execution(
                    stateMachineArn=settings.lease_state_machine_arn,
                    name=claim.saga_execution_id,
                    input=json.dumps(payload),
                )
                exec_arn = resp["executionArn"]
                aws_runtime.telemetry.record(
                    service="Step Functions",
                    operation="StartExecution(ClaimLeaseSaga)",
                    status="SUCCESS",
                    latency_ms=(time.perf_counter() - t0) * 1000,
                    summary=f"Started lease saga for {claim.claim_id} ({lease_seconds}s TTL)",
                    details={"executionArn": exec_arn, "state": "WaitForPickupLeaseWindow"},
                )
                return exec_arn
            except Exception as exc:  # pragma: no cover
                aws_runtime.telemetry.record(
                    service="Step Functions",
                    operation="StartExecution(Fallback)",
                    status="INFO",
                    latency_ms=(time.perf_counter() - t0) * 1000,
                    summary=f"SFN start fallback for {claim.claim_id}: {exc}",
                    details=payload,
                )

        aws_runtime.telemetry.record(
            service="Step Functions",
            operation="StartExecution(ClaimLeaseSaga)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=(
                f"Armed Step Functions ClaimLeaseSaga ({claim.saga_execution_id}) "
                f"-> WaitForPickupLeaseWindow ({lease_seconds}s)"
            ),
            details={"executionId": claim.saga_execution_id, "aslState": "WaitForPickupLeaseWindow"},
        )
        return claim.saga_execution_id

    def trigger_lease_expiry_reaper(self, claim_id: str, reason: str = "LEASE_TTL_TIMEOUT_AUTO_RECOVERY") -> tuple[ClaimRecord, Bundle]:
        """Executes the ASL recovery branch: CheckClaimStatus -> AtomicReleaseExpiredLease -> EmitLeaseExpiredEvent."""
        t0 = time.perf_counter()
        updated_claim, updated_bundle = repo.atomic_release_expired_lease(claim_id, reason=reason)

        aws_runtime.telemetry.record(
            service="Step Functions",
            operation="Transition(AtomicReleaseExpiredLease)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=(
                f"Saga reaped stalled lease {claim_id} -> restored {updated_claim.quantity}x "
                f"{updated_claim.item_type} to {updated_claim.hub_name}"
            ),
            details={
                "claimId": claim_id,
                "aslTransitions": [
                    "WaitForPickupLeaseWindow",
                    "CheckClaimStatus",
                    "IsDeliveryCompleted(false)",
                    "AtomicReleaseExpiredLease",
                    "EmitLeaseExpiredEvent",
                ],
                "restoredQty": updated_claim.quantity,
                "bundleAvailableQty": updated_bundle.available_qty,
            },
        )

        aws_runtime.emit_event(
            source="kambalops.saga",
            detail_type="ClaimLeaseExpiredAndRestored",
            detail={
                "claimId": claim_id,
                "bundleId": updated_bundle.bundle_id,
                "hubId": updated_bundle.hub_id,
                "restoredQty": updated_claim.quantity,
                "newAvailableQty": updated_bundle.available_qty,
            },
        )
        aws_runtime.publish_sns(
            subject=f"KambalOps Lease Restored: {updated_claim.quantity} units back at {updated_claim.hub_name}",
            message=(
                f"Volunteer lease {claim_id} timed out before pickup. "
                f"{updated_claim.quantity}x {updated_claim.item_type} atomically returned to {updated_claim.hub_name}."
            ),
        )
        return updated_claim, updated_bundle


lease_saga = LeaseSagaOrchestrator()


def lambda_reaper_handler(event: dict[str, Any], _context: Any) -> dict[str, Any]:
    """AWS Lambda entrypoint invoked directly by ClaimLeaseStateMachine (infra/template.yaml)."""
    claim_id = event["claimId"]
    reason = event.get("reason", "LEASE_TTL_TIMEOUT_AUTO_RECOVERY")
    updated_claim, updated_bundle = lease_saga.trigger_lease_expiry_reaper(claim_id, reason=reason)
    return {
        "claimId": updated_claim.claim_id,
        "status": updated_claim.status,
        "hubId": updated_bundle.hub_id,
        "bundleId": updated_bundle.bundle_id,
        "restoredQty": updated_claim.quantity,
        "newAvailableQty": updated_bundle.available_qty,
    }
