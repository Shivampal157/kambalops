"""Configuration for KambalOps across Cloud AWS, LocalStack, and Embedded Moto modes."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _resolve_cedar_policy_path() -> Path:
    env_override = os.getenv("CEDAR_POLICY_PATH")
    if env_override:
        return Path(env_override)
    repo_policy = Path(__file__).resolve().parents[2] / "infra" / "cedar" / "kambalops.cedar"
    if repo_policy.exists():
        return repo_policy
    return Path(__file__).resolve().parent / "policies" / "kambalops.cedar"


@dataclass(frozen=True)
class Settings:
    aws_mode: str = os.getenv("AWS_MODE", "embedded").lower()  # embedded | localstack | cloud
    aws_region: str = os.getenv("AWS_DEFAULT_REGION", "ap-south-1")
    aws_endpoint_url: str | None = os.getenv("AWS_ENDPOINT_URL") or None
    table_name: str = os.getenv("TABLE_NAME", "kambalops-local")
    event_bus_name: str = os.getenv("EVENT_BUS_NAME", "kambalops-bus-local")
    alerts_topic_arn: str = os.getenv("ALERTS_TOPIC_ARN", "")
    lease_state_machine_arn: str = os.getenv("LEASE_STATE_MACHINE_ARN", "")
    bedrock_model_id: str = os.getenv(
        "BEDROCK_MODEL_ID", "apac.anthropic.claude-3-5-sonnet-20241022-v2:0"
    )
    default_lease_seconds: int = int(os.getenv("DEFAULT_LEASE_SECONDS", "1800"))
    cedar_policy_path: Path = _resolve_cedar_policy_path()


settings = Settings()
