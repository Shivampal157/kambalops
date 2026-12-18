"""Automated tests for AWS Cedar policy guardrails (`infra/cedar/kambalops.cedar`)."""

from __future__ import annotations

import pytest

from app.aws_clients import aws_runtime
from app.cedar_authz import cedar_engine
from app.dynamodb_repo import repo


@pytest.fixture(autouse=True)
def fresh_db():
    aws_runtime.initialize()
    repo.reset_and_seed()


def test_verified_volunteer_allowed_standard_bundle():
    vol = repo.get_volunteer("VOL-SHIVAM")
    bundle = repo.get_bundle("BND-DU-WOOL")
    res = cedar_engine.authorize_claim_bundle(vol, bundle, requested_qty=30)
    assert res.decision == "ALLOW"
    assert "permit-standard-volunteer-claim" in res.determining_policies


def test_regular_volunteer_denied_emergency_reserve():
    vol = repo.get_volunteer("VOL-SHIVAM")
    reserve = repo.get_bundle("BND-DU-RESERVE")
    res = cedar_engine.authorize_claim_bundle(vol, reserve, requested_qty=20)
    assert res.decision == "DENY"
    assert "forbid-regular-volunteer-emergency-reserve" in res.determining_policies


def test_night_captain_allowed_emergency_reserve():
    captain = repo.get_volunteer("VOL-PRACHI")
    reserve = repo.get_bundle("BND-DU-RESERVE")
    res = cedar_engine.authorize_claim_bundle(captain, reserve, requested_qty=40)
    assert res.decision == "ALLOW"
    assert "permit-night-captain-emergency-claim" in res.determining_policies


def test_unverified_volunteer_denied_even_standard_bundle():
    unverified = repo.get_volunteer("VOL-UNVERIFIED")
    bundle = repo.get_bundle("BND-DU-WOOL")
    res = cedar_engine.authorize_claim_bundle(unverified, bundle, requested_qty=10)
    assert res.decision == "DENY"
    assert "forbid-unverified-volunteer" in res.determining_policies


def test_exceeding_vehicle_capacity_denied():
    vol = repo.get_volunteer("VOL-SHIVAM")  # capacity 45
    bundle = repo.get_bundle("BND-DU-WOOL")
    res = cedar_engine.authorize_claim_bundle(vol, bundle, requested_qty=60)
    assert res.decision == "DENY"
    assert "forbid-exceeding-vehicle-capacity" in res.determining_policies


def test_anti_hoarding_limit_denied():
    vol = repo.get_volunteer("VOL-SHIVAM")
    bundle = repo.get_bundle("BND-DU-WOOL")
    res = cedar_engine.authorize_claim_bundle(vol, bundle, requested_qty=10, active_claims=2)
    assert res.decision == "DENY"
    assert "forbid-anti-hoarding-limit" in res.determining_policies


def test_strands_agent_allowed_reroute():
    claim = repo.get_claim("CLM-INIT-101")
    res = cedar_engine.authorize_reroute("STRANDS-COLDWAVE-AGENT", "STRANDS_AGENT", claim)
    assert res.decision == "ALLOW"
    assert "permit-agent-or-captain-reroute" in res.determining_policies
