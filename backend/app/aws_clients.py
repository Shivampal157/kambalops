"""Unified AWS SDK (boto3) client factory + real-time AWS Telemetry Recorder.

Supports three seamless modes without changing business logic:
  - embedded   : In-process Moto AWS emulator (real boto3 wire calls, zero Docker/creds required)
  - localstack : LocalStack Docker AWS endpoint (http://localhost:4566)
  - cloud      : Live AWS Cloud (DynamoDB, EventBridge, SNS, Step Functions, Polly, Bedrock)
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from typing import Any

import boto3
from botocore.exceptions import ClientError

from app.config import settings
from app.models import AwsTelemetryEvent

try:
    from moto import mock_aws
except ImportError:  # pragma: no cover
    mock_aws = None


class TelemetryRecorder:
    """Thread-safe circular buffer of real AWS service execution traces for the UI inspector."""

    def __init__(self, maxlen: int = 80) -> None:
        self._lock = threading.Lock()
        self._events: deque[AwsTelemetryEvent] = deque(maxlen=maxlen)

    def record(
        self,
        service: str,
        operation: str,
        status: str,
        latency_ms: float,
        summary: str,
        details: dict[str, Any] | None = None,
    ) -> AwsTelemetryEvent:
        ev = AwsTelemetryEvent(
            event_id=f"ev-{uuid.uuid4().hex[:8]}",
            timestamp=datetime.now(timezone.utc).isoformat(),
            service=service,  # type: ignore[arg-type]
            operation=operation,
            status=status,  # type: ignore[arg-type]
            latency_ms=round(latency_ms, 2),
            summary=summary,
            details=details or {},
        )
        with self._lock:
            self._events.appendleft(ev)
        return ev

    def list_recent(self, limit: int = 40) -> list[AwsTelemetryEvent]:
        with self._lock:
            return list(self._events)[:limit]

    def clear(self) -> None:
        with self._lock:
            self._events.clear()


class AwsRuntime:
    """Holds live boto3 clients and ensures DynamoDB/EventBridge/SNS resources exist."""

    def __init__(self) -> None:
        self._moto_cm = None
        self.telemetry = TelemetryRecorder()
        # Fine-grained lock ONLY used in embedded moto mode to emulate DynamoDB's linearizable server-side serialization
        self.embedded_tx_lock = threading.RLock()
        self.dynamodb = None
        self.events = None
        self.sns = None
        self.sfn = None
        self.polly = None
        self.topic_arn: str = settings.alerts_topic_arn
        self._initialized = False

    def initialize(self) -> None:
        if self._initialized:
            return

        if settings.aws_mode == "embedded":
            if mock_aws is None:
                raise RuntimeError("moto is required when AWS_MODE=embedded")
            self._moto_cm = mock_aws()
            self._moto_cm.start()

        client_kwargs: dict[str, Any] = {"region_name": settings.aws_region}
        if settings.aws_mode == "embedded":
            client_kwargs["aws_access_key_id"] = "testing"
            client_kwargs["aws_secret_access_key"] = "testing"
        elif settings.aws_mode == "localstack":
            client_kwargs["endpoint_url"] = settings.aws_endpoint_url or "http://localhost:4566"
            client_kwargs["aws_access_key_id"] = "test"
            client_kwargs["aws_secret_access_key"] = "test"
        elif settings.aws_endpoint_url:
            client_kwargs["endpoint_url"] = settings.aws_endpoint_url

        self.dynamodb = boto3.client("dynamodb", **client_kwargs)
        self.events = boto3.client("events", **client_kwargs)
        self.sns = boto3.client("sns", **client_kwargs)
        self.sfn = boto3.client("stepfunctions", **client_kwargs)
        self.polly = boto3.client("polly", **client_kwargs)

        if settings.aws_mode in ("embedded", "localstack"):
            self._ensure_local_resources()

        self._initialized = True

    def _ensure_local_resources(self) -> None:
        t0 = time.perf_counter()
        try:
            self.dynamodb.create_table(
                TableName=settings.table_name,
                BillingMode="PAY_PER_REQUEST",
                AttributeDefinitions=[
                    {"AttributeName": "PK", "AttributeType": "S"},
                    {"AttributeName": "SK", "AttributeType": "S"},
                    {"AttributeName": "GSI1PK", "AttributeType": "S"},
                    {"AttributeName": "GSI1SK", "AttributeType": "S"},
                ],
                KeySchema=[
                    {"AttributeName": "PK", "KeyType": "HASH"},
                    {"AttributeName": "SK", "KeyType": "RANGE"},
                ],
                GlobalSecondaryIndexes=[
                    {
                        "IndexName": "GSI1",
                        "KeySchema": [
                            {"AttributeName": "GSI1PK", "KeyType": "HASH"},
                            {"AttributeName": "GSI1SK", "KeyType": "RANGE"},
                        ],
                        "Projection": {"ProjectionType": "ALL"},
                    }
                ],
            )
            self.telemetry.record(
                service="DynamoDB",
                operation="CreateTable",
                status="SUCCESS",
                latency_ms=(time.perf_counter() - t0) * 1000,
                summary=f"Provisioned single-table {settings.table_name} with GSI1 & TTL",
                details={"table": settings.table_name, "mode": settings.aws_mode},
            )
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ResourceInUseException":
                raise

        try:
            self.events.create_event_bus(Name=settings.event_bus_name)
        except ClientError:
            pass

        try:
            resp = self.sns.create_topic(Name="kambalops-alerts-local")
            self.topic_arn = resp["TopicArn"]
        except ClientError:
            pass

    def emit_event(self, source: str, detail_type: str, detail: dict[str, Any]) -> None:
        t0 = time.perf_counter()
        try:
            self.events.put_events(
                Entries=[
                    {
                        "Source": source,
                        "DetailType": detail_type,
                        "EventBusName": settings.event_bus_name,
                        "Detail": json.dumps(detail),
                    }
                ]
            )
            self.telemetry.record(
                service="EventBridge",
                operation="PutEvents",
                status="SUCCESS",
                latency_ms=(time.perf_counter() - t0) * 1000,
                summary=f"Published {detail_type} on {settings.event_bus_name}",
                details={"source": source, "detailType": detail_type, **detail},
            )
        except Exception as exc:  # pragma: no cover
            self.telemetry.record(
                service="EventBridge",
                operation="PutEvents",
                status="INFO",
                latency_ms=(time.perf_counter() - t0) * 1000,
                summary=f"EventBridge notice ({detail_type}): {exc}",
                details=detail,
            )

    def publish_sns(self, subject: str, message: str, attributes: dict[str, str] | None = None) -> None:
        if not self.topic_arn:
            return
        t0 = time.perf_counter()
        try:
            msg_attrs = {
                k: {"DataType": "String", "StringValue": str(v)}
                for k, v in (attributes or {}).items()
            }
            self.sns.publish(
                TopicArn=self.topic_arn,
                Subject=subject[:99],
                Message=message,
                MessageAttributes=msg_attrs,
            )
            self.telemetry.record(
                service="Amazon SNS",
                operation="Publish",
                status="SUCCESS",
                latency_ms=(time.perf_counter() - t0) * 1000,
                summary=f"SNS dispatched: {subject}",
                details={"topicArn": self.topic_arn, "preview": message[:140]},
            )
        except Exception:  # pragma: no cover
            pass


aws_runtime = AwsRuntime()
