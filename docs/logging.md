# Structured Logging and Correlation ID Tracing (Issue #89)

This document describes the structured logging format, log correlation, credential redaction, and saved Cloud Logging queries, fulfilling GitHub Issue **#89** and aligning with **ADR-0006** and [events.md](events.md).

---

## 1. Structured Logging Format

Every function writes single-line JSON logs to stdout/stderr. Cloud Logging reads `severity` and ingests the other fields into `jsonPayload`.

Each function has its own small `log()` helper (in its `src/index.ts`, or `src/log.ts` for `hello`). The lines of the event pipeline (`discord-proxy`, `draw-worker`, `snapshot-notifier`) carry:
- `severity`: `INFO`, `NOTICE`, `WARNING` or `ERROR`.
- `message`: human-readable description of the operation.
- `function`: name of the emitting function.
- `correlationId`: ID propagated from the proxy, through Pub/Sub, to the workers.
- `eventId`, `eventType` (`pixel.draw`, `discord.command`) when an event is being handled.
- `trace_id`, `span_id`, `parent_span_id`, and the Cloud Logging trace fields `logging.googleapis.com/trace`, `logging.googleapis.com/spanId`, `logging.googleapis.com/trace_sampled` (see [observability.md](observability.md#5-distributed-tracing-with-cloud-trace-issue-88-c08-6)).

`web-draw-proxy` writes the same correlation and trace fields but no `function` field. `hello` uses `correlation_id` (snake case) and keeps only an allow-list of fields. There is no `timestamp` field: Cloud Logging stamps each entry on receipt.

Example (draw-worker):
```json
{
  "severity": "INFO",
  "message": "pixel.processed: 3 pixels applied",
  "function": "draw-worker",
  "correlationId": "8f8b3c82-411a-4286-9a57-08412613da6f",
  "eventId": "b3c95a28-6e54-4a52-b88d-71b31526a419",
  "eventType": "pixel.draw",
  "trace_id": "4bf92f3577b34da6a3ce929d0e0e4736",
  "span_id": "00f067aa0ba902b7",
  "logging.googleapis.com/trace": "projects/<project-id>/traces/4bf92f3577b34da6a3ce929d0e0e4736",
  "userId": "123456789012345678",
  "applied": 3,
  "duplicate": false
}
```

---

## 2. Credential & Token Redaction

Functions must never write authorization headers, Discord bot tokens, OAuth codes, client secrets, or signatures to Cloud Logging. The functions follow this by only logging fields they name explicitly (IDs, counts, error messages), never a request header or body; `hello` enforces it with an allow-list.

`app/common/src/observability/logger.ts` also provides a `StructuredLogger` that redacts sensitive keys (`token`, `secret`, `password`, `authorization`, `signature`, `cookie`, `credential`, `code`, ...), `Bearer <token>` strings and long opaque strings, replacing them with `[REDACTED]`, and adds `functionName` and `timestamp`. It is tested in `app/common/src/observability/logger.test.ts`, but no function uses it yet.

---

## 3. Searching Logs by Correlation ID in Google Cloud Logging

To follow a request across functions (proxy, Pub/Sub delivery, worker):

### Google Cloud Console Query
In the Logs Explorer (`https://console.cloud.google.com/logs/query`), paste:

```
jsonPayload.correlationId = "8f8b3c82-411a-4286-9a57-08412613da6f"
```

Or across all fields:
```
"8f8b3c82-411a-4286-9a57-08412613da6f"
```

### gcloud CLI Search
```bash
gcloud logging read \
  'jsonPayload.correlationId="8f8b3c82-411a-4286-9a57-08412613da6f"' \
  --project=<project-id> \
  --format="table(timestamp,severity,resource.labels.service_name,jsonPayload.message)"
```

### Saved Query: Recent Draw Errors
```
resource.type="cloud_run_revision"
severity>=WARNING
resource.labels.service_name=("web-draw-proxy" OR "draw-worker")
```
