"""Pydantic v2 domain models for KambalOps Winter Relief Dispatch Engine."""

from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class Bundle(BaseModel):
    bundle_id: str
    hub_id: str
    item_type: str
    label_hi: str
    tier: Literal["STANDARD", "EMERGENCY_RESERVE"]
    total_qty: int
    available_qty: int
    reserved_qty: int
    version: int = 1


class CollectionHub(BaseModel):
    hub_id: str
    name: str
    name_hi: str
    zone: str
    lat: float
    lon: float
    address: str
    bundles: list[Bundle] = Field(default_factory=list)


class ShelterWeather(BaseModel):
    temperature_c: float
    wind_speed_kmh: float
    wind_chill_c: float
    humidity_pct: int
    source: Literal["open-meteo-live", "cold-wave-surge-sim", "winter-baseline"]
    observed_at: str


class Shelter(BaseModel):
    shelter_id: str
    name: str
    name_hi: str
    zone: str
    lat: float
    lon: float
    capacity: int
    occupancy: int
    blankets_needed: int
    blankets_delivered: int
    in_transit_qty: int = 0
    deficit: int = 0
    urgency_score: float = 0.0
    urgency_level: Literal["CRITICAL", "HIGH", "MODERATE", "STABLE"] = "MODERATE"
    weather: ShelterWeather
    surge_active: bool = False


class Volunteer(BaseModel):
    volunteer_id: str
    name: str
    role: Literal["VOLUNTEER", "NIGHT_CAPTAIN", "STRANDS_AGENT"]
    verified: bool
    vehicle_type: str
    vehicle_capacity: int
    zone: str
    phone_masked: str
    active_claims: int = 0


class ClaimRecord(BaseModel):
    claim_id: str
    bundle_id: str
    hub_id: str
    hub_name: str
    shelter_id: str
    shelter_name: str
    volunteer_id: str
    volunteer_name: str
    item_type: str
    quantity: int
    status: Literal["CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT", "DELIVERED", "EXPIRED"]
    created_at: str
    lease_expires_at: str
    ttl_epoch: int
    saga_execution_id: str
    saga_state: str
    rerouted_from_shelter_id: str | None = None
    rerouted_from_shelter_name: str | None = None
    reroute_reason: str | None = None
    hub_lat: float
    hub_lon: float
    shelter_lat: float
    shelter_lon: float


class CedarDecisionTrace(BaseModel):
    decision: Literal["ALLOW", "DENY"]
    principal: str
    action: str
    resource: str
    determining_policies: list[str]
    errors: list[str] = Field(default_factory=list)
    explanation: str
    latency_ms: float


class AwsTelemetryEvent(BaseModel):
    event_id: str
    timestamp: str
    service: Literal[
        "DynamoDB",
        "AWS Cedar",
        "Strands Agents",
        "EventBridge",
        "Step Functions",
        "Amazon Polly",
        "Amazon SNS",
        "Open-Meteo",
    ]
    operation: str
    status: Literal["SUCCESS", "CONFLICT", "DENIED", "INFO"]
    latency_ms: float
    summary: str
    details: dict[str, Any] = Field(default_factory=dict)


class ClaimRequest(BaseModel):
    volunteer_id: str
    bundle_id: str
    shelter_id: str
    quantity: int = Field(gt=0, le=200)
    lease_seconds: int = Field(default=1800, ge=30, le=7200)


class AlternativeSuggestion(BaseModel):
    bundle_id: str
    hub_id: str
    hub_name: str
    item_type: str
    available_qty: int
    distance_km: float
    tier: str


class ClaimResponse(BaseModel):
    claim: ClaimRecord
    cedar: CedarDecisionTrace
    new_bundle_version: int
    remaining_available_qty: int
    voice_alert_hi: str
    voice_alert_en: str


class RaceAttemptResult(BaseModel):
    thread_id: int
    volunteer_id: str
    volunteer_name: str
    requested_qty: int
    outcome: Literal["WON_ATOMIC_LOCK", "REJECTED_OPTIMISTIC_CONFLICT", "DENIED_BY_CEDAR"]
    http_status: int
    latency_ms: float
    observed_version: int
    committed_version: int | None = None
    claim_id: str | None = None
    error_code: str | None = None
    message: str
    alternative_bundle: AlternativeSuggestion | None = None


class RaceSimulationRequest(BaseModel):
    bundle_id: str = "BND-DU-WOOL"
    shelter_id: str = "SHL-ISBT-KG"
    contenders: int = Field(default=5, ge=2, le=10)
    requested_qty: int = Field(default=30, ge=5, le=100)


class RaceSimulationResponse(BaseModel):
    bundle_id: str
    hub_name: str
    initial_available_qty: int
    initial_version: int
    final_available_qty: int
    final_version: int
    winners_count: int
    conflicts_count: int
    double_allocation_prevented: bool
    invariant_verified: str
    attempts: list[RaceAttemptResult]


class ColdWaveSurgeRequest(BaseModel):
    shelter_id: str = "SHL-ISBT-KG"
    drop_temp_c: float = Field(default=2.8, ge=-2.0, le=8.0)
    extra_people: int = Field(default=48, ge=10, le=150)
    extra_blankets_needed: int = Field(default=35, ge=5, le=100)


class StrandsToolStep(BaseModel):
    step_no: int
    tool_name: str
    tool_input: dict[str, Any]
    tool_output: dict[str, Any]
    latency_ms: float


class VoiceAlertPayload(BaseModel):
    text_hi: str
    text_en: str
    ssml_hi: str
    engine: Literal["amazon-polly", "browser-speech-synthesis-fallback"]
    voice_id: str
    audio_base64: str | None = None


class ColdWaveSurgeResponse(BaseModel):
    shelter: Shelter
    agent_runtime: str
    reasoning_summary: str
    reasoning_steps: list[StrandsToolStep]
    action_taken: Literal["MID_ROUTE_REROUTE", "FRESH_HUB_DISPATCH", "NO_REBALANCE_NEEDED"]
    affected_claim: ClaimRecord | None = None
    voice_alert: VoiceAlertPayload
    cedar_check: CedarDecisionTrace | None = None


class CedarEvalRequest(BaseModel):
    volunteer_id: str
    action: Literal["claimBundle", "confirmDelivery", "rerouteDispatch"] = "claimBundle"
    bundle_id: str = "BND-DU-RESERVE"
    requested_qty: int = 25
    active_claims_override: int | None = None


class DashboardSnapshot(BaseModel):
    aws_mode: str
    aws_region: str
    table_name: str
    event_bus_name: str
    strands_sdk_loaded: bool
    cedar_engine_loaded: bool
    hubs: list[CollectionHub]
    shelters: list[Shelter]
    volunteers: list[Volunteer]
    claims: list[ClaimRecord]
    telemetry: list[AwsTelemetryEvent]
    metrics: dict[str, Any]
