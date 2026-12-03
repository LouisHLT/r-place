# Data Model and Chunking Specification

This document defines the Firestore NoSQL data schemas, chunking partitioning strategy, and rate-limiting algorithms for the collaborative pixel canvas. It resolves GitHub Issue **#140** and aligns with **Epic #146**, **ADR-0007**, and **project_steps.pdf (C06 §4.3 & §5)**.

---

## 1. Grid Dimensions & Partitioning Strategy

### Dimensions
- Total canvas size: **10,000 × 10,000 pixels**.
- Coordinate range: `x ∈ [0, 9999]`, `y ∈ [0, 9999]`. Origin `(0, 0)` is at the top-left corner.
- Total potential pixel count: **100,000,000 pixels**.

### Why Chunking is Required
- **Hard Limit**: Google Cloud Firestore imposes a strict limit of **1 MiB per document**.
- **Pitfall**: Storing the entire grid in a single document (or large megabyte blobs) fails immediately and is flagged as an anti-pattern in the module guidelines (C06 §4.3 & §5).
- **Chunk Size**: The grid is divided into **64 × 64 pixel chunks**.
  - 1 Chunk = 4,096 pixels maximum.
  - With ~35 bytes per pixel (`color`, `author`, `timestamp`), a fully painted chunk occupies ~143 KiB, comfortably under the 1 MiB limit.
  - Number of chunks across the grid: `157 × 157 = 24,649 chunks` (`chunk_0_0` to `chunk_156_156`).
  - Storage is **sparse**: unpainted pixels do not occupy document space.

---

## 2. Coordinate Mapping Formulas

For any global canvas point `(x, y)`:

$$\text{chunkX} = \lfloor x / 64 \rfloor, \quad \text{chunkY} = \lfloor y / 64 \rfloor$$
$$\text{localX} = x \pmod{64}, \quad \text{localY} = y \pmod{64}$$

- **Chunk ID**: `chunk_{chunkX}_{chunkY}` (e.g. `chunk_42_15`)
- **Pixel Key within Chunk**: `{localX},{localY}` (e.g. `12,34`)

Inverse mapping back to global coordinates:
$$x = \text{chunkX} \times 64 + \text{localX}$$
$$y = \text{chunkY} \times 64 + \text{localY}$$

Implemented and tested in `app/common/src/canvas/coordinates.ts`; the worker uses its own copy
(`getChunkCoordinates` in `app/functions/draw-worker/src/store.ts`).

---

## 3. Firestore Document Schemas

### A. Collection `chunks` (Pixel Grid State)
- **Path**: `chunks/{chunkId}` (e.g., `chunks/chunk_0_0`)
- **Document Schema**:
  ```json
  {
    "chunkId": "chunk_0_0",
    "chunkX": 0,
    "chunkY": 0,
    "epoch": 1,
    "pixels": {
      "0,0": {
        "color": "#ff0000",
        "author": "alice",
        "timestamp": 1700000000000
      },
      "12,34": {
        "color": "#00ff00",
        "author": "bob",
        "timestamp": 1700000005000
      }
    },
    "processedEvents": ["b3c95a28-6e54-4a52-b88d-71b31526a419"],
    "updatedAt": 1700000005000
  }
  ```
- **Rules**:
  - Written only by `draw-worker`, one Firestore transaction per chunk that also reads `config/system`
    (`app/functions/draw-worker/src/firestore-store.ts`).
  - `author` is the Discord display name (or `discord:<id>` when there is none); colors are stored
    lowercase. Last write wins per pixel, by event timestamp.
  - `epoch`: a chunk older than `config/system.epoch` is treated as empty (see `/admin clear` below).
  - `processedEvents`: the last 50 event IDs applied to the chunk, so a redelivered event is skipped.

### B. Collection `ratelimits` (Per-user Rate Limiting)
- **Path**: `ratelimits/{userId}` (where `userId` is the Discord snowflake ID)
- **Document Schema**:
  ```json
  {
    "tokens": 18.5,
    "lastRefill": 1700000000000,
    "overrideLimit": null,
    "updatedAt": 1700000000000
  }
  ```
- **Rules**:
  - Default rate limit: **20 pixels per minute** per user.
  - Refill algorithm: Continuous token bucket based on elapsed time.
  - A batch larger than the limit is refused whole.
  - `overrideLimit`: Set by `/admin ratelimit user:<user> limit:<pixels per minute>`; `0` disables drawing for that user.
  - No client access (`firestore.rules`).

### C. Document `config/system` (Canvas Control)
- **Path**: `config/system` (singleton document)
- **Document Schema**:
  ```json
  {
    "paused": false,
    "epoch": 1,
    "lastClearedAt": 1700000000000,
    "lastClearEventId": "e6f81a72-1b3c-482a-9e12-3b2d184a81c4",
    "admins": ["123456789012345678"],
    "updatedBy": "123456789012345678",
    "updatedAt": 1700000000000
  }
  ```
- **Rules**:
  - `paused`: set by `/admin pause` and `/admin resume`. While `true`, the worker rejects every draw (web and Discord).
  - `epoch`: incremented by `/admin clear` (idempotent on `lastClearEventId`), which then deletes the `chunks` collection.
  - `admins`: extra admin Discord IDs, on top of `ADMIN_USER_IDS` and `ADMIN_ROLE_ID`.
  - Read by signed-in clients (the frontend listens to it), never written by them.

### D. Subcollection `deltas` (not in use — Issue #58)

> Not written in production: no function creates delta documents, and the frontend listens to the
> chunk documents themselves (`chunks/{chunkId}`) and to `config/system`. The schema, the helper
> (`app/common/src/canvas/deltas.ts`) and a read rule in `firestore.rules` remain; no Firestore TTL policy
> is deployed.

- **Path**: `chunks/{chunkId}/deltas/{deltaId}` (e.g. `chunks/chunk_0_0/deltas/delta_1700000000000_abc123`)
- **Document Schema**:
  ```json
  {
    "deltaId": "delta_1700000000000_abc123",
    "chunkId": "chunk_0_0",
    "eventId": "event-uuid-456",
    "pixels": {
      "12,34": {
        "color": "#00ff00",
        "author": "987654321098765432",
        "timestamp": 1700000005000,
        "epoch": 0
      }
    },
    "createdAt": 1700000005000,
    "expiresAt": 1700000305000
  }
  ```
- **Design** (helper only): `expiresAt = createdAt + 300s`, read-only for signed-in clients.

### E. Snapshots in Cloud Storage
- **Path**: `gs://<project>-canvas-snapshots/snapshots/<ISO timestamp>.png` (e.g. `snapshots/2026-11-25T14-03-07-123Z.png`)
- **Output**: one PNG of the painted area (bounding box plus a margin), longest side at most 1024 pixels.
- **Delivery**: private bucket; `snapshot-notifier` signs a V4 read URL valid 1 hour ([serverless.md](serverless.md#the-application-pipeline-c06--c07)).
- The per-chunk tile renderer of Issue #54 (`renderTileToPng`, `app/common/src/canvas/tile-renderer.ts`) is
  tested but not used: no tile is stored and no Cloud CDN is deployed.

---

## 4. Local Testing & Verification ($0 Cloud Spend)

The shared helpers (coordinates, colors, rate limit, delta and tile helpers) are unit-tested with no cloud dependency:

```bash
cd app/common
npm install
npm test
```

The worker's own storage logic (chunk grouping, token bucket, epochs, idempotence) is tested with
in-memory stores in `app/functions/draw-worker` (`npm test`); the Firestore code path runs on dev.
