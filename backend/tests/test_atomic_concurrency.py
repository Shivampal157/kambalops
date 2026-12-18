"""Multi-threaded concurrency test proving DynamoDB TransactWriteItems zero-collision guarantee."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


@pytest.fixture(autouse=True)
def reset_state():
    resp = client.post("/api/demo/reset")
    assert resp.status_code == 200


def test_ten_way_concurrent_race_condition_zero_double_allocation():
    """Fires 10 barrier-synchronized threads at BND-DU-WOOL (40 units, v1).
    Exactly 1 volunteer must win; 9 must receive HTTP 409 + alternative bundle suggestions.
    """
    resp = client.post(
        "/api/simulate/race-condition",
        json={
            "bundle_id": "BND-DU-WOOL",
            "shelter_id": "SHL-ISBT-KG",
            "contenders": 10,
            "requested_qty": 30,
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()

    assert data["initial_available_qty"] == 40
    assert data["initial_version"] == 1
    assert data["winners_count"] == 1
    assert data["conflicts_count"] == 9
    assert data["final_available_qty"] == 10
    assert data["final_version"] == 2
    assert data["double_allocation_prevented"] is True

    winners = [a for a in data["attempts"] if a["outcome"] == "WON_ATOMIC_LOCK"]
    conflicts = [a for a in data["attempts"] if a["outcome"] == "REJECTED_OPTIMISTIC_CONFLICT"]
    assert len(winners) == 1
    assert winners[0]["http_status"] == 201
    assert winners[0]["committed_version"] == 2
    assert len(conflicts) == 9
    for c in conflicts:
        assert c["http_status"] == 409
        assert c["error_code"] == "ConditionalCheckFailedException"
        assert c["alternative_bundle"] is not None
        assert c["alternative_bundle"]["bundle_id"] != "BND-DU-WOOL"
