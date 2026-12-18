"""AWS Cedar Policy Engine integration (`cedarpy`) for KambalOps operational guardrails.

Evaluates real `.cedar` policies (`infra/cedar/kambalops.cedar`) in sub-millisecond time
to protect emergency cold-wave reserves, prevent hoarding, and enforce KYC verification.
"""

from __future__ import annotations

import time
from pathlib import Path

from cedarpy import Decision, PolicySet, is_authorized

from app.aws_clients import aws_runtime
from app.config import settings
from app.models import Bundle, CedarDecisionTrace, ClaimRecord, Volunteer


class CedarPolicyEngine:
    """Loads and evaluates KambalOps AWS Cedar policies via `cedarpy`."""

    def __init__(self, policy_path: Path | None = None) -> None:
        self._policy_path = policy_path or settings.cedar_policy_path
        self._raw_policy = self._policy_path.read_text(encoding="utf-8")
        self._policy_set = PolicySet.from_str(self._raw_policy)

    @property
    def policy_source(self) -> str:
        return self._raw_policy

    def _extract_policy_ids(self, result) -> list[str]:
        reasons = list(result.diagnostics.reasons or [])
        id_map = getattr(result.diagnostics, "id_annotations_by_reason", None) or {}
        mapped = [id_map.get(r, r) for r in reasons]
        return mapped

    def authorize_claim_bundle(
        self,
        volunteer: Volunteer,
        bundle: Bundle,
        requested_qty: int,
        active_claims: int | None = None,
        ambient_temp_c: int = 5,
    ) -> CedarDecisionTrace:
        t0 = time.perf_counter()
        eff_active = volunteer.active_claims if active_claims is None else active_claims

        request = {
            "principal": {"type": "Volunteer", "id": volunteer.volunteer_id},
            "action": {"type": "Action", "id": "claimBundle"},
            "resource": {"type": "Bundle", "id": bundle.bundle_id},
            "context": {
                "requested_qty": int(requested_qty),
                "active_claims": int(eff_active),
                "ambient_temp_c": int(ambient_temp_c),
            },
        }
        entities = [
            {
                "uid": {"type": "Volunteer", "id": volunteer.volunteer_id},
                "parents": [],
                "attrs": {
                    "name": volunteer.name,
                    "role": volunteer.role,
                    "verified": volunteer.verified,
                    "vehicle_capacity": int(volunteer.vehicle_capacity),
                    "zone": volunteer.zone,
                },
            },
            {
                "uid": {"type": "Bundle", "id": bundle.bundle_id},
                "parents": [],
                "attrs": {
                    "hub_id": bundle.hub_id,
                    "tier": bundle.tier,
                    "item_type": bundle.item_type,
                    "available_qty": int(bundle.available_qty),
                },
            },
        ]

        res = is_authorized(request=request, policies=self._policy_set, entities=entities)
        latency = (time.perf_counter() - t0) * 1000
        allowed = res.decision == Decision.Allow
        policy_ids = self._extract_policy_ids(res)
        errors = [str(e) for e in (res.diagnostics.errors or [])]

        if allowed:
            explanation = (
                f"ALLOWED by Cedar policy {', '.join(policy_ids) or 'permit'}: "
                f"{volunteer.name} ({volunteer.role}) authorized to claim {requested_qty}x "
                f"{bundle.item_type} [{bundle.tier}]."
            )
        else:
            if not volunteer.verified:
                reason_hint = "Volunteer KYC verification is still pending (forbid-unverified-volunteer)."
            elif bundle.tier == "EMERGENCY_RESERVE" and volunteer.role != "NIGHT_CAPTAIN":
                reason_hint = (
                    "EMERGENCY_RESERVE cold-wave bundles require a verified NIGHT_CAPTAIN role "
                    "(forbid-regular-volunteer-emergency-reserve)."
                )
            elif requested_qty > volunteer.vehicle_capacity:
                reason_hint = (
                    f"Requested {requested_qty} units exceeds {volunteer.vehicle_type} capacity "
                    f"of {volunteer.vehicle_capacity} units (forbid-exceeding-vehicle-capacity)."
                )
            elif volunteer.role != "NIGHT_CAPTAIN" and eff_active >= 2:
                reason_hint = (
                    f"Anti-hoarding guardrail triggered: {eff_active} active uncompleted leases "
                    "(max 2 for volunteers; forbid-anti-hoarding-limit)."
                )
            else:
                reason_hint = f"Denied by Cedar policy evaluation ({', '.join(policy_ids) or 'default-deny'})."
            explanation = f"DENIED by AWS Cedar: {reason_hint}"

        trace = CedarDecisionTrace(
            decision="ALLOW" if allowed else "DENY",
            principal=f'Volunteer::"{volunteer.volunteer_id}" ({volunteer.role})',
            action='Action::"claimBundle"',
            resource=f'Bundle::"{bundle.bundle_id}" ({bundle.tier})',
            determining_policies=policy_ids,
            errors=errors,
            explanation=explanation,
            latency_ms=round(latency, 3),
        )

        aws_runtime.telemetry.record(
            service="AWS Cedar",
            operation="IsAuthorized(claimBundle)",
            status="SUCCESS" if allowed else "DENIED",
            latency_ms=latency,
            summary=f"{trace.decision}: {volunteer.name} -> {bundle.bundle_id} [{', '.join(policy_ids) or 'default-deny'}]",
            details={
                "principal": trace.principal,
                "resource": trace.resource,
                "policies": policy_ids,
                "requestedQty": requested_qty,
                "activeClaims": eff_active,
            },
        )
        return trace

    def authorize_confirm_delivery(self, volunteer: Volunteer, claim: ClaimRecord) -> CedarDecisionTrace:
        t0 = time.perf_counter()
        request = {
            "principal": {"type": "Volunteer", "id": volunteer.volunteer_id},
            "action": {"type": "Action", "id": "confirmDelivery"},
            "resource": {"type": "Claim", "id": claim.claim_id},
            "context": {},
        }
        entities = [
            {
                "uid": {"type": "Volunteer", "id": volunteer.volunteer_id},
                "parents": [],
                "attrs": {
                    "name": volunteer.name,
                    "role": volunteer.role,
                    "verified": volunteer.verified,
                    "vehicle_capacity": int(volunteer.vehicle_capacity),
                    "zone": volunteer.zone,
                },
            },
            {
                "uid": {"type": "Claim", "id": claim.claim_id},
                "parents": [],
                "attrs": {
                    "claimed_by": {"__entity": {"type": "Volunteer", "id": claim.volunteer_id}},
                    "status": claim.status,
                },
            },
        ]
        res = is_authorized(request=request, policies=self._policy_set, entities=entities)
        latency = (time.perf_counter() - t0) * 1000
        allowed = res.decision == Decision.Allow
        policy_ids = self._extract_policy_ids(res)
        trace = CedarDecisionTrace(
            decision="ALLOW" if allowed else "DENY",
            principal=f'Volunteer::"{volunteer.volunteer_id}" ({volunteer.role})',
            action='Action::"confirmDelivery"',
            resource=f'Claim::"{claim.claim_id}"',
            determining_policies=policy_ids,
            errors=[str(e) for e in (res.diagnostics.errors or [])],
            explanation=(
                f"ALLOWED by {', '.join(policy_ids)}"
                if allowed
                else "DENIED: Only the assigned volunteer or a verified Night Captain can confirm delivery."
            ),
            latency_ms=round(latency, 3),
        )
        aws_runtime.telemetry.record(
            service="AWS Cedar",
            operation="IsAuthorized(confirmDelivery)",
            status="SUCCESS" if allowed else "DENIED",
            latency_ms=latency,
            summary=f"{trace.decision}: {volunteer.name} confirming {claim.claim_id}",
            details={"policies": policy_ids},
        )
        return trace

    def authorize_reroute(self, actor_id: str, actor_role: str, claim: ClaimRecord) -> CedarDecisionTrace:
        t0 = time.perf_counter()
        request = {
            "principal": {"type": "Volunteer", "id": actor_id},
            "action": {"type": "Action", "id": "rerouteDispatch"},
            "resource": {"type": "Claim", "id": claim.claim_id},
            "context": {},
        }
        entities = [
            {
                "uid": {"type": "Volunteer", "id": actor_id},
                "parents": [],
                "attrs": {
                    "name": actor_id,
                    "role": actor_role,
                    "verified": True,
                    "vehicle_capacity": 100,
                    "zone": "ALL",
                },
            },
            {
                "uid": {"type": "Claim", "id": claim.claim_id},
                "parents": [],
                "attrs": {
                    "claimed_by": {"__entity": {"type": "Volunteer", "id": claim.volunteer_id}},
                    "status": claim.status,
                },
            },
        ]
        res = is_authorized(request=request, policies=self._policy_set, entities=entities)
        latency = (time.perf_counter() - t0) * 1000
        allowed = res.decision == Decision.Allow
        policy_ids = self._extract_policy_ids(res)
        trace = CedarDecisionTrace(
            decision="ALLOW" if allowed else "DENY",
            principal=f'Volunteer::"{actor_id}" ({actor_role})',
            action='Action::"rerouteDispatch"',
            resource=f'Claim::"{claim.claim_id}"',
            determining_policies=policy_ids,
            errors=[str(e) for e in (res.diagnostics.errors or [])],
            explanation=(
                f"ALLOWED by {', '.join(policy_ids)}: {actor_role} permitted to issue mid-route reroute."
                if allowed
                else "DENIED: Only STRANDS_AGENT or NIGHT_CAPTAIN can reroute an active dispatch."
            ),
            latency_ms=round(latency, 3),
        )
        aws_runtime.telemetry.record(
            service="AWS Cedar",
            operation="IsAuthorized(rerouteDispatch)",
            status="SUCCESS" if allowed else "DENIED",
            latency_ms=latency,
            summary=f"{trace.decision}: {actor_id} rerouting {claim.claim_id} [{', '.join(policy_ids)}]",
            details={"policies": policy_ids},
        )
        return trace


cedar_engine = CedarPolicyEngine()
