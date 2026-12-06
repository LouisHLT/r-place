# Load Testing Runbook: Proving Serverless & Event Scalability (Issue #90)

This runbook describes how to execute, monitor, and interpret load tests against the collaborative pixel canvas platform. It fulfills GitHub Issue **#90**, satisfies **Decision #66 ([ADR-0020](adr/0020-load-testing-tool-and-scenarios.md))**, and gives the protocol to demonstrate the system's scalability on the dashboards.

---

## 1. Objectives & Architectural Context

Under load, the system relies on an asynchronous event-driven pipeline:
```
[Load Generator / Brush]
           │
           ▼
    [API Gateway] ──(401 without a valid Firebase ID token)
           │
           ▼
  [Web Draw Proxy] ──(Validation & Immediate 202 Accepted)
           │
           ▼
[Cloud Pub/Sub Topic] ──(Queues burst, absorbs spikes)
           │
     ┌─────┴────────────────┐
     ▼                      ▼
[Draw Worker]       [Dead-Letter Queue]
  (Autoscales,        (0 messages in healthy state)
   rate limit)
     │
     ▼
[Firestore Chunks] ──(LWW & Batched Deltas)
     │
     ▼
[Frontend] ◀──(SSE stream from the realtime service, zero polling)
```

The load test proves three critical scalability guarantees:
1. **Frontend / Gateway Ingress Stability**: The Web Draw Proxy scales horizontally on Cloud Run, acknowledging incoming requests in $< 100\text{ ms}$ with HTTP `202 Accepted`.
2. **Buffer Absorption**: Cloud Pub/Sub buffers hundreds to thousands of draw operations without dropped messages, shielding Firestore from write concurrency spikes.
3. **Elastic Worker Draining**: The Draw Worker scales out subscriber instances, drains the queue, updates the $64\times 64$ chunk documents using Last-Write-Wins (LWW), and keeps the Dead-Letter Queue (DLQ) at **0**.

---

## 2. Load Testing Tooling: `tests/load/burst-load.mjs`

The load generator is a native, zero-dependency Node.js tool located at [tests/load/burst-load.mjs](../tests/load/burst-load.mjs). It is run by hand; no workflow runs it. Its 9 unit tests ([tests/load/burst-load.test.mjs](../tests/load/burst-load.test.mjs)) run with the root `npm test`, which no CI workflow calls today.

Each request is `POST {"pixels": [...]}` with an `X-Correlation-Id` header (`trace-load-<time>-<id>`) and, with `--token`, `Authorization: Bearer <token>`. Any answer other than 202 counts as failed, and a live run exits with code 1 if any request failed.

### Command-Line Arguments

| Flag | Default | Description |
|---|:---:|---|
| `--url`, `--target-url` | `$GATEWAY_URL` or `http://localhost:8080/api/draw` | Target API Gateway or proxy draw endpoint |
| `-c`, `--concurrency` | `10` | Number of concurrent virtual worker streams |
| `-n`, `--requests` | `100` | Total number of requests to execute |
| `-d`, `--duration` | `undefined` | Optional test duration limit in seconds |
| `-b`, `--burst-size` | `81` (9×9 brush) | Pixels per stroke (clamped to 1–81). Each pixel is its **own request**, carrying 1 pixel, and the requests of a stroke are sent all at once, like the web brush: `-b 81` is a burst of 81 requests. `-n` counts requests, so pixels. |
| `--delay` | `20` ms | Delay between consecutive requests per worker stream |
| `--token` | `undefined` | Firebase ID token of a Discord-linked user, sent as a Bearer token (the gateway requires it on `/draw`) |
| `--dry-run` | `false` | Runs locally with simulated network latency and mock responses |
| `-o`, `--output` | `tests/load/load-report.json` | Path to export detailed metrics JSON summary |

---

## 3. How to Run the Load Test

### Scenario A: Local Dry-Run
Run without external cloud resources to verify concurrency scheduling and report generation (`npm run test:load` runs the same with `-c 5 -n 243 -b 81`):
```bash
node tests/load/burst-load.mjs --dry-run -c 10 -n 810 -b 81
```

### Scenario B: Local proxy
A local `web-draw-proxy` (`npm start --prefix app/functions/web-draw-proxy`, port 8080) has no gateway in front of it, so it gets no `X-Apigateway-Api-Userinfo` header and answers 401 to every request. A local run only exercises the rejection path; use Scenario A or C.

### Scenario C: Cloud Target (GCP Dev or Prd Gateway)
```bash
# Retrieve Gateway URL from Terraform outputs
cd infra/serverless
GATEWAY_URL=$(terraform output -raw gateway_url)

# 20 concurrent streams, each sending strokes of 81 one-pixel requests at once: 1,620 requests (1,620 pixels)
node ../../tests/load/burst-load.mjs \
  --url "${GATEWAY_URL}/draw" \
  --token "$TEST_AUTH_TOKEN" \
  -c 20 \
  -n 1620 \
  -b 81 \
  --output ../../tests/load/cloud-burst-report.json
```

All requests share one token, so one user. The proxy answers 202 to all of them, but the worker applies the per-user rate limit (20 pixels per minute by default) and drops the rest with a `Draw rejected: rate limit` warning. The scaling shows on the dashboards either way; to have the pixels drawn, raise that user's limit first with `/admin ratelimit`.

---

## 4. What to Watch on Dashboards

During and immediately following the test run, open the **Google Cloud Monitoring Dashboards** deployed via Terraform:

### 1. Serverless Application Dashboard (`serverless_app`)
Defined in [infra/serverless/dashboards.tf](../infra/serverless/dashboards.tf):

| Widget Title | Metric Monitored | What to Observe |
|---|---|---|
| **Cloud Functions Invocations** | `run.googleapis.com/request_count` | Sharp spike in requests matching the test concurrency |
| **Cloud Functions Errors (5xx)** | `request_count` with `response_code_class="5xx"` | Must remain at **0** (no unhandled exceptions) |
| **Cloud Functions Execution Latency (p95 ms)** | `run.googleapis.com/request_latencies` | Proxy latency stays low (it only publishes to Pub/Sub) |
| **Pub/Sub Queue Depth** | `pubsub.googleapis.com/subscription/num_undelivered_messages` | Rises sharply during the burst, then drains to 0 |
| **Oldest Unacked Message Age** | `pubsub.googleapis.com/subscription/oldest_unacked_message_age` | Stays low, showing the backlog is consumed |
| **Dead-Letter Queues** | Messages waiting in `pixel-draw-events-dlq-inspection` and `snapshot-ready-dlq-inspection` | **Strictly 0**. Any count $> 0$ means poisoned messages |
| **Cloud Functions Instances (scaling per function)** | `run.googleapis.com/container/instance_count` | Scale-out of `web-draw-proxy` and `draw-worker`, then back to 0 |

The Grafana dashboard **Functions and gateway** shows the same scaling, one line per function.

### 2. Cluster & Runners Dashboards
The Cloud Monitoring dashboard of [infra/foundation/monitoring.tf](../infra/foundation/monitoring.tf) and the Grafana
dashboard [infra/foundation/dashboards/cluster.json](../infra/foundation/dashboards/cluster.json) (ADR-0021).
The burst above does not touch the cluster. To load the runners, start the
[runner-load-test](../.github/workflows/runner-load-test.yml) workflow by hand (number of jobs, minutes per job,
scale set `arc-dev` or `arc-prd`) and record the nodes and pods with
[scripts/watch-runner-scaling.sh](../scripts/watch-runner-scaling.sh) `[interval-seconds] [output-file]`:
- **Nodes by pool**: `runner-pool` grows from 0 up to `runner_node_max_count` (2), then shrinks back to 0.
- **Runner jobs / Runners** (Grafana): at most `maxRunners` runners run at once. It is set from `runner_max_count`
  (2, in `infra/foundation/<env>.tfvars`) in [helm-arc.tf](../infra/foundation/helm-arc.tf), not in the values file;
  extra jobs wait in the queue.

---

## 5. What a Healthy Result Looks Like

A successful and healthy load test displays the following characteristics:

```
===============================================================
       SERVERLESS BURST LOAD TEST REPORT (Issue #90)
===============================================================
Mode:                 LIVE (Cloud Run Gateway)
Target URL:           https://canvas-gw-xxx.gateway.dev/api/draw
Concurrency:          20 concurrent streams
Burst Size:           9 pixels / stroke
Total Requests:       500
Successful (202):     500 (100%)
Rate Limited (429):   0
Failed / Errors:      0
Total Pixels Drawn:   4500 px
Total Duration:       5.82 s
Throughput (Reqs):    85.91 req/s
Throughput (Pixels):  773.19 pixels/s

--- Latency Percentiles (ms) ---
  Min:  32.10 ms
  p50:  68.45 ms
  p90:  112.30 ms
  p95:  134.12 ms
  p99:  178.60 ms
  Max:  210.40 ms
  Avg:  74.20 ms

--- Sample Correlation IDs (for Cloud Logging tracing) ---
  - trace-load-1795442541445-9f67f55c
  - trace-load-1795442541445-dd53c1de
===============================================================
```

### Healthy Criteria Checklist

To tick on a real run; no burst result is recorded in the repository yet.

- [ ] **Success Rate**: $\ge 98\%$ HTTP 202 Accepted.
- [ ] **Proxy Latency**: p95 $< 250\text{ ms}$.
- [ ] **Queue Draining**: Pub/Sub queue backlog returns to 0 within 60 seconds of test completion.
- [ ] **Zero DLQ**: No messages routed to `pixel-draw-events-dlq`.
- [ ] **No Ghost Pixels**: Firestore chunk documents contain valid pixel arrays, and all connected web frontends update through the realtime stream without requiring a browser refresh.

The sample report above is illustrative. The `Rate Limited (429)` line counts 429 answers, which this pipeline never returns (see below), so it stays at 0.

---

## 6. Failure Modes & Remediation

| Symptom | Probable Cause | Action / Runbook |
|---|---|---|
| **All 202, but few pixels drawn** | Per-user token bucket exhausted (20 pixels per minute by default). The proxy does not check it; the worker drops the draw and answers 200 to Pub/Sub, so nothing is retried | Expected with one token. Raise the limit with `/admin ratelimit`, or use several user tokens. Look for `Draw rejected: rate limit` warnings of `draw-worker`. |
| **HTTP 401 Unauthorized** | Missing, invalid or expired Firebase ID token (gateway), or a user that is not a Discord account (proxy) | Sign in again through Discord login and pass the new ID token in `--token`. |
| **HTTP 400 Bad Request** | Invalid pixel batch (coordinates 0–9999, `#rrggbb` color, 1–100 pixels) | The tool keeps `-b` within 1–20, but with `-c` above 99 its generated x coordinates go past 9999. Keep `-c` below 100. |
| **Pub/Sub backlog not draining** | Worker errors (500, retried) or scaling limit reached | Check Cloud Logging with `resource.labels.service_name="draw-worker" severity>=ERROR`. |
| **Messages appearing in DLQ** | Event schema mismatch or repeated worker failure (> 5 retries) | Inspect DLQ subscription. Use correlation ID from load report to find failed message trace in Cloud Logging. |
