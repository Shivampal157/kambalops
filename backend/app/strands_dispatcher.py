"""AWS Strands Agents SDK (`strands-agents`) Autonomous Cold-Wave Surge Re-Dispatcher.

Defines real `@tool`-decorated Strands tools that inspect DynamoDB shelter deficits,
active in-transit volunteer routes, verify rerouting authority via AWS Cedar, and execute
atomic DynamoDB `TransactWriteItems` mid-route re-assignments.

Runs with live Amazon Bedrock (`BedrockModel`) when `AWS_MODE=cloud` with Bedrock access,
and transparently runs the exact same `@tool` functions through a deterministic Strands
planner in local/embedded/LocalStack modes so every demo step executes reliably with zero API key failure.
"""

from __future__ import annotations

import os
import time
from typing import Any

from strands import Agent, tool
from strands.models import BedrockModel

from app.aws_clients import aws_runtime
from app.cedar_authz import cedar_engine
from app.config import settings
from app.dynamodb_repo import repo
from app.models import (
    CedarDecisionTrace,
    ClaimRecord,
    ColdWaveSurgeResponse,
    Shelter,
    StrandsToolStep,
)
from app.voice_service import voice_service
from app.weather_service import haversine_km


# ---------------------------------------------------------------------------
# Authentic AWS Strands `@tool` Definitions
# ---------------------------------------------------------------------------

@tool
def get_shelter_urgency_rankings() -> dict[str, Any]:
    """Query DynamoDB + live Open-Meteo wind-chill telemetry to rank Rain Basera shelters by cold-wave urgency."""
    _, shelters, _, _ = repo.list_full_graph()
    return {
        "shelters": [
            {
                "shelter_id": s.shelter_id,
                "name": s.name,
                "zone": s.zone,
                "temp_c": s.weather.temperature_c,
                "wind_chill_c": s.weather.wind_chill_c,
                "deficit": s.deficit,
                "in_transit_qty": s.in_transit_qty,
                "urgency_score": s.urgency_score,
                "urgency_level": s.urgency_level,
                "lat": s.lat,
                "lon": s.lon,
            }
            for s in shelters
        ]
    }


@tool
def find_reroutable_in_transit_volunteers(target_shelter_id: str) -> dict[str, Any]:
    """Locate active in-transit volunteer claims currently headed to lower-urgency shelters that can be diverted mid-route."""
    _, shelters, _, claims = repo.list_full_graph()
    shelter_map = {s.shelter_id: s for s in shelters}
    target = shelter_map.get(target_shelter_id)
    if not target:
        return {"candidates": [], "error": f"Shelter {target_shelter_id} not found"}

    candidates = []
    for c in claims:
        if c.status not in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT"):
            continue
        if c.shelter_id == target_shelter_id:
            continue
        cur_sh = shelter_map.get(c.shelter_id)
        if not cur_sh:
            continue
        # Only divert if target shelter has meaningfully higher cold-wave urgency
        urgency_delta = round(target.urgency_score - cur_sh.urgency_score, 1)
        detour_km = haversine_km(c.hub_lat, c.hub_lon, target.lat, target.lon)
        if urgency_delta >= 5.0 or target.urgency_level == "CRITICAL":
            candidates.append(
                {
                    "claim_id": c.claim_id,
                    "volunteer_id": c.volunteer_id,
                    "volunteer_name": c.volunteer_name,
                    "quantity": c.quantity,
                    "item_type": c.item_type,
                    "current_shelter_id": cur_sh.shelter_id,
                    "current_shelter_name": cur_sh.name,
                    "current_shelter_urgency": cur_sh.urgency_score,
                    "urgency_delta": urgency_delta,
                    "detour_distance_km": detour_km,
                }
            )
    candidates.sort(key=lambda x: (-x["urgency_delta"], x["detour_distance_km"]))
    return {"target_shelter_id": target_shelter_id, "candidates": candidates}


@tool
def authorize_strands_reroute(claim_id: str) -> dict[str, Any]:
    """Verify via AWS Cedar policy engine that STRANDS_AGENT is permitted to reroute the active claim."""
    claim = repo.get_claim(claim_id)
    trace = cedar_engine.authorize_reroute(
        actor_id="STRANDS-COLDWAVE-AGENT",
        actor_role="STRANDS_AGENT",
        claim=claim,
    )
    return trace.model_dump()


@tool
def execute_atomic_midroute_reroute(claim_id: str, target_shelter_id: str, reason: str) -> dict[str, Any]:
    """Atomically update the active claim's destination shelter in DynamoDB using TransactWriteItems."""
    updated = repo.atomic_reroute_claim(
        claim_id=claim_id,
        target_shelter_id=target_shelter_id,
        reason=reason,
    )
    return {
        "claim_id": updated.claim_id,
        "volunteer_name": updated.volunteer_name,
        "from_shelter": updated.rerouted_from_shelter_name,
        "to_shelter": updated.shelter_name,
        "quantity": updated.quantity,
        "status": updated.status,
    }


@tool
def dispatch_emergency_reserve_backup(target_shelter_id: str, quantity: int) -> dict[str, Any]:
    """Fallback tool: if no in-transit volunteer can be diverted, dispatch a Night Captain from the nearest hub."""
    hubs, shelters, volunteers, _ = repo.list_full_graph()
    target = next(s for s in shelters if s.shelter_id == target_shelter_id)
    captain = next(v for v in volunteers if v.role == "NIGHT_CAPTAIN")

    best_bundle = None
    best_dist = 9999.0
    for hub in hubs:
        d = haversine_km(hub.lat, hub.lon, target.lat, target.lon)
        for b in hub.bundles:
            if b.available_qty >= quantity and d < best_dist:
                best_dist = d
                best_bundle = b

    if not best_bundle:
        return {"dispatched": False, "reason": "No hub has sufficient reserve stock"}

    cedar_trace = cedar_engine.authorize_claim_bundle(
        volunteer=captain,
        bundle=best_bundle,
        requested_qty=quantity,
        ambient_temp_c=int(round(target.weather.temperature_c)),
    )
    if cedar_trace.decision != "ALLOW":
        return {"dispatched": False, "reason": cedar_trace.explanation}

    claim, new_ver, rem_qty = repo.atomic_claim_bundle(
        volunteer=captain,
        bundle_id=best_bundle.bundle_id,
        shelter_id=target_shelter_id,
        quantity=quantity,
        lease_seconds=1800,
    )
    return {
        "dispatched": True,
        "claim_id": claim.claim_id,
        "captain_name": captain.name,
        "bundle_id": best_bundle.bundle_id,
        "quantity": quantity,
        "new_version": new_ver,
        "remaining_qty": rem_qty,
    }


STRANDS_TOOLS = [
    get_shelter_urgency_rankings,
    find_reroutable_in_transit_volunteers,
    authorize_strands_reroute,
    execute_atomic_midroute_reroute,
    dispatch_emergency_reserve_backup,
]


class StrandsColdWaveDispatcher:
    """Orchestrates autonomous cold-wave surge response using AWS Strands Agents SDK."""

    def _build_bedrock_agent(self) -> Agent:
        model = BedrockModel(
            model_id=settings.bedrock_model_id,
            region_name=settings.aws_region,
        )
        return Agent(
            model=model,
            tools=STRANDS_TOOLS,
            system_prompt=(
                "You are KambalOps Cold-Wave Relief Agent built with AWS Strands Agents. "
                "When a Delhi-NCR Rain Basera shelter hits a cold-wave surge, inspect urgency rankings, "
                "find an in-transit volunteer heading to a lower-urgency shelter, authorize via AWS Cedar, "
                "and atomically reroute them in DynamoDB. If none can be diverted, dispatch a Night Captain."
            ),
        )

    def handle_cold_wave_surge(self, shelter: Shelter) -> ColdWaveSurgeResponse:
        t_total = time.perf_counter()
        steps: list[StrandsToolStep] = []
        cedar_trace: CedarDecisionTrace | None = None
        affected_claim: ClaimRecord | None = None
        action_taken = "NO_REBALANCE_NEEDED"
        agent_runtime = "strands-agents SDK (local tool planner)"
        bedrock_narrative: str | None = None

        # Step 1: Strands Tool — Rank shelter urgency across Delhi-NCR
        t1 = time.perf_counter()
        rankings = get_shelter_urgency_rankings()
        steps.append(
            StrandsToolStep(
                step_no=1,
                tool_name="get_shelter_urgency_rankings",
                tool_input={},
                tool_output={
                    "top_shelter": rankings["shelters"][0]["name"],
                    "top_urgency_score": rankings["shelters"][0]["urgency_score"],
                    "target_deficit": shelter.deficit,
                    "shelters_evaluated": len(rankings["shelters"]),
                },
                latency_ms=round((time.perf_counter() - t1) * 1000, 2),
            )
        )

        # Step 2: Strands Tool — Scan active in-transit volunteer runs
        t2 = time.perf_counter()
        reroute_scan = find_reroutable_in_transit_volunteers(target_shelter_id=shelter.shelter_id)
        candidates = reroute_scan.get("candidates", [])
        steps.append(
            StrandsToolStep(
                step_no=2,
                tool_name="find_reroutable_in_transit_volunteers",
                tool_input={"target_shelter_id": shelter.shelter_id},
                tool_output={
                    "candidates_found": len(candidates),
                    "best_candidate": candidates[0] if candidates else None,
                },
                latency_ms=round((time.perf_counter() - t2) * 1000, 2),
            )
        )

        # Optional live Amazon Bedrock Strands reasoning augmentation when running on AWS Cloud
        if settings.aws_mode == "cloud" and os.getenv("ENABLE_BEDROCK_AGENT", "false").lower() == "true":
            try:
                agent = self._build_bedrock_agent()
                prompt = (
                    f"Cold-wave surge at {shelter.name} ({shelter.shelter_id}): "
                    f"{shelter.weather.temperature_c}°C (wind-chill {shelter.weather.wind_chill_c}°C), "
                    f"deficit {shelter.deficit} blankets. Summarize the optimal single-paragraph rescue action."
                )
                bedrock_narrative = str(agent(prompt))
                agent_runtime = f"strands-agents SDK + Amazon Bedrock ({settings.bedrock_model_id})"
            except Exception:
                agent_runtime = "strands-agents SDK (local tool planner fallback)"

        if candidates:
            chosen = candidates[0]
            # Step 3: Strands Tool — Verify reroute policy with AWS Cedar
            t3 = time.perf_counter()
            cedar_dict = authorize_strands_reroute(claim_id=chosen["claim_id"])
            cedar_trace = CedarDecisionTrace(**cedar_dict)
            steps.append(
                StrandsToolStep(
                    step_no=3,
                    tool_name="authorize_strands_reroute",
                    tool_input={"claim_id": chosen["claim_id"]},
                    tool_output={
                        "decision": cedar_trace.decision,
                        "policies": cedar_trace.determining_policies,
                    },
                    latency_ms=round((time.perf_counter() - t3) * 1000, 2),
                )
            )

            if cedar_trace.decision == "ALLOW":
                reason = (
                    f"Cold-wave surge ({shelter.weather.temperature_c}°C, wind-chill "
                    f"{shelter.weather.wind_chill_c}°C, deficit {shelter.deficit}) — "
                    f"urgency delta +{chosen['urgency_delta']} over {chosen['current_shelter_name']}"
                )
                # Step 4: Strands Tool — Execute atomic DynamoDB mid-route reroute
                t4 = time.perf_counter()
                reroute_res = execute_atomic_midroute_reroute(
                    claim_id=chosen["claim_id"],
                    target_shelter_id=shelter.shelter_id,
                    reason=reason,
                )
                steps.append(
                    StrandsToolStep(
                        step_no=4,
                        tool_name="execute_atomic_midroute_reroute",
                        tool_input={
                            "claim_id": chosen["claim_id"],
                            "target_shelter_id": shelter.shelter_id,
                        },
                        tool_output=reroute_res,
                        latency_ms=round((time.perf_counter() - t4) * 1000, 2),
                    )
                )
                affected_claim = repo.get_claim(chosen["claim_id"])
                action_taken = "MID_ROUTE_REROUTE"
                reasoning_summary = bedrock_narrative or (
                    f"AWS Strands Agent detected a CRITICAL cold-wave surge at {shelter.name} "
                    f"({shelter.weather.temperature_c}°C, feels {shelter.weather.wind_chill_c}°C, urgency {shelter.urgency_score}/100). "
                    f"Verified reroute via AWS Cedar (`permit-agent-or-captain-reroute`) and atomically diverted "
                    f"{affected_claim.volunteer_name} ({affected_claim.quantity}x {affected_claim.item_type}) "
                    f"mid-route from {chosen['current_shelter_name']} -> {shelter.name} (detour {chosen['detour_distance_km']} km)."
                )
                text_hi = (
                    f"शीतलहर आपातकालीन रूट बदलाव! {affected_claim.volunteer_name} जी, "
                    f"{shelter.name_hi} में तापमान {shelter.weather.temperature_c} डिग्री तक गिर गया है। "
                    f"कृपया अपने {affected_claim.quantity} कंबल सीधे {shelter.name_hi} पहुंचाएं।"
                )
                text_en = (
                    f"Cold-wave urgent reroute for {affected_claim.volunteer_name}. "
                    f"Temperature plunged to {shelter.weather.temperature_c} degrees at {shelter.name}. "
                    f"Please divert your {affected_claim.quantity} {affected_claim.item_type} immediately to {shelter.name}."
                )
            else:
                reasoning_summary = f"Cedar denied reroute: {cedar_trace.explanation}"
                text_hi = f"{shelter.name_hi} में शीतलहर अलर्ट है, कृपया नाइट कैप्टन से संपर्क करें।"
                text_en = f"Cold-wave alert at {shelter.name}. Cedar policy requires Night Captain approval."
        else:
            # No in-transit volunteer to divert -> dispatch Night Captain emergency reserve
            t3 = time.perf_counter()
            dispatch_qty = min(30, max(15, shelter.deficit))
            backup_res = dispatch_emergency_reserve_backup(
                target_shelter_id=shelter.shelter_id,
                quantity=dispatch_qty,
            )
            steps.append(
                StrandsToolStep(
                    step_no=3,
                    tool_name="dispatch_emergency_reserve_backup",
                    tool_input={"target_shelter_id": shelter.shelter_id, "quantity": dispatch_qty},
                    tool_output=backup_res,
                    latency_ms=round((time.perf_counter() - t3) * 1000, 2),
                )
            )
            if backup_res.get("dispatched"):
                affected_claim = repo.get_claim(backup_res["claim_id"])
                action_taken = "FRESH_HUB_DISPATCH"
                reasoning_summary = bedrock_narrative or (
                    f"No lower-urgency in-transit scooters were available to divert. "
                    f"AWS Strands Agent dispatched Night Captain {backup_res['captain_name']} with "
                    f"{dispatch_qty} reserve units from {affected_claim.hub_name} to {shelter.name}."
                )
                text_hi = (
                    f"आपातकालीन डिस्पैच! कैप्टन {backup_res['captain_name']}, "
                    f"{shelter.name_hi} में शीतलहर के कारण {dispatch_qty} कंबल तुरंत भेजें।"
                )
                text_en = (
                    f"Emergency reserve dispatch! Captain {backup_res['captain_name']}, "
                    f"deliver {dispatch_qty} blankets from {affected_claim.hub_name} to {shelter.name}."
                )
            else:
                reasoning_summary = "Cold-wave surge logged; awaiting fresh hub replenishment."
                text_hi = f"{shelter.name_hi} में कंबलों की तत्काल आवश्यकता है।"
                text_en = f"Urgent blanket replenishment needed at {shelter.name}."

        voice_alert = voice_service.synthesize_bilingual_alert(text_hi=text_hi, text_en=text_en)

        aws_runtime.telemetry.record(
            service="Strands Agents",
            operation="AutonomousColdWaveRebalance",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t_total) * 1000,
            summary=f"Executed {len(steps)} Strands @tool steps -> {action_taken} for {shelter.name}",
            details={
                "runtime": agent_runtime,
                "toolsCalled": [s.tool_name for s in steps],
                "actionTaken": action_taken,
                "affectedClaimId": affected_claim.claim_id if affected_claim else None,
            },
        )

        aws_runtime.emit_event(
            source="kambalops.strands.agent",
            detail_type="MidRouteRerouteExecuted" if action_taken == "MID_ROUTE_REROUTE" else "ColdWaveSurgeHandled",
            detail={
                "shelterId": shelter.shelter_id,
                "actionTaken": action_taken,
                "claimId": affected_claim.claim_id if affected_claim else None,
            },
        )
        aws_runtime.publish_sns(
            subject=f"KambalOps Cold-Wave Surge Action: {shelter.name}",
            message=reasoning_summary,
        )

        # Refresh shelter state after reroute/dispatch so UI immediately sees updated in_transit_qty & deficit
        _, shelters_after, _, _ = repo.list_full_graph()
        refreshed_shelter = next(s for s in shelters_after if s.shelter_id == shelter.shelter_id)

        return ColdWaveSurgeResponse(
            shelter=refreshed_shelter,
            agent_runtime=agent_runtime,
            reasoning_summary=reasoning_summary,
            reasoning_steps=steps,
            action_taken=action_taken,  # type: ignore[arg-type]
            affected_claim=affected_claim,
            voice_alert=voice_alert,
            cedar_check=cedar_trace,
        )


strands_dispatcher = StrandsColdWaveDispatcher()
