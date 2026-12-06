# ADR-0024 — Frontend and realtime as containers on Cloud Run; no Firestore in the browser

- **Status**: Accepted
- **Date**: 2026-12-06
- **Deciders**: project owner, team approval through pull request review
- **Supersedes**: the hosting part of [ADR-0009](0009-firebase-hosting-and-discord-oauth.md) (Firebase
  Hosting) and the client-side listeners of [ADR-0008](0008-firestore-listeners-for-realtime.md)

## Context

The project review asked for two changes:

- The frontend should run on a GCP compute service built from our own artifact (App Engine, or a
  Dockerfile run on Cloud Run), not on Firebase Hosting.
- Firestore should not be visible from the browser. Until now the browser loaded the Firebase
  Firestore SDK and listened to `chunks/*`, `config/system` and `ratelimits/*` with `onSnapshot`,
  protected by security rules.

Firestore stays the NoSQL database of the backend (the subject names Firestore or DynamoDB).
Firebase Authentication stays: its ID token is what API Gateway checks on `/draw`.

## Options considered

1. **App Engine standard for the frontend** — serves static files with `app.yaml`. An App Engine
   application is created once per project and can never be deleted, and its region cannot be changed.
   It is one more platform next to Cloud Run.
2. **Dockerfile on Cloud Run for the frontend** — nginx serving the Vite build. Same platform as the
   functions (Cloud Run functions are Cloud Run services), same Artifact Registry, same IAM, removed
   cleanly by a destroy.
3. **Realtime: keep the Firestore listeners in the browser** — rejected by the review.
4. **Realtime: a container on Cloud Run that streams Server-Sent Events** — it reads Firestore on the
   server with its own service account and pushes the same events to the browser. This was the
   fallback already named in ADR-0008 (option 2).
5. **Realtime: WebSocket** — two-way, but the browser only receives; SSE is plain HTTP, simpler to
   proxy and to read in tests.

## Decision

Options 2 and 4.

- **`frontend`** (Cloud Run): `app/frontend/Dockerfile` builds the Vite bundle and serves it with
  nginx (`app/frontend/nginx.conf`: SPA fallback, `/assets/*` cached one year, the rest `no-cache`),
  as a non-root user on port 8080. Public (`allUsers` invoker).
- **`realtime`** (Cloud Run): `app/realtime/Dockerfile`, Node 22. `GET /stream?chunks=...` with
  `Authorization: Bearer <Firebase ID token>` returns a `text/event-stream` that sends `system`,
  `chunk` (full chunk state, as before) and `ratelimit` (the caller's own bucket), first the current
  value, then every change. The service verifies the token itself (signature, issuer, audience,
  expiry), like the gateway does. It keeps one Firestore listener per document per instance, shared
  by all streams, with the last value cached, so a browser that opens a new stream after a pan costs
  no new Firestore read. Request timeout 60 min; the browser opens a new stream when one ends.
- The browser reads the stream with `fetch` (EventSource cannot send an `Authorization` header) and
  opens one stream for all its visible chunks, replaced 150 ms after the viewport stops changing
  (`app/frontend/src/realtime/stream-provider.ts`). The Firestore SDK is no longer in the bundle.
- **Firestore rules deny every client read and write.** Only server-side service accounts (IAM)
  reach the database: `draw-worker` writes, `realtime` reads (`roles/datastore.viewer`).
- Terraform (`infra/serverless/cloud_run_services.tf`) owns the services, their identity, scaling,
  environment and access, and the `services` Artifact Registry repository. The release
  (`frontend-deploy` workflow) builds both images, pushes them tagged with the commit SHA, and runs
  `gcloud run deploy --image`; Terraform ignores the image after creation.
- API Gateway is not in front of `realtime`: it does not stream responses. The service is public and
  authenticates each stream itself.

## Consequences

- Positive: the browser talks only to our own services (`frontend`, the gateway, `realtime`), all
  built from code in this repository; Firestore is a private backend detail. Firebase Hosting and its
  API are no longer used.
- Positive: Firestore reads no longer grow with the number of viewers of a chunk, only with the
  number of `realtime` instances.
- Negative / trade-offs accepted: one more service to run and watch. Each viewport change re-sends
  the full state of the visible chunks over the stream (from the cache, no Firestore read). The
  `frontend` origin is now the Cloud Run URL, so the Discord OAuth2 redirect URI must be registered
  again in the Discord developer portal, and the `allUsers` invoker needs a project without the
  domain-restricted-sharing policy.
- Follow-up: none required. A custom domain in front of `frontend` would only change
  `frontend_origin` (`infra/serverless/variables.tf`).
