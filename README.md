# KambalOps

Winter blanket & jacket dispatch coordinator for Delhi-NCR night shelters (*Rain Basera*), built for **WinterHacks 2026** (WeMakeDevs x AWS Builder Center).

- **Live Deployment (`ap-south-1` Mumbai)**: https://g3emwecc1k.execute-api.ap-south-1.amazonaws.com
- **Team**: Prachi Yadav (`@prachiyadav`), Shivam Pal (`@shivampal157`), Dharmendra Rajpurohit (`@dharmendra`)

## Motivation

During December–January cold nights in Delhi, volunteer groups collect donated blankets across campus/community points and deliver them on scooters to nearby *Rain Basera* shelters. Coordinating pickups over WhatsApp groups usually runs into three failure modes:

1. **Duplicate claims on the same stock**: two volunteers claim the last 30 blankets at a collection point at the same time, and one rider travels there to find nothing left.
2. **Stalled pickups locking inventory**: a volunteer claims a bundle, gets delayed or drops out, and those blankets stay marked "taken" instead of going back into the available pool.
3. **Mid-route shelter demand spikes**: temperature drops further or a shelter fills up late at night while active riders are already heading toward better-supplied shelters.

KambalOps models hub stock as versioned items in DynamoDB, guards pickups with Cedar policies, expires stalled leases through a Step Functions workflow, and uses a Strands tool-calling agent to divert active riders when a shelter's wind-chill deficit spikes.

## Architecture

```mermaid
flowchart LR
    UI["React + Leaflet Dispatch UI"] --> APIGW["API Gateway (HTTP API)"]
    APIGW --> API["Lambda (FastAPI + Mangum)"]
    API --> CEDAR["AWS Cedar (cedarpy)"]
    API --> DDB[("DynamoDB Single-Table\nTransactWriteItems + TTL")]
    API --> SFN["Step Functions\nClaimLeaseStateMachine"]
    SFN --> REAPER["LeaseReaper Lambda"]
    REAPER --> DDB
    WX["Open-Meteo Weather API"] --> API
    API --> EB["EventBridge Custom Bus"]
    EB --> AGENT["Strands Agents SDK\nCold-Wave Rebalancer"]
    AGENT --> CEDAR
    AGENT --> DDB
    AGENT --> POLLY["Amazon Polly (hi-IN / en-IN SSML)"]
    AGENT --> SNS["Amazon SNS"]
```

## AWS Components Used

- **Amazon DynamoDB** (`backend/app/dynamodb_repo.py`): Single-table schema (`HUB#`, `BUNDLE#`, `SHELTER#`, `VOLUNTEER#`, `CLAIM#` with `GSI1`). Claims use `TransactWriteItems` with `ConditionExpression: attribute_exists(PK) AND availableQty >= :qty AND version = :expectedVer`. Conflicting callers get HTTP `409` along with the closest alternative hub by Haversine distance.
- **AWS Cedar (`cedarpy`)** (`infra/cedar/kambalops.cedar`, `backend/app/cedar_authz.py`): Evaluates authorization rules before state changes (KYC check, vehicle capacity limit, max 2 concurrent leases for standard volunteers, `NIGHT_CAPTAIN` requirement for `EMERGENCY_RESERVE` stock).
- **AWS Strands Agents SDK (`strands-agents`)** (`backend/app/strands_dispatcher.py`): Defines `@tool` functions to rank shelter urgency, inspect active scooter leases, check Cedar reroute permission, and update destination shelters mid-route. Uses `BedrockModel` in cloud mode with a deterministic local tool-runner fallback when Bedrock credentials are not configured.
- **AWS Step Functions** (`infra/stepfunctions/claim_lease_saga.asl.json`, `backend/app/lease_saga.py`): Waits for the pickup lease window and runs `LeaseReaperFunction` to return unclaimed units if delivery wasn't completed. Rollback checks `#st IN (:s1, :s2)` so duplicate triggers cannot double-credit inventory.
- **Amazon EventBridge & SNS** (`backend/app/aws_clients.py`): Publishes claim, surge, reroute, and lease-expiry events.
- **Amazon Polly** (`backend/app/voice_service.py`): Builds bilingual Hindi/English (`Aditi`) SSML prompts for hands-free rider updates (falls back to browser Web Speech synthesis locally).
- **AWS SAM & LocalStack** (`infra/template.yaml`, `docker-compose.yml`): Full CloudFormation/SAM template for `ap-south-1` deployment plus LocalStack compose setup.

## Running Locally

### Option 1: Direct local run (no Docker or AWS credentials needed)
Uses `boto3` against an in-process Moto backend alongside `cedarpy`, `strands-agents`, and live Open-Meteo weather:

```powershell
cd backend
uv sync

cd ..\frontend
npm install
npm run build

cd ..
.\start_kambalops.ps1
```
Open `http://127.0.0.1:8000`.

### Option 2: LocalStack (Docker)
```bash
docker compose up --build
```
Or against an existing LocalStack container on port `4566`:
```powershell
.\start_kambalops.ps1 -LocalStack
```

### Option 3: Deploy to AWS (`ap-south-1`)
```bash
cd infra
sam build --template-file template.yaml
sam deploy --guided
```
After deployment, build the frontend with `VITE_API_BASE_URL` set to the `ApiEndpoint` stack output and sync `frontend/dist/` to `FrontendBucketName`.

## Running Tests

```powershell
cd backend
.\.venv\Scripts\pytest.exe -v
```
Covers:
- 10-thread barrier-synchronized `TransactWriteItems` race condition test (verifies 1 commit, 9 HTTP `409` responses, exact remaining stock)
- All 7 Cedar permit/forbid rules
- Step Functions lease expiry rollback and double-expiry idempotency
- Cold-wave shelter surge reroute flow and delivery confirmation
