export interface Bundle {
  bundle_id: string;
  hub_id: string;
  item_type: string;
  label_hi: string;
  tier: 'STANDARD' | 'EMERGENCY_RESERVE';
  total_qty: number;
  available_qty: number;
  reserved_qty: number;
  version: number;
}

export interface CollectionHub {
  hub_id: string;
  name: string;
  name_hi: string;
  zone: string;
  lat: number;
  lon: number;
  address: string;
  bundles: Bundle[];
}

export interface ShelterWeather {
  temperature_c: number;
  wind_speed_kmh: number;
  wind_chill_c: number;
  humidity_pct: number;
  source: 'open-meteo-live' | 'cold-wave-surge-sim' | 'winter-baseline';
  observed_at: string;
}

export interface Shelter {
  shelter_id: string;
  name: string;
  name_hi: string;
  zone: string;
  lat: number;
  lon: number;
  capacity: number;
  occupancy: number;
  blankets_needed: number;
  blankets_delivered: number;
  in_transit_qty: number;
  deficit: number;
  urgency_score: number;
  urgency_level: 'CRITICAL' | 'HIGH' | 'MODERATE' | 'STABLE';
  weather: ShelterWeather;
  surge_active: boolean;
}

export interface Volunteer {
  volunteer_id: string;
  name: string;
  role: 'VOLUNTEER' | 'NIGHT_CAPTAIN' | 'STRANDS_AGENT';
  verified: boolean;
  vehicle_type: string;
  vehicle_capacity: number;
  zone: string;
  phone_masked: string;
  active_claims: number;
}

export interface ClaimRecord {
  claim_id: string;
  bundle_id: string;
  hub_id: string;
  hub_name: string;
  shelter_id: string;
  shelter_name: string;
  volunteer_id: string;
  volunteer_name: string;
  item_type: string;
  quantity: number;
  status: 'CLAIMED_IN_TRANSIT' | 'REROUTED_IN_TRANSIT' | 'DELIVERED' | 'EXPIRED';
  created_at: string;
  lease_expires_at: string;
  ttl_epoch: number;
  saga_execution_id: string;
  saga_state: string;
  rerouted_from_shelter_id: string | null;
  rerouted_from_shelter_name: string | null;
  reroute_reason: string | null;
  hub_lat: number;
  hub_lon: number;
  shelter_lat: number;
  shelter_lon: number;
}

export interface CedarDecisionTrace {
  decision: 'ALLOW' | 'DENY';
  principal: string;
  action: string;
  resource: string;
  determining_policies: string[];
  errors: string[];
  explanation: string;
  latency_ms: number;
}

export interface AwsTelemetryEvent {
  event_id: string;
  timestamp: string;
  service:
    | 'DynamoDB'
    | 'AWS Cedar'
    | 'Strands Agents'
    | 'EventBridge'
    | 'Step Functions'
    | 'Amazon Polly'
    | 'Amazon SNS'
    | 'Open-Meteo';
  operation: string;
  status: 'SUCCESS' | 'CONFLICT' | 'DENIED' | 'INFO';
  latency_ms: number;
  summary: string;
  details: Record<string, unknown>;
}

export interface AlternativeSuggestion {
  bundle_id: string;
  hub_id: string;
  hub_name: string;
  item_type: string;
  available_qty: number;
  distance_km: number;
  tier: string;
}

export interface RaceAttemptResult {
  thread_id: number;
  volunteer_id: string;
  volunteer_name: string;
  requested_qty: number;
  outcome: 'WON_ATOMIC_LOCK' | 'REJECTED_OPTIMISTIC_CONFLICT' | 'DENIED_BY_CEDAR';
  http_status: number;
  latency_ms: number;
  observed_version: number;
  committed_version: number | null;
  claim_id: string | null;
  error_code: string | null;
  message: string;
  alternative_bundle: AlternativeSuggestion | null;
}

export interface RaceSimulationResponse {
  bundle_id: string;
  hub_name: string;
  initial_available_qty: number;
  initial_version: number;
  final_available_qty: number;
  final_version: number;
  winners_count: number;
  conflicts_count: number;
  double_allocation_prevented: boolean;
  invariant_verified: string;
  attempts: RaceAttemptResult[];
}

export interface StrandsToolStep {
  step_no: number;
  tool_name: string;
  tool_input: Record<string, unknown>;
  tool_output: Record<string, unknown>;
  latency_ms: number;
}

export interface VoiceAlertPayload {
  text_hi: string;
  text_en: string;
  ssml_hi: string;
  engine: 'amazon-polly' | 'browser-speech-synthesis-fallback';
  voice_id: string;
  audio_base64: string | null;
}

export interface ColdWaveSurgeResponse {
  shelter: Shelter;
  agent_runtime: string;
  reasoning_summary: string;
  reasoning_steps: StrandsToolStep[];
  action_taken: 'MID_ROUTE_REROUTE' | 'FRESH_HUB_DISPATCH' | 'NO_REBALANCE_NEEDED';
  affected_claim: ClaimRecord | null;
  voice_alert: VoiceAlertPayload;
  cedar_check: CedarDecisionTrace | null;
}

export interface DashboardSnapshot {
  aws_mode: string;
  aws_region: string;
  table_name: string;
  event_bus_name: string;
  strands_sdk_loaded: boolean;
  cedar_engine_loaded: boolean;
  hubs: CollectionHub[];
  shelters: Shelter[];
  volunteers: Volunteer[];
  claims: ClaimRecord[];
  telemetry: AwsTelemetryEvent[];
  metrics: {
    total_available_units: number;
    total_in_transit_units: number;
    total_delivered_units: number;
    total_shelter_deficit: number;
    active_scooter_runs: number;
    critical_shelters: number;
    lowest_temp_c: number;
    lowest_wind_chill_c: number;
    race_conflicts_prevented: number;
    cedar_policy_blocks: number;
  };
}
