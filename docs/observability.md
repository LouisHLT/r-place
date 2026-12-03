# Observability: Dashboards, Alerts & Metrics (Milestone 6)

This document describes the observability stack covering both the Kubernetes runner cluster and the event-driven serverless application, fulfilling GitHub Issues **#85**, **#86**, and **#87** (C08 §1–§3). Cloud Monitoring holds the dashboards below and every alert; Grafana ([ADR-0021](adr/0021-prometheus-and-grafana-for-monitoring.md)) shows the same data plus the runner metrics, from the JSON files in `infra/foundation/dashboards/`.

---

## 1. Application Dashboard (Issue #86)

The application dashboard (`serverless_app` in `infra/serverless/dashboards.tf`) provides real-time visibility into the health and performance of the serverless pixel canvas pipeline.

### Monitored Metrics
1. **Cloud Functions Invocations**: Requests per second, grouped by Cloud Run service (one line per function).
2. **Cloud Functions Errors (5xx)**: 5xx responses per second, grouped by service.
3. **Execution Latency**: 95th percentile request latency (ms), per service.
4. **Pub/Sub Queue Depth**: Undelivered messages, per subscription (`draw-worker-sub`, `snapshot-notifier-sub`, ...).
5. **Oldest Unacknowledged Message Age**: Age in seconds of the oldest message waiting, per subscription.
6. **Dead-Letter Queues**: Messages waiting in both inspection subscriptions, `pixel-draw-events-dlq-inspection` and `snapshot-ready-dlq-inspection`.
7. **Cloud Functions Instances**: `run.googleapis.com/container/instance_count` per service, to show scale-out under load and the return to zero.

The Grafana dashboard **Functions and gateway** (`infra/foundation/dashboards/serverless.json`) shows requests, error ratio, latency and instances per function, and the gateway requests.

---

## 2. Cluster & Runners Dashboard (Issue #85)

The Cloud Monitoring cluster dashboard (`google_monitoring_dashboard.cluster` in `infra/foundation/monitoring.tf`) shows GKE resource use and node autoscaling.

### Monitored Metrics
1. **Node Count by Node Pool**: The fixed `system-pool` (1 node) and the autoscaled `runner-pool` (0 to `runner_node_max_count` nodes, 2 in both environments).
2. **Node CPU / Memory Allocatable Utilization**: Per node.
3. **Container CPU Core Usage / Memory Working Set**: Per namespace (`arc-runners`, `arc-systems`, `kube-system`, ...).
4. **Container Restarts**: Per pod.

Runner activity (jobs waiting, runners busy) comes from Prometheus metrics of the runner controller and is shown only in the Grafana dashboard **Cluster and runners** (`infra/foundation/dashboards/cluster.json`, panels "Runner jobs" and "Runners"). At most `runner_max_count` runners (2) run at once.

---

## 3. Real-Time Alert Policies & Notification Channel (Issue #87)

Every policy emails each address in `alert_emails` (`<env>.tfvars` of each stack, one notification channel per address).

Serverless stack (`infra/serverless/alerts.tf`):

| Alert Policy | Threshold | Evaluated Metric | Action Required |
|---|---|---|---|
| **Cloud Functions High Error Rate** | 5xx rate > 0.05 req/s for 60s, per service | `run.googleapis.com/request_count` (5xx) | Inspect error logs filtered by `severity>=ERROR` in Cloud Logging. |
| **Pub/Sub Dead-Letter Queue Active Messages** | Any message published (> 0) | `pubsub.googleapis.com/topic/send_request_count` on `pixel-draw-events-dlq` or `snapshot-ready-dlq` | Inspect the payload in the matching `-dlq-inspection` subscription and review worker errors. |
| **Pub/Sub Draw Queue Backlog** | Oldest message age > 60s for 60s | `pubsub.googleapis.com/subscription/oldest_unacked_message_age` on `draw-worker-sub` | Check worker errors, instance scaling limits, or Firestore bottlenecks. |

Foundation stack (`infra/foundation/monitoring.tf`):

| Alert Policy | Threshold |
|---|---|
| Node CPU high | Allocatable utilization > 85% for 5 min |
| Node memory high | Allocatable utilization > 85% for 5 min |
| Container restarts | Restart rate > 0.05/s for 5 min, per pod |
| Runner jobs waiting | PromQL `(sum(gha_assigned_jobs) - sum(gha_running_jobs) > 0) or (sum(gha_busy_runners) >= sum(gha_max_runners))` for 8 min, a single query because a policy takes one PromQL condition: GitHub assigns at most `maxRunners` jobs, so a job held back by that ceiling only shows as a saturated pool (`disable_metric_validation = true`, as the metrics exist only once ARC exports them) |
| hello errors | Any 5xx on the `hello` function for 60s |

### Testing & Validation Runbook
To verify alert triggers during testing:
1. **Trigger DLQ Alert**: Publish a malformed JSON payload directly to `pixel-draw-events`. The worker answers 400, and after 5 delivery attempts the message moves to the DLQ, triggering the notification.
2. **Trigger 5xx Error Alert**: Send rapid requests to a function with an invalid configuration.
3. **Trigger Backlog Alert**: Run the burst load test (`tests/load/`) while worker max instances are constrained.
4. **Trigger Runner Alert**: Start the `runner-load-test` workflow with more jobs than `runner_max_count` (`jobs=3`, `minutes=10`). Both runners stay busy, so the second half of the query opens the incident after 8 minutes; the extra job is not counted in `gha_assigned_jobs` (checked on dev, 2026-12-02).

---

## 4. Load Testing & Scalability Demonstration (Issue #90, Decision #66)

The repository includes a burst load generator, run by hand, to show serverless scaling on the dashboards:
- **Load Generator Script**: [tests/load/burst-load.mjs](../tests/load/burst-load.mjs)
- **Detailed Runbook**: [docs/load-testing.md](load-testing.md)
- **Architectural Decision**: [ADR-0020 (Load Testing Tool and Scenarios)](adr/0020-load-testing-tool-and-scenarios.md)

Execute a quick dry-run (also covered by `npm test` through `tests/load/burst-load.test.mjs`):
```bash
npm run test:load
```
Execute a live burst against the deployed API Gateway:
```bash
node tests/load/burst-load.mjs --url "$GATEWAY_URL/draw" --token "$FIREBASE_ID_TOKEN" -c 20 -n 500 -b 9
```

---

## 5. Distributed Tracing with Cloud Trace (Issue #88, C08 §6)

Distributed tracing follows a single drawing action or command through the asynchronous pipeline:
`Web Browser / Discord ➔ API Gateway ➔ Proxy Function ➔ Pub/Sub ➔ Worker Function ➔ Firestore / GCS`.

Each function writes one span per request directly to the Cloud Trace API (v2 `batchWrite`, `src/trace.ts` in each function); there is no OpenTelemetry SDK. Spans are only exported on Cloud Run.

### W3C TraceContext Propagation
1. **W3C `traceparent` Standard**: `00-${traceId}-${spanId}-${flags}`.
2. **Root Span (`web-draw-proxy`)**:
   - The proxy reads an incoming `traceparent` (or the trace ID of `X-Cloud-Trace-Context`).
   - If absent, it mints a fresh 32-character hex trace ID; it always mints its own 16-character hex span ID.
   - Sets response headers `X-Correlation-ID: <id>` and `traceparent: 00-<trace_id>-<span_id>-01`.
   - Puts `traceParent` into the `EventEnvelope` and the `traceparent` message attribute, next to `correlationId`, `eventType` and `eventSource`.
3. **Child Span (`draw-worker`)**:
   - The worker decodes the Pub/Sub envelope and reads `envelope.traceParent`.
   - Keeps the same trace ID, uses the proxy's span ID as `parent_span_id`, and mints its own span ID:
     ```
     [web-draw-proxy /draw]
        └── [draw-worker pixel.draw]
     ```
   The Discord path works the same way (`discord-proxy /<command>` then `draw-worker discord.command`), and a `/snapshot` continues into `snapshot-notifier OBJECT_FINALIZE`.

### Linking with Cloud Logging
The JSON logs of the proxies and workers carry the same IDs:
```json
{
  "severity": "INFO",
  "message": "Processing event: pixel.draw from web",
  "function": "draw-worker",
  "correlationId": "corr-12345",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "logging.googleapis.com/trace": "projects/<project-id>/traces/4bf92f3577b34da6a3ce929d0e0e4736",
  "logging.googleapis.com/spanId": "00f067aa0ba902b7",
  "logging.googleapis.com/trace_sampled": true
}
```
In the Google Cloud Console, the trace icon next to a log line opens Cloud Trace on the matching trace. See [logging.md](logging.md).

### Cloud Infrastructure & Security Roles
- **Cloud Trace API (`cloudtrace.googleapis.com`)**: Enabled in `infra/serverless/apis.tf`.
- **Trace Agent IAM Role (`roles/cloudtrace.agent`)**: Granted in `infra/serverless/iam.tf` to the runtime service accounts of the functions (`fn-web-draw-proxy`, `fn-draw-worker`, `fn-discord-proxy`, `fn-snapshot-notifier`, `fn-auth-callback`, `fn-hello`).
