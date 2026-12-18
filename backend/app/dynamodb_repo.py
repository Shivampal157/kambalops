"""Single-Table Amazon DynamoDB Repository for KambalOps.

Implements real AWS DynamoDB atomic transactions (`TransactWriteItems`) with:
  - Optimistic Concurrency Control (`version = :expectedVersion AND availableQty >= :qty`)
  - Zero-collision bundle claiming (prevents double-allocation under concurrent race conditions)
  - Atomic lease expiration rollback (idempotent state guard prevents double-restoring stock)
  - Atomic delivery confirmation (marks claim DELIVERED + updates shelter & bundle in one tx)
  - Atomic mid-route re-dispatch (updates in-transit destination shelter without losing lease)
"""

from __future__ import annotations

import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from botocore.exceptions import ClientError

from app.aws_clients import aws_runtime
from app.config import settings
from app.models import (
    AlternativeSuggestion,
    Bundle,
    ClaimRecord,
    CollectionHub,
    Shelter,
    Volunteer,
)
from app.seed_data import (
    SEED_HUBS,
    SEED_SHELTERS,
    SEED_VOLUNTEERS,
    build_initial_active_claim,
)
from app.weather_service import compute_urgency_score, haversine_km, weather_service


class OptimisticConflictError(Exception):
    """Raised when DynamoDB TransactWriteItems fails ConditionalCheckFailedException."""

    def __init__(self, message: str, observed_version: int, error_code: str = "ConditionalCheckFailed") -> None:
        super().__init__(message)
        self.observed_version = observed_version
        self.error_code = error_code


class NotFoundError(Exception):
    """Raised when a hub, bundle, shelter, volunteer, or claim does not exist."""


def _s(val: str) -> dict[str, str]:
    return {"S": str(val)}


def _n(val: int | float) -> dict[str, str]:
    return {"N": str(val)}


def _b(val: bool) -> dict[str, bool]:
    return {"BOOL": bool(val)}


def _get_s(item: dict[str, Any], key: str, default: str = "") -> str:
    v = item.get(key)
    return v["S"] if v and "S" in v else default


def _get_i(item: dict[str, Any], key: str, default: int = 0) -> int:
    v = item.get(key)
    return int(float(v["N"])) if v and "N" in v else default


def _get_f(item: dict[str, Any], key: str, default: float = 0.0) -> float:
    v = item.get(key)
    return float(v["N"]) if v and "N" in v else default


def _get_b(item: dict[str, Any], key: str, default: bool = False) -> bool:
    v = item.get(key)
    return bool(v["BOOL"]) if v and "BOOL" in v else default


class DynamoDBRepository:
    """Single-Table DynamoDB data access layer."""

    def __init__(self) -> None:
        self.table_name = settings.table_name

    def _ddb(self):
        aws_runtime.initialize()
        return aws_runtime.dynamodb

    def _scan_all(self) -> list[dict[str, Any]]:
        ddb = self._ddb()
        items: list[dict[str, Any]] = []
        resp = ddb.scan(TableName=self.table_name)
        items.extend(resp.get("Items", []))
        while "LastEvaluatedKey" in resp:
            resp = ddb.scan(TableName=self.table_name, ExclusiveStartKey=resp["LastEvaluatedKey"])
            items.extend(resp.get("Items", []))
        return items

    def seed_if_empty(self) -> None:
        ddb = self._ddb()
        resp = ddb.scan(TableName=self.table_name, Limit=1)
        if resp.get("Items"):
            return
        self.reset_and_seed()

    def reset_and_seed(self) -> None:
        """Clears the DynamoDB table and seeds authentic Delhi-NCR winter relief entities."""
        t0 = time.perf_counter()
        ddb = self._ddb()
        weather_service.clear_overrides()

        with aws_runtime.embedded_tx_lock:
            existing = self._scan_all()
            for item in existing:
                ddb.delete_item(
                    TableName=self.table_name,
                    Key={"PK": item["PK"], "SK": item["SK"]},
                )

            # 1. Seed Hubs & Bundles
            for hub in SEED_HUBS:
                ddb.put_item(
                    TableName=self.table_name,
                    Item={
                        "PK": _s(f"HUB#{hub['hub_id']}"),
                        "SK": _s("META"),
                        "GSI1PK": _s("ENTITY#HUB"),
                        "GSI1SK": _s(hub["hub_id"]),
                        "entityType": _s("HUB"),
                        "hubId": _s(hub["hub_id"]),
                        "name": _s(hub["name"]),
                        "nameHi": _s(hub["name_hi"]),
                        "zone": _s(hub["zone"]),
                        "lat": _n(hub["lat"]),
                        "lon": _n(hub["lon"]),
                        "address": _s(hub["address"]),
                    },
                )
                for b in hub["bundles"]:
                    ddb.put_item(
                        TableName=self.table_name,
                        Item={
                            "PK": _s(f"BUNDLE#{b['bundle_id']}"),
                            "SK": _s("META"),
                            "GSI1PK": _s(f"HUB#{b['hub_id']}"),
                            "GSI1SK": _s(f"BUNDLE#{b['bundle_id']}"),
                            "entityType": _s("BUNDLE"),
                            "bundleId": _s(b["bundle_id"]),
                            "hubId": _s(b["hub_id"]),
                            "itemType": _s(b["item_type"]),
                            "labelHi": _s(b["label_hi"]),
                            "tier": _s(b["tier"]),
                            "totalQty": _n(b["total_qty"]),
                            "availableQty": _n(b["available_qty"]),
                            "reservedQty": _n(b["reserved_qty"]),
                            "version": _n(b["version"]),
                        },
                    )

            # 2. Seed Rain Basera Shelters
            for sh in SEED_SHELTERS:
                ddb.put_item(
                    TableName=self.table_name,
                    Item={
                        "PK": _s(f"SHELTER#{sh['shelter_id']}"),
                        "SK": _s("META"),
                        "GSI1PK": _s("ENTITY#SHELTER"),
                        "GSI1SK": _s(sh["shelter_id"]),
                        "entityType": _s("SHELTER"),
                        "shelterId": _s(sh["shelter_id"]),
                        "name": _s(sh["name"]),
                        "nameHi": _s(sh["name_hi"]),
                        "zone": _s(sh["zone"]),
                        "lat": _n(sh["lat"]),
                        "lon": _n(sh["lon"]),
                        "capacity": _n(sh["capacity"]),
                        "occupancy": _n(sh["occupancy"]),
                        "blanketsNeeded": _n(sh["blankets_needed"]),
                        "blanketsDelivered": _n(sh["blankets_delivered"]),
                        "baselineTempC": _n(sh["baseline_temp_c"]),
                        "baselineWindKmh": _n(sh["baseline_wind_kmh"]),
                        "surgeActive": _b(False),
                    },
                )

            # 3. Seed Volunteers
            for vol in SEED_VOLUNTEERS:
                ddb.put_item(
                    TableName=self.table_name,
                    Item={
                        "PK": _s(f"VOLUNTEER#{vol['volunteer_id']}"),
                        "SK": _s("META"),
                        "GSI1PK": _s("ENTITY#VOLUNTEER"),
                        "GSI1SK": _s(vol["volunteer_id"]),
                        "entityType": _s("VOLUNTEER"),
                        "volunteerId": _s(vol["volunteer_id"]),
                        "name": _s(vol["name"]),
                        "role": _s(vol["role"]),
                        "verified": _b(vol["verified"]),
                        "vehicleType": _s(vol["vehicle_type"]),
                        "vehicleCapacity": _n(vol["vehicle_capacity"]),
                        "zone": _s(vol["zone"]),
                        "phoneMasked": _s(vol["phone_masked"]),
                    },
                )

            # 4. Seed 1 active in-transit scooter run
            c = build_initial_active_claim()
            self._put_claim_item(ddb, c)

        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="BatchSeedWinterReliefGraph",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary="Seeded 4 Delhi-NCR hubs, 9 bundles, 5 Rain Basera shelters, 5 volunteers, 1 live run",
            details={"table": self.table_name},
        )

    def _put_claim_item(self, ddb, c: dict[str, Any]) -> None:
        item: dict[str, Any] = {
            "PK": _s(f"CLAIM#{c['claim_id']}"),
            "SK": _s("META"),
            "GSI1PK": _s("ENTITY#CLAIM"),
            "GSI1SK": _s(f"{c['created_at']}#{c['claim_id']}"),
            "entityType": _s("CLAIM"),
            "claimId": _s(c["claim_id"]),
            "bundleId": _s(c["bundle_id"]),
            "hubId": _s(c["hub_id"]),
            "hubName": _s(c["hub_name"]),
            "shelterId": _s(c["shelter_id"]),
            "shelterName": _s(c["shelter_name"]),
            "volunteerId": _s(c["volunteer_id"]),
            "volunteerName": _s(c["volunteer_name"]),
            "itemType": _s(c["item_type"]),
            "quantity": _n(c["quantity"]),
            "status": _s(c["status"]),
            "createdAt": _s(c["created_at"]),
            "leaseExpiresAt": _s(c["lease_expires_at"]),
            "ttlEpoch": _n(c["ttl_epoch"]),
            "sagaExecutionId": _s(c["saga_execution_id"]),
            "sagaState": _s(c["saga_state"]),
            "hubLat": _n(c["hub_lat"]),
            "hubLon": _n(c["hub_lon"]),
            "shelterLat": _n(c["shelter_lat"]),
            "shelterLon": _n(c["shelter_lon"]),
        }
        if c.get("rerouted_from_shelter_id"):
            item["reroutedFromShelterId"] = _s(c["rerouted_from_shelter_id"])
            item["reroutedFromShelterName"] = _s(c["rerouted_from_shelter_name"] or "")
            item["rerouteReason"] = _s(c["reroute_reason"] or "")
        ddb.put_item(TableName=self.table_name, Item=item)

    def _parse_bundle(self, item: dict[str, Any]) -> Bundle:
        return Bundle(
            bundle_id=_get_s(item, "bundleId"),
            hub_id=_get_s(item, "hubId"),
            item_type=_get_s(item, "itemType"),
            label_hi=_get_s(item, "labelHi"),
            tier=_get_s(item, "tier", "STANDARD"),  # type: ignore[arg-type]
            total_qty=_get_i(item, "totalQty"),
            available_qty=_get_i(item, "availableQty"),
            reserved_qty=_get_i(item, "reservedQty"),
            version=_get_i(item, "version", 1),
        )

    def _parse_claim(self, item: dict[str, Any]) -> ClaimRecord:
        return ClaimRecord(
            claim_id=_get_s(item, "claimId"),
            bundle_id=_get_s(item, "bundleId"),
            hub_id=_get_s(item, "hubId"),
            hub_name=_get_s(item, "hubName"),
            shelter_id=_get_s(item, "shelterId"),
            shelter_name=_get_s(item, "shelterName"),
            volunteer_id=_get_s(item, "volunteerId"),
            volunteer_name=_get_s(item, "volunteerName"),
            item_type=_get_s(item, "itemType"),
            quantity=_get_i(item, "quantity"),
            status=_get_s(item, "status"),  # type: ignore[arg-type]
            created_at=_get_s(item, "createdAt"),
            lease_expires_at=_get_s(item, "leaseExpiresAt"),
            ttl_epoch=_get_i(item, "ttlEpoch"),
            saga_execution_id=_get_s(item, "sagaExecutionId"),
            saga_state=_get_s(item, "sagaState"),
            rerouted_from_shelter_id=_get_s(item, "reroutedFromShelterId") or None,
            rerouted_from_shelter_name=_get_s(item, "reroutedFromShelterName") or None,
            reroute_reason=_get_s(item, "rerouteReason") or None,
            hub_lat=_get_f(item, "hubLat"),
            hub_lon=_get_f(item, "hubLon"),
            shelter_lat=_get_f(item, "shelterLat"),
            shelter_lon=_get_f(item, "shelterLon"),
        )

    def get_bundle(self, bundle_id: str) -> Bundle:
        ddb = self._ddb()
        resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"BUNDLE#{bundle_id}"), "SK": _s("META")},
        )
        item = resp.get("Item")
        if not item:
            raise NotFoundError(f"Bundle {bundle_id} not found")
        return self._parse_bundle(item)

    def get_hub_meta(self, hub_id: str) -> dict[str, Any]:
        ddb = self._ddb()
        resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"HUB#{hub_id}"), "SK": _s("META")},
        )
        item = resp.get("Item")
        if not item:
            raise NotFoundError(f"Hub {hub_id} not found")
        return item

    def get_volunteer(self, volunteer_id: str) -> Volunteer:
        ddb = self._ddb()
        resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"VOLUNTEER#{volunteer_id}"), "SK": _s("META")},
        )
        item = resp.get("Item")
        if not item:
            raise NotFoundError(f"Volunteer {volunteer_id} not found")
        active = sum(
            1
            for c in self.list_claims()
            if c.volunteer_id == volunteer_id
            and c.status in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT")
        )
        return Volunteer(
            volunteer_id=_get_s(item, "volunteerId"),
            name=_get_s(item, "name"),
            role=_get_s(item, "role"),  # type: ignore[arg-type]
            verified=_get_b(item, "verified"),
            vehicle_type=_get_s(item, "vehicleType"),
            vehicle_capacity=_get_i(item, "vehicleCapacity"),
            zone=_get_s(item, "zone"),
            phone_masked=_get_s(item, "phoneMasked"),
            active_claims=active,
        )

    def get_claim(self, claim_id: str) -> ClaimRecord:
        ddb = self._ddb()
        resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"CLAIM#{claim_id}"), "SK": _s("META")},
        )
        item = resp.get("Item")
        if not item:
            raise NotFoundError(f"Claim {claim_id} not found")
        return self._parse_claim(item)

    def list_claims(self) -> list[ClaimRecord]:
        items = self._scan_all()
        claims = [self._parse_claim(i) for i in items if _get_s(i, "entityType") == "CLAIM"]
        claims.sort(key=lambda c: c.created_at, reverse=True)
        return claims

    def list_full_graph(self) -> tuple[list[CollectionHub], list[Shelter], list[Volunteer], list[ClaimRecord]]:
        items = self._scan_all()
        hubs_map: dict[str, CollectionHub] = {}
        bundles: list[Bundle] = []
        shelter_items: list[dict[str, Any]] = []
        volunteer_items: list[dict[str, Any]] = []
        claims: list[ClaimRecord] = []

        for item in items:
            etype = _get_s(item, "entityType")
            if etype == "HUB":
                h = CollectionHub(
                    hub_id=_get_s(item, "hubId"),
                    name=_get_s(item, "name"),
                    name_hi=_get_s(item, "nameHi"),
                    zone=_get_s(item, "zone"),
                    lat=_get_f(item, "lat"),
                    lon=_get_f(item, "lon"),
                    address=_get_s(item, "address"),
                    bundles=[],
                )
                hubs_map[h.hub_id] = h
            elif etype == "BUNDLE":
                bundles.append(self._parse_bundle(item))
            elif etype == "SHELTER":
                shelter_items.append(item)
            elif etype == "VOLUNTEER":
                volunteer_items.append(item)
            elif etype == "CLAIM":
                claims.append(self._parse_claim(item))

        for b in sorted(bundles, key=lambda x: (x.tier != "STANDARD", x.bundle_id)):
            if b.hub_id in hubs_map:
                hubs_map[b.hub_id].bundles.append(b)

        claims.sort(key=lambda c: c.created_at, reverse=True)
        in_transit_by_shelter: dict[str, int] = {}
        active_by_vol: dict[str, int] = {}
        for c in claims:
            if c.status in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT"):
                in_transit_by_shelter[c.shelter_id] = in_transit_by_shelter.get(c.shelter_id, 0) + c.quantity
                active_by_vol[c.volunteer_id] = active_by_vol.get(c.volunteer_id, 0) + 1

        shelters: list[Shelter] = []
        for item in shelter_items:
            sid = _get_s(item, "shelterId")
            lat = _get_f(item, "lat")
            lon = _get_f(item, "lon")
            weather = weather_service.get_weather(
                shelter_id=sid,
                lat=lat,
                lon=lon,
                baseline_temp_c=_get_f(item, "baselineTempC", 5.5),
                baseline_wind_kmh=_get_f(item, "baselineWindKmh", 10.0),
            )
            needed = _get_i(item, "blanketsNeeded")
            delivered = _get_i(item, "blanketsDelivered")
            in_transit = in_transit_by_shelter.get(sid, 0)
            deficit = max(0, needed - delivered - in_transit)
            occ = _get_i(item, "occupancy")
            cap = _get_i(item, "capacity")
            surge_active = _get_b(item, "surgeActive")
            score, level = compute_urgency_score(deficit, occ, cap, weather.wind_chill_c, surge_active)
            shelters.append(
                Shelter(
                    shelter_id=sid,
                    name=_get_s(item, "name"),
                    name_hi=_get_s(item, "nameHi"),
                    zone=_get_s(item, "zone"),
                    lat=lat,
                    lon=lon,
                    capacity=cap,
                    occupancy=occ,
                    blankets_needed=needed,
                    blankets_delivered=delivered,
                    in_transit_qty=in_transit,
                    deficit=deficit,
                    urgency_score=score,
                    urgency_level=level,  # type: ignore[arg-type]
                    weather=weather,
                    surge_active=surge_active,
                )
            )

        shelters.sort(key=lambda s: s.urgency_score, reverse=True)

        volunteers = [
            Volunteer(
                volunteer_id=_get_s(item, "volunteerId"),
                name=_get_s(item, "name"),
                role=_get_s(item, "role"),  # type: ignore[arg-type]
                verified=_get_b(item, "verified"),
                vehicle_type=_get_s(item, "vehicleType"),
                vehicle_capacity=_get_i(item, "vehicleCapacity"),
                zone=_get_s(item, "zone"),
                phone_masked=_get_s(item, "phoneMasked"),
                active_claims=active_by_vol.get(_get_s(item, "volunteerId"), 0),
            )
            for item in volunteer_items
        ]
        volunteers.sort(key=lambda v: (v.role != "NIGHT_CAPTAIN", not v.verified, v.name))

        hubs = sorted(hubs_map.values(), key=lambda h: h.hub_id)
        return hubs, shelters, volunteers, claims

    def atomic_claim_bundle(
        self,
        volunteer: Volunteer,
        bundle_id: str,
        shelter_id: str,
        quantity: int,
        lease_seconds: int,
        expected_version: int | None = None,
    ) -> tuple[ClaimRecord, int, int]:
        """Executes REAL DynamoDB TransactWriteItems with Optimistic Concurrency Control.

        Two volunteers claiming the same bundle simultaneously at version V:
          - Transaction 1 succeeds: decrements availableQty, increments reservedQty, sets version = V + 1, inserts Claim.
          - Transaction 2 FAILS atomically with TransactionCanceledException (ConditionalCheckFailed).
        """
        t0 = time.perf_counter()
        ddb = self._ddb()

        # Fetch metadata BEFORE locking so concurrent contenders read the same initial version if not passed
        bundle = self.get_bundle(bundle_id)
        target_version = expected_version if expected_version is not None else bundle.version
        hub_item = self.get_hub_meta(bundle.hub_id)
        shelter_resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"SHELTER#{shelter_id}"), "SK": _s("META")},
        )
        shelter_item = shelter_resp.get("Item")
        if not shelter_item:
            raise NotFoundError(f"Shelter {shelter_id} not found")

        now = datetime.now(timezone.utc)
        expires = now + timedelta(seconds=lease_seconds)
        claim_id = f"CLM-{uuid.uuid4().hex[:6].upper()}"
        saga_id = f"sfn-lease-{claim_id}"

        claim_item = {
            "PK": _s(f"CLAIM#{claim_id}"),
            "SK": _s("META"),
            "GSI1PK": _s("ENTITY#CLAIM"),
            "GSI1SK": _s(f"{now.isoformat()}#{claim_id}"),
            "entityType": _s("CLAIM"),
            "claimId": _s(claim_id),
            "bundleId": _s(bundle_id),
            "hubId": _s(bundle.hub_id),
            "hubName": _s(_get_s(hub_item, "name")),
            "shelterId": _s(shelter_id),
            "shelterName": _s(_get_s(shelter_item, "name")),
            "volunteerId": _s(volunteer.volunteer_id),
            "volunteerName": _s(volunteer.name),
            "itemType": _s(bundle.item_type),
            "quantity": _n(quantity),
            "status": _s("CLAIMED_IN_TRANSIT"),
            "createdAt": _s(now.isoformat()),
            "leaseExpiresAt": _s(expires.isoformat()),
            "ttlEpoch": _n(int(expires.timestamp())),
            "sagaExecutionId": _s(saga_id),
            "sagaState": _s("WaitForPickupLeaseWindow"),
            "hubLat": _n(_get_f(hub_item, "lat")),
            "hubLon": _n(_get_f(hub_item, "lon")),
            "shelterLat": _n(_get_f(shelter_item, "lat")),
            "shelterLon": _n(_get_f(shelter_item, "lon")),
        }

        condition_expr = "attribute_exists(PK) AND availableQty >= :qty AND version = :expectedVer"

        try:
            with aws_runtime.embedded_tx_lock:
                ddb.transact_write_items(
                    TransactItems=[
                        {
                            "Update": {
                                "TableName": self.table_name,
                                "Key": {"PK": _s(f"BUNDLE#{bundle_id}"), "SK": _s("META")},
                                "ConditionExpression": condition_expr,
                                "UpdateExpression": (
                                    "SET availableQty = availableQty - :qty, "
                                    "reservedQty = reservedQty + :qty, "
                                    "version = version + :one"
                                ),
                                "ExpressionAttributeValues": {
                                    ":qty": _n(quantity),
                                    ":expectedVer": _n(target_version),
                                    ":one": _n(1),
                                },
                            }
                        },
                        {
                            "Put": {
                                "TableName": self.table_name,
                                "Item": claim_item,
                                "ConditionExpression": "attribute_not_exists(PK)",
                            }
                        },
                    ]
                )
        except ClientError as exc:
            err_code = exc.response.get("Error", {}).get("Code", "TransactionCanceledException")
            latency = (time.perf_counter() - t0) * 1000
            aws_runtime.telemetry.record(
                service="DynamoDB",
                operation="TransactWriteItems(AtomicClaim)",
                status="CONFLICT",
                latency_ms=latency,
                summary=(
                    f"Optimistic lock rejected {volunteer.name} on {bundle_id} "
                    f"(expected v{target_version}, qty {quantity}) — zero double-claim!"
                ),
                details={
                    "bundleId": bundle_id,
                    "expectedVersion": target_version,
                    "requestedQty": quantity,
                    "condition": condition_expr,
                    "errorCode": err_code,
                },
            )
            raise OptimisticConflictError(
                f"Atomic conflict on {bundle_id}: another volunteer updated v{target_version} or stock depleted.",
                observed_version=target_version,
                error_code="ConditionalCheckFailedException",
            ) from exc

        updated = self.get_bundle(bundle_id)
        latency = (time.perf_counter() - t0) * 1000
        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="TransactWriteItems(AtomicClaim)",
            status="SUCCESS",
            latency_ms=latency,
            summary=(
                f"{volunteer.name} atomically claimed {quantity}x {bundle.item_type} "
                f"(v{target_version} -> v{updated.version}, rem={updated.available_qty})"
            ),
            details={
                "claimId": claim_id,
                "bundleId": bundle_id,
                "condition": condition_expr,
                "versionTransition": f"v{target_version} -> v{updated.version}",
                "remainingAvailableQty": updated.available_qty,
            },
        )
        return self._parse_claim(claim_item), updated.version, updated.available_qty

    def atomic_confirm_delivery(self, claim_id: str) -> ClaimRecord:
        """Atomically transitions claim -> DELIVERED, credits shelter delivered count, clears reserved stock."""
        t0 = time.perf_counter()
        ddb = self._ddb()
        claim = self.get_claim(claim_id)
        if claim.status not in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT"):
            raise OptimisticConflictError(
                f"Claim {claim_id} is already {claim.status}",
                observed_version=0,
            )

        with aws_runtime.embedded_tx_lock:
            ddb.transact_write_items(
                TransactItems=[
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"CLAIM#{claim_id}"), "SK": _s("META")},
                            "ConditionExpression": "#st IN (:s1, :s2)",
                            "UpdateExpression": "SET #st = :delivered, sagaState = :sagaDone",
                            "ExpressionAttributeNames": {"#st": "status"},
                            "ExpressionAttributeValues": {
                                ":s1": _s("CLAIMED_IN_TRANSIT"),
                                ":s2": _s("REROUTED_IN_TRANSIT"),
                                ":delivered": _s("DELIVERED"),
                                ":sagaDone": _s("LeaseCompletedSuccessfully"),
                            },
                        }
                    },
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"BUNDLE#{claim.bundle_id}"), "SK": _s("META")},
                            "ConditionExpression": "reservedQty >= :qty",
                            "UpdateExpression": "SET reservedQty = reservedQty - :qty, version = version + :one",
                            "ExpressionAttributeValues": {
                                ":qty": _n(claim.quantity),
                                ":one": _n(1),
                            },
                        }
                    },
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"SHELTER#{claim.shelter_id}"), "SK": _s("META")},
                            "UpdateExpression": "SET blanketsDelivered = blanketsDelivered + :qty",
                            "ExpressionAttributeValues": {":qty": _n(claim.quantity)},
                        }
                    },
                ]
            )

        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="TransactWriteItems(ConfirmDelivery)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=f"Confirmed {claim.quantity} units delivered to {claim.shelter_name} ({claim_id})",
            details={"claimId": claim_id, "shelterId": claim.shelter_id, "quantity": claim.quantity},
        )
        return self.get_claim(claim_id)

    def atomic_release_expired_lease(self, claim_id: str, reason: str = "LEASE_TTL_TIMEOUT") -> tuple[ClaimRecord, Bundle]:
        """Idempotent atomic rollback invoked by Step Functions Lease Reaper on pickup timeout."""
        t0 = time.perf_counter()
        ddb = self._ddb()
        claim = self.get_claim(claim_id)
        if claim.status not in ("CLAIMED_IN_TRANSIT", "REROUTED_IN_TRANSIT"):
            raise OptimisticConflictError(
                f"Cannot expire claim {claim_id}: already {claim.status}",
                observed_version=0,
            )

        with aws_runtime.embedded_tx_lock:
            ddb.transact_write_items(
                TransactItems=[
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"CLAIM#{claim_id}"), "SK": _s("META")},
                            "ConditionExpression": "#st IN (:s1, :s2)",
                            "UpdateExpression": "SET #st = :expired, sagaState = :sagaDone, rerouteReason = :reason",
                            "ExpressionAttributeNames": {"#st": "status"},
                            "ExpressionAttributeValues": {
                                ":s1": _s("CLAIMED_IN_TRANSIT"),
                                ":s2": _s("REROUTED_IN_TRANSIT"),
                                ":expired": _s("EXPIRED"),
                                ":sagaDone": _s("AtomicReleaseExpiredLease -> Completed"),
                                ":reason": _s(reason),
                            },
                        }
                    },
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"BUNDLE#{claim.bundle_id}"), "SK": _s("META")},
                            "ConditionExpression": "reservedQty >= :qty",
                            "UpdateExpression": (
                                "SET availableQty = availableQty + :qty, "
                                "reservedQty = reservedQty - :qty, "
                                "version = version + :one"
                            ),
                            "ExpressionAttributeValues": {
                                ":qty": _n(claim.quantity),
                                ":one": _n(1),
                            },
                        }
                    },
                ]
            )

        updated_claim = self.get_claim(claim_id)
        updated_bundle = self.get_bundle(claim.bundle_id)
        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="TransactWriteItems(LeaseRollback)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=(
                f"Lease expired for {claim_id} — atomically restored {claim.quantity} units "
                f"back to {claim.bundle_id} (avail={updated_bundle.available_qty}, v{updated_bundle.version})"
            ),
            details={
                "claimId": claim_id,
                "bundleId": claim.bundle_id,
                "restoredQty": claim.quantity,
                "newAvailableQty": updated_bundle.available_qty,
            },
        )
        return updated_claim, updated_bundle

    def atomic_reroute_claim(
        self,
        claim_id: str,
        target_shelter_id: str,
        reason: str,
    ) -> ClaimRecord:
        """Atomically re-assigns an in-transit volunteer's destination shelter mid-route."""
        t0 = time.perf_counter()
        ddb = self._ddb()
        claim = self.get_claim(claim_id)
        sh_resp = ddb.get_item(
            TableName=self.table_name,
            Key={"PK": _s(f"SHELTER#{target_shelter_id}"), "SK": _s("META")},
        )
        target_sh = sh_resp.get("Item")
        if not target_sh:
            raise NotFoundError(f"Shelter {target_shelter_id} not found")

        with aws_runtime.embedded_tx_lock:
            ddb.transact_write_items(
                TransactItems=[
                    {
                        "Update": {
                            "TableName": self.table_name,
                            "Key": {"PK": _s(f"CLAIM#{claim_id}"), "SK": _s("META")},
                            "ConditionExpression": "#st IN (:s1, :s2)",
                            "UpdateExpression": (
                                "SET #st = :rerouted, shelterId = :newSid, shelterName = :newSname, "
                                "shelterLat = :newLat, shelterLon = :newLon, "
                                "reroutedFromShelterId = :oldSid, reroutedFromShelterName = :oldSname, "
                                "rerouteReason = :reason"
                            ),
                            "ExpressionAttributeNames": {"#st": "status"},
                            "ExpressionAttributeValues": {
                                ":s1": _s("CLAIMED_IN_TRANSIT"),
                                ":s2": _s("REROUTED_IN_TRANSIT"),
                                ":rerouted": _s("REROUTED_IN_TRANSIT"),
                                ":newSid": _s(target_shelter_id),
                                ":newSname": _s(_get_s(target_sh, "name")),
                                ":newLat": _n(_get_f(target_sh, "lat")),
                                ":newLon": _n(_get_f(target_sh, "lon")),
                                ":oldSid": _s(claim.shelter_id),
                                ":oldSname": _s(claim.shelter_name),
                                ":reason": _s(reason),
                            },
                        }
                    }
                ]
            )

        updated = self.get_claim(claim_id)
        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="TransactWriteItems(MidRouteReroute)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=(
                f"Rerouted {claim.volunteer_name} ({claim_id}): "
                f"{claim.shelter_name} -> {updated.shelter_name}"
            ),
            details={"claimId": claim_id, "from": claim.shelter_id, "to": target_shelter_id},
        )
        return updated

    def apply_cold_wave_surge(
        self,
        shelter_id: str,
        drop_temp_c: float,
        extra_people: int,
        extra_blankets_needed: int,
    ) -> Shelter:
        """Mutates shelter demand in DynamoDB + sets extreme cold-wave wind-chill telemetry."""
        t0 = time.perf_counter()
        ddb = self._ddb()
        with aws_runtime.embedded_tx_lock:
            ddb.update_item(
                TableName=self.table_name,
                Key={"PK": _s(f"SHELTER#{shelter_id}"), "SK": _s("META")},
                ConditionExpression="attribute_exists(PK)",
                UpdateExpression=(
                    "SET occupancy = occupancy + :ppl, "
                    "blanketsNeeded = blanketsNeeded + :blnk, "
                    "surgeActive = :trueVal"
                ),
                ExpressionAttributeValues={
                    ":ppl": _n(extra_people),
                    ":blnk": _n(extra_blankets_needed),
                    ":trueVal": _b(True),
                },
            )

        weather_service.set_surge_weather(shelter_id, temp_c=drop_temp_c, wind_kmh=17.4)
        _, shelters, _, _ = self.list_full_graph()
        shelter = next(s for s in shelters if s.shelter_id == shelter_id)

        aws_runtime.telemetry.record(
            service="DynamoDB",
            operation="UpdateItem(ShelterColdWaveSurge)",
            status="SUCCESS",
            latency_ms=(time.perf_counter() - t0) * 1000,
            summary=(
                f"Cold-wave surge recorded at {shelter.name}: {drop_temp_c}°C, "
                f"+{extra_people} occupants, deficit={shelter.deficit}"
            ),
            details={
                "shelterId": shelter_id,
                "urgencyScore": shelter.urgency_score,
                "deficit": shelter.deficit,
            },
        )
        return shelter

    def find_alternative_bundle(
        self,
        excluded_bundle_id: str,
        min_qty: int,
        origin_lat: float,
        origin_lon: float,
        allow_emergency_reserve: bool = False,
    ) -> AlternativeSuggestion | None:
        """Finds the nearest alternate hub bundle with sufficient available stock on 409 conflict."""
        hubs, _, _, _ = self.list_full_graph()
        candidates: list[AlternativeSuggestion] = []
        for hub in hubs:
            dist = haversine_km(origin_lat, origin_lon, hub.lat, hub.lon)
            for b in hub.bundles:
                if b.bundle_id == excluded_bundle_id:
                    continue
                if b.tier == "EMERGENCY_RESERVE" and not allow_emergency_reserve:
                    continue
                if b.available_qty >= min_qty:
                    candidates.append(
                        AlternativeSuggestion(
                            bundle_id=b.bundle_id,
                            hub_id=hub.hub_id,
                            hub_name=hub.name,
                            item_type=b.item_type,
                            available_qty=b.available_qty,
                            distance_km=dist,
                            tier=b.tier,
                        )
                    )
        if not candidates:
            return None
        candidates.sort(key=lambda c: (c.distance_km, -c.available_qty))
        return candidates[0]


repo = DynamoDBRepository()
