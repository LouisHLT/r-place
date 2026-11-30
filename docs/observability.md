# Observability: Dashboards, Alerts & Metrics (Milestone 6)

This document describes the observability stack covering both the Kubernetes runner cluster and the event-driven serverless application, fulfilling GitHub Issues **#85**, **#86**, and **#87** (C08 §1–§3).

---

## 1. Application Dashboard (Issue #86)

The application dashboard (`infra/serverless/dashboards.tf`) provides real-time visibility into the health and performance of the serverless pixel canvas pipeline.

### Monitored Metrics
1. **Cloud Functions Invocations**: Rate of incoming requests (requests/sec) grouped by Cloud Run function (`web-draw-proxy`, `draw-worker`, `auth-callback`).
2. **Cloud Functions 5xx Errors**: Real-time error rate grouped by service.
3. **Execution Latency**: 95th percentile execution duration (ms) across all functions.
4. **Pub/Sub Queue Depth**: Number of unacknowledged messages pending processing in `pixel-draw-events` / `draw-worker-sub`.
5. **Oldest Unacknowledged Message Age**: Age in seconds of the oldest message waiting in the worker subscription queue.
6. **Dead-Letter Queue (DLQ) Activity**: Rate of poison pill messages pushed to `pixel-draw-events-dlq`.

---

## 2. Cluster & Runners Dashboard (Issue #85)

The cluster dashboard (`infra/foundation/dashboard_cluster.tf`) provides operators with immediate insight into GKE cluster resource allocation and GitHub Actions runner autoscaling.

### Monitored Metrics
1. **GKE Node Count by Pool**: Tracks horizontal node autoscaling between the fixed `default-pool` (system pods) and the dynamic `runner-pool` (0 to 5 nodes).
2. **ARC Runner Pod Activity**: Number of active running and pending runner pods in namespace `arc-runners`.
3. **CPU Utilization**: CPU cores allocated and used across namespaces (`arc-runners`, `kube-system`).
4. **Memory Working Set**: RAM consumption across namespaces.

---

## 3. Real-Time Alert Policies & Notification Channel (Issue #87)

Alert policies are provisioned via Terraform in `infra/serverless/alerts.tf` and deliver notifications via email (`quaduval@gmail.com`).

| Alert Policy | Threshold | Evaluated Metric | Action Required |
|---|---|---|---|
| **High Function 5xx Error Rate** | Error rate > 5% over 60s | `run.googleapis.com/request_count` (5xx) | Inspect error logs filtered by `severity>=ERROR` in Cloud Logging. |
| **Dead-Letter Queue (DLQ) Messages** | Message count > 0 | `pubsub.googleapis.com/topic/send_request_count` on DLQ | Inspect poison pill payload in DLQ subscription and review worker exception traces. |
| **Draw Queue Backlog Age** | Oldest message age > 60s | `pubsub.googleapis.com/subscription/oldest_unacked_message_age` | Check worker concurrency, instance scaling limits, or Firestore rate-limit bottlenecks. |

### Testing & Validation Runbook
To verify alert triggers during testing:
1. **Trigger DLQ Alert**: Publish a malformed JSON payload directly to `pixel-draw-events`. After 5 failed delivery attempts, the message moves to DLQ, triggering the notification.
2. **Trigger 5xx Error Alert**: Send rapid requests to a function with an invalid configuration.
3. **Trigger Backlog Alert**: Run the burst load test (`tests/load/`) while worker max instances are constrained.

---

## 4. Load Testing & Scalability Demonstration (Issue #90, Decision #66)

The platform includes an automated burst load testing tool to prove serverless scaling on Google Cloud Monitoring:
- **Load Generator Script**: [tests/load/burst-load.mjs](../tests/load/burst-load.mjs)
- **Detailed Runbook**: [docs/load-testing.md](load-testing.md)
- **Architectural Decision**: [ADR-0020 (Load Testing Tool and Scenarios)](adr/0020-load-testing-tool-and-scenarios.md)

Execute a quick dry-run:
```bash
npm run test:load
```
Execute a live burst against the deployed API Gateway:
```bash
node tests/load/burst-load.mjs --url "$GATEWAY_URL/draw" -c 20 -n 500 -b 9
```

---

## 5. Distributed Tracing with OpenTelemetry & Cloud Trace (Issue #88, C08 §6)

Distributed tracing enables operators and developers to follow a single drawing action or command through the asynchronous pipeline:
`Web Browser / Discord ➔ API Gateway ➔ Proxy Function ➔ Pub/Sub Message Broker ➔ Worker Function ➔ Firestore / GCS`.

### W3C TraceContext & Cloud Trace Propagation
1. **W3C `traceparent` Standard**: Traces adhere strictly to the W3C TraceContext specification (`00-${traceId}-${spanId}-${flags}`).
2. **Root Span Generation (`web-draw-proxy`)**:
   - The proxy inspects incoming headers for `traceparent` or Google's `X-Cloud-Trace-Context`.
   - If absent, it mints a fresh 32-character hex `trace_id` and 16-character hex `span_id`.
   - Sets response headers `X-Correlation-ID: <uuid>` and `traceparent: 00-<trace_id>-<span_id>-01`.
   - Injects `traceParent` into the `EventEnvelope` and Pub/Sub message attributes.
3. **Child Span Continuation (`draw-worker`)**:
   - The worker decodes the Pub/Sub envelope and extracts `envelope.traceParent`.
   - Inherits the exact same `trace_id` and links the proxy's `span_id` as `parent_span_id`.
   - Mints a dedicated `workerSpanId`, creating a parent-child span hierarchy visible in Google Cloud Trace:
     ```
     [web-draw-proxy:handleDraw]  (Root Span, ~25ms)
        └── [draw-worker:processDraw] (Child Span, ~45ms)
              ├── ChunkStore:applyBatch
              └── DeltaWriter:commit
     ```

### Bidirectional Linking with Cloud Logging
In accordance with Google Cloud Logging standards, structured JSON logs emitted by both services carry:
```json
{
  "severity": "INFO",
  "message": "Processing event: pixel.draw from web",
  "correlationId": "corr-12345",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "logging.googleapis.com/trace": "projects/teampasx-cloudnative-dev/traces/4bf92f3577b34da6a3ce929d0e0e4736",
  "logging.googleapis.com/spanId": "00f067aa0ba902b7",
  "logging.googleapis.com/trace_sampled": true
}
```
In Google Cloud Console, clicking the trace icon next to any log line immediately opens Cloud Trace with the correlated waterfall view.

### Cloud Infrastructure & Security Roles
- **Cloud Trace API (`cloudtrace.googleapis.com`)**: Declared and managed in `infra/serverless/apis.tf`.
- **Trace Agent IAM Role (`roles/cloudtrace.agent`)**: Granted in `infra/serverless/iam.tf` to all function runtime service accounts (`fn-web-draw-proxy`, `fn-draw-worker`, `fn-auth-callback`, `fn-hello`).


