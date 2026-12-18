"""Bootstrap KambalOps AWS resources against LocalStack or an AWS account."""

from __future__ import annotations

import os
import sys
import boto3
from botocore.exceptions import ClientError


def bootstrap() -> None:
    endpoint = os.getenv("AWS_ENDPOINT_URL", "http://localhost:4566")
    region = os.getenv("AWS_DEFAULT_REGION", "ap-south-1")
    table_name = os.getenv("TABLE_NAME", "kambalops-local")
    bus_name = os.getenv("EVENT_BUS_NAME", "kambalops-bus-local")

    kwargs = {
        "region_name": region,
        "endpoint_url": endpoint if endpoint else None,
        "aws_access_key_id": os.getenv("AWS_ACCESS_KEY_ID", "test"),
        "aws_secret_access_key": os.getenv("AWS_SECRET_ACCESS_KEY", "test"),
    }

    ddb = boto3.client("dynamodb", **kwargs)
    events = boto3.client("events", **kwargs)
    sns = boto3.client("sns", **kwargs)
    s3 = boto3.client("s3", **kwargs)

    # 1. Create DynamoDB Single-Table with GSI1 & TTL
    try:
        ddb.create_table(
            TableName=table_name,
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
        ddb.get_waiter("table_exists").wait(TableName=table_name)
        ddb.update_time_to_live(
            TableName=table_name,
            TimeToLiveSpecification={"Enabled": True, "AttributeName": "ttlEpoch"},
        )
        print(f"[OK] Created DynamoDB table: {table_name}")
    except ClientError as exc:
        if exc.response["Error"]["Code"] == "ResourceInUseException":
            print(f"[SKIP] DynamoDB table already exists: {table_name}")
        else:
            raise

    # 2. EventBridge custom event bus
    try:
        events.create_event_bus(Name=bus_name)
        print(f"[OK] Created EventBridge bus: {bus_name}")
    except ClientError as exc:
        if exc.response["Error"]["Code"] == "ResourceAlreadyExistsException":
            print(f"[SKIP] EventBridge bus already exists: {bus_name}")
        else:
            raise

    # 3. SNS topic
    topic = sns.create_topic(Name="kambalops-alerts-local")
    print(f"[OK] SNS alerts topic ready: {topic['TopicArn']}")

    # 4. S3 bucket for voice alert audio / exports
    try:
        s3.create_bucket(
            Bucket="kambalops-assets-local",
            CreateBucketConfiguration={"LocationConstraint": region},
        )
        print("[OK] Created S3 bucket: kambalops-assets-local")
    except ClientError:
        print("[SKIP] S3 bucket already exists: kambalops-assets-local")


if __name__ == "__main__":
    bootstrap()
    sys.exit(0)
