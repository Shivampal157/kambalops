"""End-to-end tests for Step Functions Lease Auto-Recovery, Delivery Confirmation, and Strands Agent Surge Re-Dispatch."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_state():
    resp = client.post("/api/demo/reset")
    assert resp.status_code == 200


def test_step_functions_lease_expiry_idempotent_restoration():
    """Simulates a stalled volunteer pickup: first expiry restores hub stock; second expiry is rejected (no inflation)."""
    # Claim 20 units from BND-DU-WOOL (40 -> 20)
    claim_resp = client.post(
        "/api/claims",
        json={
            "volunteer_id": "VOL-SHIVAM",
            "bundle_id": "BND-DU-WOOL",
            "shelter_id": "SHL-ISBT-KG",
            "quantity": 20,
            "lease_seconds": 600,
        },
    )
    assert claim_resp.status_code == 201
    claim_id = claim_resp.json()["claim"]["claim_id"]
    assert claim_resp.json()["remaining_available_qty"] == 20

    # Expire the lease -> stock must return to 40
    exp1 = client.post(f"/api/claims/{claim_id}/expire-lease")
    assert exp1.status_code == 200
    assert exp1.json()["claim"]["status"] == "EXPIRED"
    assert exp1.json()["bundle"]["available_qty"] == 40
    assert exp1.json()["bundle"]["reserved_qty"] == 0

    # Re-expiring the same claim MUST fail 409 (prevents double-restoring inventory!)
    exp2 = client.post(f"/api/claims/{claim_id}/expire-lease")
    assert exp2.status_code == 409


def test_cold_wave_surge_triggers_strands_agent_mid_route_reroute():
    """Cold-wave drop to 2.8°C at ISBT Kashmere Gate must invoke Strands Agent tools,
    pass AWS Cedar verification, reroute CLM-INIT-101 mid-route, and emit bilingual Hindi/EN voice alert.
    """
    resp = client.post(
        "/api/simulate/cold-wave-surge",
        json={
            "shelter_id": "SHL-ISBT-KG",
            "drop_temp_c": 2.8,
            "extra_people": 48,
            "extra_blankets_needed": 35,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["shelter"]["shelter_id"] == "SHL-ISBT-KG"
    assert data["shelter"]["weather"]["temperature_c"] == 2.8
    assert data["shelter"]["urgency_level"] == "CRITICAL"
    assert data["action_taken"] == "MID_ROUTE_REROUTE"
    assert data["affected_claim"]["claim_id"] == "CLM-INIT-101"
    assert data["affected_claim"]["shelter_id"] == "SHL-ISBT-KG"
    assert data["affected_claim"]["status"] == "REROUTED_IN_TRANSIT"
    assert data["cedar_check"]["decision"] == "ALLOW"
    assert len(data["reasoning_steps"]) == 4
    assert [s["tool_name"] for s in data["reasoning_steps"]] == [
        "get_shelter_urgency_rankings",
        "find_reroutable_in_transit_volunteers",
        "authorize_strands_reroute",
        "execute_atomic_midroute_reroute",
    ]
    assert "कंबल" in data["voice_alert"]["text_hi"]
    assert "ISBT Kashmere Gate" in data["voice_alert"]["text_en"]


def test_atomic_delivery_confirmation_credits_shelter():
    """Confirming delivery on CLM-INIT-101 (25 blankets) increments Jama Masjid delivered count."""
    before = client.get("/api/snapshot").json()
    jama_before = next(s for s in before["shelters"] if s["shelter_id"] == "SHL-JAMA-MSJ")

    deliver = client.post("/api/claims/CLM-INIT-101/deliver?volunteer_id=VOL-AARAV")
    assert deliver.status_code == 200
    assert deliver.json()["claim"]["status"] == "DELIVERED"

    after = client.get("/api/snapshot").json()
    jama_after = next(s for s in after["shelters"] if s["shelter_id"] == "SHL-JAMA-MSJ")
    assert jama_after["blankets_delivered"] == jama_before["blankets_delivered"] + 25


def test_cedar_blocks_emergency_reserve_for_regular_volunteer_over_http():
    resp = client.post(
        "/api/claims",
        json={
            "volunteer_id": "VOL-SHIVAM",
            "bundle_id": "BND-DU-RESERVE",
            "shelter_id": "SHL-ISBT-KG",
            "quantity": 20,
        },
    )
    assert resp.status_code == 403
    detail = resp.json()["detail"]
    assert detail["error"] == "CEDAR_POLICY_DENIED"
    assert "forbid-regular-volunteer-emergency-reserve" in detail["cedar"]["determining_policies"]
