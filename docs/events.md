# Event Envelope and Pipeline Specification

This document defines the standard Pub/Sub event envelope, correlation ID propagation, and event schemas for the asynchronous event-driven pipeline, resolving GitHub Issue **#43** and aligning with **ADR-0006**.

---

## 1. Asynchronous Architecture & Decoupling

In accordance with module rules (C06 §3 & §4):
- **No direct storage writes**: Proxy functions (Discord proxy and Web Draw proxy) do **not** write to Firestore or Cloud Storage directly.
- **Fast acknowledgement**: Proxies validate input, authenticate the caller, publish an event to Pub/Sub, and immediately return `202 Accepted` (web) or a deferred interaction response, type 5 (Discord). The Discord proxy publishes nothing for a command sent outside `DISCORD_ALLOWED_CHANNEL_IDS`; it answers with an ephemeral refusal.
- **Pub/Sub topics** (`infra/serverless/pubsub.tf`):
  - `pixel-draw-events`: the one topic both proxies publish to. Push subscription `draw-worker-sub` to `draw-worker`, retry backoff 10 s to 600 s, 5 attempts then `pixel-draw-events-dlq` (kept 7 days in `pixel-draw-events-dlq-inspection`).
  - `snapshot-ready`: fed by the snapshots bucket (`OBJECT_FINALIZE` of `snapshots/*`), not by an envelope. Push subscription `snapshot-notifier-sub`, backoff 5 s to 60 s, 5 attempts then `snapshot-ready-dlq`.
- **Event types** carried on `pixel-draw-events`:
  - `pixel.draw`: draw requests from the web (`/draw`) or Discord (`/draw`).
  - `discord.command`: every other slash command (`/get`, `/snapshot`, `/admin pause|resume|clear|ratelimit`).
  - `snapshot.requested`: declared in `@teampasx/common` but never published; `/snapshot` travels as a `discord.command`.
- **Worker answers**: 200 for a processed event or a business rejection (paused, rate limited, unauthorized, invalid), so it is not retried; 500 for a transient failure. Pub/Sub push retries any non-2xx answer, so a 400 (unparseable message) is retried too, then dead-lettered.

---

## 2. Event Envelope Schema

Every event published to Pub/Sub adheres to the typed `EventEnvelope<T>` schema defined in `@teampasx/common`:

```typescript
export interface EventEnvelope<T = unknown> {
  /** Unique ID for idempotent processing: a UUID v4 (web), the interaction ID (Discord) */
  readonly id: string;
  /** Correlation ID for end-to-end distributed tracing across all hops */
  readonly correlationId: string;
  /** Event classification: 'pixel.draw' | 'discord.command' | 'snapshot.requested' */
  readonly type: EventType;
  /** Source of origin: 'web' | 'discord' */
  readonly source: EventSource;
  /** Millisecond unix timestamp */
  readonly timestamp: number;
  /** W3C traceparent; the worker span becomes its child in Cloud Trace */
  readonly traceParent?: string;
  /** Typed event payload */
  readonly data: T;
}
```

### Pub/Sub Message Attributes
For efficient routing, message filtering, and tracing, every Pub/Sub message includes attributes:
- `correlationId`: The correlation UUID string.
- `eventType`: The event type string (e.g. `pixel.draw`).
- `eventSource`: The origin string (`web` or `discord`).
- `traceparent`: The same W3C value as `traceParent` in the envelope.

---

## 3. Event Payloads

### `pixel.draw`
```json
{
  "id": "b3c95a28-6e54-4a52-b88d-71b31526a419",
  "correlationId": "8f8b3c82-411a-4286-9a57-08412613da6f",
  "type": "pixel.draw",
  "source": "web",
  "timestamp": 1700000000000,
  "traceParent": "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  "data": {
    "userId": "123456789012345678",
    "author": "alice",
    "pixels": [
      { "x": 1420, "y": 850, "color": "#ff0000" },
      { "x": 1421, "y": 850, "color": "#00ff00" }
    ]
  }
}
```

The web proxy accepts up to 100 pixels per batch. A Discord `/draw` carries one pixel, plus
`applicationId` and `interactionToken` so the worker can edit the deferred answer.

### `discord.command`
```json
{
  "id": "1182390182390120000",
  "correlationId": "912384a1-b827-4a6c-bc19-182390a7b489",
  "type": "discord.command",
  "source": "discord",
  "timestamp": 1700000000000,
  "traceParent": "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
  "data": {
    "commandName": "admin",
    "userId": "987654321098765432",
    "roleIds": ["1100000000000000000"],
    "options": {
      "subcommand": "pause"
    },
    "applicationId": "1563124060290949170",
    "interactionToken": "<interaction token>"
  }
}
```

`options` is flattened: a sub-command becomes `subcommand`, its options sit next to it (for example
`{ "subcommand": "ratelimit", "user": "<id>", "limit": 5 }`). `roleIds` lets the worker check
`ADMIN_ROLE_ID`. `DiscordCommandData` in `@teampasx/common` also declares an `interactionId`, which
the Discord proxy does not send.
