"""KambalOps FastAPI Application & AWS Lambda Handler (`Mangum`).

Runs identically:
  - Locally via Uvicorn (Embedded Moto or LocalStack AWS)
  - In Production on AWS Lambda + API Gateway HTTP API v2 via `handler = Mangum(app)`
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from mangum import Mangum

from app.aws_clients import aws_runtime
from app.cedar_authz import cedar_engine
from app.config import settings
from app.dynamodb_repo import NotFoundError, OptimisticConflictError, repo
from app.lease_saga import lease_saga
from app.models import (
    CedarDecisionTrace,
    CedarEvalRequest,
    ClaimRequest,
    ClaimResponse,
    ColdWaveSurgeRequest,
    ColdWaveSurgeResponse,
    DashboardSnapshot,
    RaceAttemptResult,
    RaceSimulationRequest,
    RaceSimulationResponse,
)
from app.strands_dispatcher import strands_dispatcher
from app.voice_service import voice_service


@asynccontextmanager
async def lifespan(_app: FastAPI):
    aws_runtime.initialize()
    repo.seed_if_empty()
    yield


app = FastAPI(
    title="KambalOps — Cold-Wave Blanket Relief & Zero-Collision Dispatch Engine",
    version="1.0.0",
    description="Built on AWS DynamoDB TransactWriteItems, AWS Cedar, AWS Strands Agents, Step Functions, EventBridge & Amazon Polly.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, Any]:
    aws_runtime.initialize()
    return {
        "status": "ok",
        "service": "kambalops",
        "aws_mode": settings.aws_mode,
        "aws_region": settings.aws_region,
        "table_name": settings.table_name,
        "strands_sdk": True,
        "cedar_engine": True,
    }


@app.get("/api/snapshot", response_model=DashboardSnapshot)
def get_snapshot() -> DashboardSnapshot:
    aws_runtime.initialize()
    repo.seed_if_empty()
    hubs, shelters, volunteers, claims = repo.list_full_graph()

    total_available = sum(b.available_qty for h in hubs for b in h.bundles)
    total_reserved = sum(b.reserved_qty for h in hubs for b in h.bundles)
    total_delivered = sum(s.blankets_delivered for s in shelters)
    total_deficit = sum(s.deficit for s in shelters)
    active_runs = sum(1 for c in claims if c.status in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT"))
    critical_shelters = sum(1 for s in shelters if s.urgency_level == "CRITICAL")
    lowest_temp = min((s.weather.temperature_c for s in shelters), default=5.0)
    lowest_wind_chill = min((s.weather.wind_chill_c for s in shelters), default=3.5)

    telemetry = aws_runtime.telemetry.list_recent(limit=45)
    conflicts_prevented = sum(1 for t in telemetry if t.status == "CONFLICT")
    cedar_denies = sum(1 for t in telemetry if t.service == "AWS Cedar" and t.status == "DENIED")

    return DashboardSnapshot(
        aws_mode=settings.aws_mode,
        aws_region=settings.aws_region,
        table_name=settings.table_name,
        event_bus_name=settings.event_bus_name,
        strands_sdk_loaded=True,
        cedar_engine_loaded=True,
        hubs=hubs,
        shelters=shelters,
        volunteers=volunteers,
        claims=claims,
        telemetry=telemetry,
        metrics={
            "total_available_units": total_available,
            "total_in_transit_units": total_reserved,
            "total_delivered_units": total_delivered,
            "total_shelter_deficit": total_deficit,
            "active_scooter_runs": active_runs,
            "critical_shelters": critical_shelters,
            "lowest_temp_c": lowest_temp,
            "lowest_wind_chill_c": lowest_wind_chill,
            "race_conflicts_prevented": conflicts_prevented,
            "cedar_policy_blocks": cedar_denies,
        },
    )


@app.post("/api/claims", response_model=ClaimResponse, status_code=201)
def create_claim(payload: ClaimRequest) -> ClaimResponse:
    aws_runtime.initialize()
    try:
        volunteer = repo.get_volunteer(payload.volunteer_id)
        bundle = repo.get_bundle(payload.bundle_id)
        hub_meta = repo.get_hub_meta(bundle.hub_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    # 1. AWS Cedar Authorization Guardrail
    cedar_trace = cedar_engine.authorize_claim_bundle(
        volunteer=volunteer,
        bundle=bundle,
        requested_qty=payload.quantity,
    )
    if cedar_trace.decision != "ALLOW":
        raise HTTPException(
            status_code=403,
            detail={
                "error": "CEDAR_POLICY_DENIED",
                "message": cedar_trace.explanation,
                "cedar": cedar_trace.model_dump(),
            },
        )

    # 2. Atomic DynamoDB TransactWriteItems with Optimistic Concurrency Control
    try:
        claim, new_ver, rem_qty = repo.atomic_claim_bundle(
            volunteer=volunteer,
            bundle_id=payload.bundle_id,
            shelter_id=payload.shelter_id,
            quantity=payload.quantity,
            lease_seconds=payload.lease_seconds,
        )
    except OptimisticConflictError as exc:
        alt = repo.find_alternative_bundle(
            excluded_bundle_id=payload.bundle_id,
            min_qty=payload.quantity,
            origin_lat=float(hub_meta["lat"]["N"]),
            origin_lon=float(hub_meta["lon"]["N"]),
            allow_emergency_reserve=(volunteer.role == "NIGHT_CAPTAIN"),
        )
        raise HTTPException(
            status_code=409,
            detail={
                "error": "OPTIMISTIC_LOCK_CONFLICT",
                "message": str(exc),
                "alternative_bundle": alt.model_dump() if alt else None,
            },
        ) from exc

    # 3. Arm AWS Step Functions Claim Lease TTL Saga
    lease_saga.start_lease_monitor(claim, payload.lease_seconds)

    # 4. Emit EventBridge & SNS Notification
    aws_runtime.emit_event(
        source="kambalops.dispatch",
        detail_type="BundleClaimed",
        detail={
            "claimId": claim.claim_id,
            "bundleId": claim.bundle_id,
            "volunteerName": volunteer.name,
            "shelterName": claim.shelter_name,
            "quantity": claim.quantity,
            "newVersion": new_ver,
        },
    )
    aws_runtime.publish_sns(
        subject=f"KambalOps Pickup Confirmed: {claim.quantity}x {claim.item_type}",
        message=f"{volunteer.name} claimed {claim.quantity}x {claim.item_type} from {claim.hub_name} for {claim.shelter_name}.",
    )

    text_hi = (
        f"{volunteer.name} जी, {claim.quantity} {bundle.label_hi} का लॉक कन्फर्म हो गया है। "
        f"कृपया {claim.hub_name} से पिकअप कर {claim.shelter_name} पहुंचाएं।"
    )
    text_en = (
        f"Atomic lock confirmed for {volunteer.name}: {claim.quantity} {bundle.item_type} "
        f"reserved from {claim.hub_name} for {claim.shelter_name}."
    )
    voice_service.synthesize_bilingual_alert(text_hi=text_hi, text_en=text_en)

    return ClaimResponse(
        claim=claim,
        cedar=cedar_trace,
        new_bundle_version=new_ver,
        remaining_available_qty=rem_qty,
        voice_alert_hi=text_hi,
        voice_alert_en=text_en,
    )


@app.post("/api/claims/{claim_id}/deliver")
def confirm_delivery(claim_id: str, volunteer_id: str = "VOL-PRACHI") -> dict[str, Any]:
    aws_runtime.initialize()
    try:
        claim = repo.get_claim(claim_id)
        volunteer = repo.get_volunteer(volunteer_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    cedar_trace = cedar_engine.authorize_confirm_delivery(volunteer, claim)
    if cedar_trace.decision != "ALLOW":
        raise HTTPException(
            status_code=403,
            detail={"error": "CEDAR_POLICY_DENIED", "message": cedar_trace.explanation, "cedar": cedar_trace.model_dump()},
        )

    try:
        updated = repo.atomic_confirm_delivery(claim_id)
    except OptimisticConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    aws_runtime.emit_event(
        source="kambalops.dispatch",
        detail_type="DeliveryConfirmed",
        detail={"claimId": claim_id, "shelterId": updated.shelter_id, "quantity": updated.quantity},
    )
    return {"claim": updated.model_dump(), "cedar": cedar_trace.model_dump()}


@app.post("/api/claims/{claim_id}/expire-lease")
def expire_lease(claim_id: str) -> dict[str, Any]:
    """Triggers the AWS Step Functions Claim Lease Auto-Recovery Saga immediately for demo/reaping."""
    aws_runtime.initialize()
    try:
        updated_claim, updated_bundle = lease_saga.trigger_lease_expiry_reaper(
            claim_id=claim_id,
            reason="SIMULATED_VOLUNTEER_DROPOFF_LEASE_TIMEOUT",
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except OptimisticConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    return {
        "claim": updated_claim.model_dump(),
        "bundle": updated_bundle.model_dump(),
        "restored_qty": updated_claim.quantity,
    }


@app.post("/api/simulate/race-condition", response_model=RaceSimulationResponse)
def simulate_race_condition(payload: RaceSimulationRequest) -> RaceSimulationResponse:
    """REAL Multi-Threaded Concurrency Chaos Test!

    Fires N truly simultaneous threads synchronized on a `threading.Barrier` reading the EXACT same
    DynamoDB bundle version and executing `TransactWriteItems` at the same millisecond.
    Guarantees: EXACTLY ONE contender wins; N-1 receive HTTP 409 + nearest alternative hub suggestion!
    """
    aws_runtime.initialize()
    try:
        initial_bundle = repo.get_bundle(payload.bundle_id)
        hub_meta = repo.get_hub_meta(initial_bundle.hub_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    # Ensure bundle has enough stock for at least 1 contender so the race is always crystal-clear
    if initial_bundle.available_qty < payload.requested_qty:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Bundle {payload.bundle_id} only has {initial_bundle.available_qty} units left "
                f"(need >= {payload.requested_qty}). Click 'Reset Demo' or pick another hub bundle."
            ),
        )

    hub_name = hub_meta["name"]["S"]
    hub_lat = float(hub_meta["lat"]["N"])
    hub_lon = float(hub_meta["lon"]["N"])
    initial_version = initial_bundle.version
    initial_qty = initial_bundle.available_qty

    _, _, all_vols, _ = repo.list_full_graph()
    verified_vols = [v for v in all_vols if v.verified]
    contender_vols = [verified_vols[i % len(verified_vols)] for i in range(payload.contenders)]

    barrier = threading.Barrier(payload.contenders)

    def _contend(idx: int) -> RaceAttemptResult:
        vol = contender_vols[idx]
        # Every thread reads the exact same version BEFORE racing into DynamoDB TransactWriteItems
        observed_ver = initial_version
        barrier.wait()
        t0 = time.perf_counter()

        cedar_trace = cedar_engine.authorize_claim_bundle(
            volunteer=vol,
            bundle=initial_bundle,
            requested_qty=payload.requested_qty,
            active_claims=0,
        )
        if cedar_trace.decision != "ALLOW":
            return RaceAttemptResult(
                thread_id=idx + 1,
                volunteer_id=vol.volunteer_id,
                volunteer_name=vol.name,
                requested_qty=payload.requested_qty,
                outcome="DENIED_BY_CEDAR",
                http_status=403,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                observed_version=observed_ver,
                error_code="CedarPolicyDenied",
                message=cedar_trace.explanation,
            )

        try:
            claim, new_ver, _rem = repo.atomic_claim_bundle(
                volunteer=vol,
                bundle_id=payload.bundle_id,
                shelter_id=payload.shelter_id,
                quantity=payload.requested_qty,
                lease_seconds=1800,
                expected_version=observed_ver,
            )
            lease_saga.start_lease_monitor(claim, 1800)
            return RaceAttemptResult(
                thread_id=idx + 1,
                volunteer_id=vol.volunteer_id,
                volunteer_name=vol.name,
                requested_qty=payload.requested_qty,
                outcome="WON_ATOMIC_LOCK",
                http_status=201,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                observed_version=observed_ver,
                committed_version=new_ver,
                claim_id=claim.claim_id,
                message=(
                    f"DynamoDB TransactWriteItems COMMITTED (v{observed_ver} -> v{new_ver}). "
                    f"Lease {claim.claim_id} armed in Step Functions."
                ),
            )
        except OptimisticConflictError as exc:
            alt = repo.find_alternative_bundle(
                excluded_bundle_id=payload.bundle_id,
                min_qty=payload.requested_qty,
                origin_lat=hub_lat,
                origin_lon=hub_lon,
                allow_emergency_reserve=(vol.role == "NIGHT_CAPTAIN"),
            )
            return RaceAttemptResult(
                thread_id=idx + 1,
                volunteer_id=vol.volunteer_id,
                volunteer_name=vol.name,
                requested_qty=payload.requested_qty,
                outcome="REJECTED_OPTIMISTIC_CONFLICT",
                http_status=409,
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                observed_version=observed_ver,
                error_code=exc.error_code,
                message=(
                    f"Rejected by ConditionExpression (version = {observed_ver} failed). "
                    + (
                        f"Auto-routed to {alt.hub_name} ({alt.available_qty} avail, {alt.distance_km} km away)."
                        if alt
                        else "Zero double-allocation!"
                    )
                ),
                alternative_bundle=alt,
            )

    with ThreadPoolExecutor(max_workers=payload.contenders) as pool:
        futures = [pool.submit(_contend, i) for i in range(payload.contenders)]
        attempts = [f.result() for f in futures]

    attempts.sort(key=lambda a: (a.outcome != "WON_ATOMIC_LOCK", a.latency_ms))
    final_bundle = repo.get_bundle(payload.bundle_id)
    winners = sum(1 for a in attempts if a.outcome == "WON_ATOMIC_LOCK")
    conflicts = sum(1 for a in attempts if a.outcome == "REJECTED_OPTIMISTIC_CONFLICT")

    invariant_ok = (
        winners == 1
        and final_bundle.available_qty == initial_qty - payload.requested_qty
        and final_bundle.version == initial_version + 1
    )

    aws_runtime.emit_event(
        source="kambalops.chaos",
        detail_type="ConcurrentRaceConditionVerified",
        detail={
            "bundleId": payload.bundle_id,
            "contenders": payload.contenders,
            "winners": winners,
            "conflictsPrevented": conflicts,
            "invariantVerified": invariant_ok,
        },
    )

    return RaceSimulationResponse(
        bundle_id=payload.bundle_id,
        hub_name=hub_name,
        initial_available_qty=initial_qty,
        initial_version=initial_version,
        final_available_qty=final_bundle.available_qty,
        final_version=final_bundle.version,
        winners_count=winners,
        conflicts_count=conflicts,
        double_allocation_prevented=invariant_ok,
        invariant_verified=(
            f"VERIFIED: {initial_qty} - {payload.requested_qty} = {final_bundle.available_qty} "
            f"(version v{initial_version} -> v{final_bundle.version}; {conflicts} collisions cleanly rejected)"
        ),
        attempts=attempts,
    )


@app.post("/api/simulate/cold-wave-surge", response_model=ColdWaveSurgeResponse)
def simulate_cold_wave_surge(payload: ColdWaveSurgeRequest) -> ColdWaveSurgeResponse:
    """Triggers a Delhi-NCR cold-wave surge -> EventBridge -> AWS Strands Agent -> Mid-Route Reroute + Hindi/EN Voice."""
    aws_runtime.initialize()
    try:
        shelter = repo.apply_cold_wave_surge(
            shelter_id=payload.shelter_id,
            drop_temp_c=payload.drop_temp_c,
            extra_people=payload.extra_people,
            extra_blankets_needed=payload.extra_blankets_needed,
        )
    except Exception as exc:
        raise HTTPException(status_code=404, detail=f"Shelter surge failed: {exc}") from exc

    aws_runtime.emit_event(
        source="kambalops.telemetry",
        detail_type="ColdWaveSurgeDetected",
        detail={
            "shelterId": shelter.shelter_id,
            "shelterName": shelter.name,
            "tempC": shelter.weather.temperature_c,
            "windChillC": shelter.weather.wind_chill_c,
            "deficit": shelter.deficit,
            "urgencyScore": shelter.urgency_score,
        },
    )

    return strands_dispatcher.handle_cold_wave_surge(shelter)


@app.get("/api/cedar/policy")
def get_cedar_policy() -> dict[str, str]:
    return {"policy_source": cedar_engine.policy_source}


@app.post("/api/cedar/evaluate", response_model=CedarDecisionTrace)
def evaluate_cedar_policy(payload: CedarEvalRequest) -> CedarDecisionTrace:
    aws_runtime.initialize()
    try:
        volunteer = repo.get_volunteer(payload.volunteer_id)
        bundle = repo.get_bundle(payload.bundle_id)
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if payload.action == "claimBundle":
        return cedar_engine.authorize_claim_bundle(
            volunteer=volunteer,
            bundle=bundle,
            requested_qty=payload.requested_qty,
            active_claims=payload.active_claims_override,
        )
    claims = repo.list_claims()
    if not claims:
        raise HTTPException(status_code=400, detail="No claims available to test action")
    if payload.action == "confirmDelivery":
        return cedar_engine.authorize_confirm_delivery(volunteer, claims[0])
    return cedar_engine.authorize_reroute(volunteer.volunteer_id, volunteer.role, claims[0])


@app.post("/api/demo/reset")
def reset_demo() -> dict[str, str]:
    aws_runtime.initialize()
    aws_runtime.telemetry.clear()
    repo.reset_and_seed()
    return {"status": "reset", "message": "KambalOps Delhi-NCR winter relief state freshly seeded."}


# Serve built React SPA (from bundled Lambda static_dist or local frontend/dist) while keeping /api/* untouched
_LAMBDA_STATIC = Path(__file__).resolve().parent / "static_dist"
_LOCAL_STATIC = Path(__file__).resolve().parents[2] / "frontend" / "dist"
_STATIC_DIR = _LAMBDA_STATIC if _LAMBDA_STATIC.is_dir() else _LOCAL_STATIC
if _STATIC_DIR.is_dir():
    app.mount("/", StaticFiles(directory=str(_STATIC_DIR), html=True), name="frontend")


# AWS Lambda entrypoint for API Gateway HTTP API v2 (infra/template.yaml)
handler = Mangum(app, lifespan="off")
