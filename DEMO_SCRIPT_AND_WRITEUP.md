# Demo Video Flow & Submission Notes

## 1. Recording the < 3-Minute Demo Video (Target ~2:35)
Speak naturally in your own words (don't read word-for-word like a script). Open the **live AWS Mumbai deployment** at **`https://g3emwecc1k.execute-api.ap-south-1.amazonaws.com`** at 100% zoom (and keep one tab open on your AWS Console in `ap-south-1` showing DynamoDB table `kambalops-prod` & Step Functions `kambalops-claim-lease-saga-prod` to flash for 5 seconds!).

1. **0:00 – 0:25 | Problem (Dispatch Board + Map)**
   - Briefly explain the real issue in winter blanket drives in Delhi: volunteers coordinate pickups on WhatsApp, two riders end up claiming the same bundle at a hub, dropped pickups leave stock stuck, and late-night cold drops at a shelter require diverting riders already on the road.
2. **0:25 – 0:55 | Atomic Inventory Locking (`Run 5x Concurrent Claim`)**
   - Point to DU North Campus stock (`40 avail`, `v1`).
   - Click **`Run 5x Concurrent Claim`**.
   - Show the modal: 5 threads hit DynamoDB `TransactWriteItems` on `v1` at the same instant. 1 request commits (`201`, stock `40 -> 15`, `v1 -> v2`), 4 get `409` with the nearest alternate hub.
3. **0:55 – 1:25 | Authorization Rules (`Cedar Policies` tab)**
   - Open **`Cedar Policies`**. Show `infra/cedar/kambalops.cedar` on the right.
   - Click **`Volunteer on Reserve (Deny)`** -> blocked by `@id("forbid-regular-volunteer-emergency-reserve")` in < 1 ms.
   - Click **`Night Captain on Reserve (Allow)`** -> allowed for Prachi Yadav.
4. **1:25 – 2:05 | Mid-Route Reroute (`Simulate 2.8°C Shelter Surge`)**
   - Note that Aarav (`CLM-INIT-101`) is currently carrying 25 blankets toward Jama Masjid shelter.
   - Click **`Simulate 2.8°C Shelter Surge`**.
   - Walk through the 4 Strands `@tool` calls: checks Open-Meteo wind-chill rankings, finds Aarav's active run, checks Cedar permission, updates DynamoDB destination to ISBT Kashmere Gate.
   - Click **`Play Hindi`** so judges hear the rider audio update.
5. **2:05 – 2:35 | Lease Expiry + AWS Logs + Tests**
   - Go back to **`Dispatch Board`**, click **`Expire Lease`** on an active claim to show Step Functions `LeaseReaper` returning those blankets back to hub stock.
   - Open **`AWS Logs`** tab for 5 seconds to show actual DynamoDB, Cedar, Strands, EventBridge, and Step Functions operations, and flash the terminal running `pytest -v` (12 passed).

---

## 2. Short Write-Up (for WeMakeDevs Submission Form)

**Live AWS Deployment (`ap-south-1` Mumbai)**  
https://g3emwecc1k.execute-api.ap-south-1.amazonaws.com

**What we built**  
KambalOps is a dispatch tool for winter blanket and jacket drives serving Delhi-NCR *Rain Basera* night shelters. During cold waves, volunteer groups struggle with two riders claiming the same bundle at a collection hub, unclaimed reservations staying locked when a rider drops out, and shelter needs shifting mid-route as night temperatures fall.

**How it works & the hard parts**  
- **Preventing double-claims**: Collection hub bundles and pickup claims live in a single-table DynamoDB schema. Claiming stock executes a `TransactWriteItems` call guarded by `availableQty >= :qty AND version = :expectedVer`. Under concurrent requests, only one transaction succeeds while conflicting requests receive HTTP 409 and the closest alternate hub with stock.
- **Operational guardrails**: Before mutating DynamoDB, requests are checked with AWS Cedar (`cedarpy`) against `kambalops.cedar` to verify volunteer KYC, cap quantities to scooter/van capacity, limit concurrent active claims, and restrict emergency sub-zero reserve kits to verified Night Captains.
- **Stalled pickup recovery**: Each claim starts an AWS Step Functions lease workflow (`claim_lease_saga.asl.json`). If delivery is not confirmed in time, `LeaseReaper` runs an idempotent conditional transaction that marks the lease expired and restores the blankets to the hub.
- **Mid-route rebalancing**: When Open-Meteo wind-chill data or shelter occupancy triggers a cold-wave surge on EventBridge, an AWS Strands Agents (`strands-agents`) workflow evaluates active riders headed to lower-priority shelters, checks Cedar authorization, updates the claim destination in DynamoDB, and generates a bilingual Hindi/English rider voice prompt with Amazon Polly SSML.

**AWS stack**  
DynamoDB (`TransactWriteItems`, GSI, TTL), Lambda, API Gateway (HTTP API), Step Functions, EventBridge, SNS, Amazon Polly, AWS SAM, AWS Strands Agents SDK, AWS Cedar, and LocalStack.
