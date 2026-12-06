# Frontend Architecture & Canvas Rendering

This document describes the reactive web frontend for the collaborative pixel canvas (r/place clone), fulfilling GitHub Issues **#77**, **#80**, **#82**, and **#83** (C07 §3.1–§3.6).

---

## 1. Overview & Technology Stack

- **Stack**: TypeScript in strict mode (NodeNext, zero `any`), Vite bundler, HTML5 Canvas 2D, Firebase JS SDK (Auth only: the browser never reads Firestore, [ADR-0024](adr/0024-containers-on-cloud-run-no-firestore-in-the-browser.md)). No UI framework ([ADR-0017](adr/0017-frontend-stack-and-rendering.md)).
- **Location**: `app/frontend/`. Code layered by role under `src/`: `domain/` (pure rules), `render/` (2D canvas), `realtime/` (stream from the realtime service), `services/` (API Gateway, Discord, Firebase), `app/` (behaviour), `ui/` (DOM), `styles/` (one CSS file per component), with `main.ts` only wiring them. The tree and the dependency direction are in [app/frontend/README.md](../app/frontend/README.md#code-layout).
- **Styling**: all in `src/styles/`; the TypeScript only toggles classes and passes runtime values as CSS custom properties (`--swatch-color`, `--pixel-color`, `--progress`) or `data-cursor`.
- **Hosting**: the `frontend` Cloud Run service of each environment, an nginx container built from `app/frontend/Dockerfile` and released by each release ([ADR-0024](adr/0024-containers-on-cloud-run-no-firestore-in-the-browser.md), §9 below).
- **Local development**: `npm run dev` serves it on `localhost:5173`.

---

## 2. Core Capabilities

### A. Large-Grid Viewport & Zoom/Pan (Issue #80, C07 §3.4)
- **Dimensions**: Full 10,000 × 10,000 grid (`[0..9999, 0..9999]`).
- **Navigation** (details in D):
  - **Pan**: dragging the canvas pans it, whatever the active tool.
  - **Zoom**: the mouse wheel or a two-finger pinch zooms centered on the pointer or the pinch midpoint (`zoomAtPoint`), from `0.05x` (overview) up to `50x` (individual pixels).
- **Frustum Culling**: Only pixels intersecting the visible screen bounding box (`getVisibleWorldBounds`) are drawn to the canvas.
- **Grid adapted to the zoom** (`render/canvas-renderer.ts`): drawn after the pixels, so it stays visible over painted areas, and clipped to the grid area. From zoom 6 (a cell of 6 device pixels or more), a line per cell that fades in with the zoom, plus a stronger line every 10 cells. Zoomed out, a line every 100 cells while a 100-cell block is at least 24 device pixels wide. `G` or the `Grid` button turns it off.

### B. Pixel Inspection (Issue #82, C07 §3.5)
- Inspecting a pixel selects it and fills the Inspector panel:
  - **Inspection Triggers**: Right-click on any pixel, or select the Inspect tool in the tool rail (shortcut `V`) and click or tap a pixel.
  - **No Drawing Conflict**: Drawing a pixel does not select it.
  - **Visual Selection Reticle**: A blue frame (`#2563eb`, the accent) is drawn around the selected pixel.
  - **Empty Pixels**: Shown as "Empty (unpainted)", "Never modified", `#ffffff (default)`.
  - **Painted Pixels**: Author (Discord username), local time of the last update, and hex color with a swatch.
  - **Use this color**: a button of the panel makes the inspected colour the current one and switches to the Draw tool.
  - **Deselection**: The close button or `Escape` clears the selection.
  - **Placement**: top right, under the top bar, and only while a pixel is selected (class `is-empty` otherwise).

### C. Configurable Brush Tool & Stroke Validation (Issue #83, C07 §3.6)
- **Brush sizes**: `1px` (1 pixel), `3px` (9 pixels), `5px` (25 pixels), `9px` (81 pixels).
- **One Stroke Per Click, Applied on Release**:
  - A click or a tap applies the tool when the pointer is released without having moved more than 6 CSS pixels.
  - A pointer that moves further pans instead, and a second finger turns the gesture into a pinch, so a drag or a pinch never draws by accident and holding the button never draws in bursts.
- **One Request Per Pixel (burst)**:
  - A stroke is sent as one `POST /draw` **per pixel**, each carrying 1 pixel, all at once (`DrawApiClient.submitPixels`): a 9px brush is a burst of 81 requests of 1 pixel, not one request of 81 pixels. This is what the gateway, the proxy, Pub/Sub and the worker's rate limiter see under load.
  - The budget is the worker's own bucket (`ratelimits/{userId}`, `domain/tokens.ts`): at most `limit` tokens (20 by default, or the `/admin ratelimit` override), refilled continuously at `limit` per minute, shared with the Discord `/draw`.
  - The budget is not checked before sending: the server decides pixel by pixel. A brush needing more pixels than the budget (5px: 25, 9px: 81 at the default 20) is still drawn with a dashed outline in the brush selector and the brush hint turns red; the stroke is sent anyway with a warning toast (`Sending 81 pixels one by one with 20 left in your budget: the server applies what fits and refuses the rest.`). Pixels the proxy refuses are removed at once; pixels the worker drops are removed after the pending timeout (§4).
  - Only a paused canvas or a user whose limit is 0 blocks the stroke before sending (`validateStrokeStart`).
  - **Deduplicated Error Toasts with Red Pulse**: Repeated errors re-trigger a red pulse (`toast-blink-red`) on the existing toast and shake the token gauge (`tokens-alert`) instead of stacking toasts.
- **Canvas Pause State (Admin Override)**:
  - The client listens to `config/system`.
  - When an admin runs `/admin pause`, an amber banner appears under the top bar (`Canvas paused by an administrator: drawing is suspended.`), and any draw attempt is refused with a toast until `/admin resume`.
- **Global Reset (`/admin clear`)**:
  - The client watches `lastClearedAt` in `config/system`.
  - When it changes, `renderer.clearAll()` wipes all pixels, the pending pixels and the selection (loaded chunks stay loaded, now white), and a toast says the canvas was cleared by an administrator.

### D. Keyboard Shortcuts, Pointer & Touch Input
- **Keyboard Shortcuts**:
  - `B` : Draw tool
  - `V` : Inspect tool
  - `I` : Pick (eyedropper) tool (or `Alt` + click with the Draw tool)
  - `H` : Pan tool (clicks never draw)
  - `E` : Quick Eraser (sets the color to blank `#ffffff`)
  - `G` : Toggle the grid
  - `Space` (held) : Temporary pan mode
  - `1`, `2`, `3`, `4` : Brush size 1px, 3px, 5px, 9px
  - `+` / `=` and `-` / `_` : Zoom in / out
  - `0` or `C` : Recenter on (5000, 5000)
  - `J` : Jump to coordinates
  - `?` : Shortcuts help
  - `Escape` : Close the open modal, otherwise deselect the inspected pixel
- **Pointer Rules** (Pointer Events, the same for mouse, pen and touch, `ui/input.ts`):
  - A click or tap that does not move applies the active tool (Draw, Inspect or Pick) on release.
  - A drag beyond 6 CSS pixels pans the view, with any tool.
  - Right-click inspects (native context menu suppressed). Middle-click, Space + drag or the Pan tool only pan.
  - The wheel zooms at the cursor, in proportion to the scroll distance (a mouse notch is about 1.25×, a trackpad zooms smoothly).
- **Touch**:
  - 1 finger: tap applies the tool, drag pans.
  - 2 fingers: pinch zooms and pans at the same time. The finger left on the screen after a pinch keeps panning and never draws.

### E. Minimap Radar, Coordinate Jump & URL Deep Linking
- **Overview minimap (`168 × 168`)**:
  - Bottom right, above the zoom controls: the complete 10,000 × 10,000 canvas in miniature, with the current viewport in blue.
  - Clicking or dragging on it centers the main canvas on that location.
  - Collapsible with its chevron. Hidden below 960 px wide.
- **Coordinate Jump & URL Hash Deep Linking**:
  - The coordinates pill (bottom left) or `J` opens a modal to jump to any `(X, Y)` and zoom level.
  - The viewport syncs with the URL hash (`#x=5000&y=5000&z=1`), so a link opens the same view.
- **Canvas View PNG Export**:
  - The Export button of the tool rail downloads the current viewport as a PNG.

### F. Quality-of-Life Tools (Eyedropper, Recent Colors, Offline Mode)
- **Pick / Eyedropper Tool (`I` or `Alt + Click`)**:
  - Clicking a pixel samples its color (`renderer.getPixelColor(x, y)`), selects it, adds it to the recent colors and switches back to the Draw tool.
- **Recent Colors**:
  - The 6 most recently used colors, kept in `localStorage` (`pixel_canvas_recent_colors`), shown next to the 16-color palette in the colour bar.
- **Quick Eraser (`E` key or tool rail button)**:
  - Sets the drawing color to blank white (`#ffffff`).
- **Offline Detection**:
  - `online` / `offline` events show or hide an `Offline` badge in the top bar (the live dot turns amber). Offline, a stroke is refused with a toast: nothing is queued, so nothing is shown that the server will never have.
- **Personal Contribution Counter (`N px`)**:
  - Pixels sent by the user and accepted by the proxy (202), persisted in `localStorage`.

### G. Responsive Layout (`styles/responsive.css`)
- **Layout**: top bar (identity and live status left, pixel budget and account right), tool rail on the left (tools, eraser, grid, export, each with a tooltip giving its shortcut), colour bar at the bottom centre (active colour, the 16-colour palette always visible, recent colours, brush), coordinates bottom left, minimap and zoom bottom right, inspector top right. Icons are [Lucide](https://lucide.dev) (`ui/icons.ts`).
- **≤ 1180 px**: the colour bar drops the hex label and the recent colours.
- **≤ 960 px**: the minimap, the grid size and the pixel counter are hidden; drag and pinch navigate.
- **≤ 760 px**: the coordinates go; the zoom controls move above the colour bar.
- **≤ 640 px** (phones): compact top bar; the colour bar spans the width and scrolls; the Pan tool, export and the 5px / 9px brushes are hidden; no zoom buttons (pinch).
- **`(hover: none)`** (touch screens): no tooltips, no shortcuts button and no hover effects.

---

## 3. Local Development & Testing

See the user guide in [app/frontend/README.md](../app/frontend/README.md).

```bash
cd app/frontend

# Install dependencies (Vite + TypeScript + Firebase Auth SDK)
npm install

# Run unit tests: compiled into .test-build/ (never served), then node --test
npm test

# Run local development server
npm run dev

# Same, with the cloud simulated (see app/frontend/README.md#demo-mode)
npm run dev:demo

# Type check, then build the production bundle (dist/, what the frontend image serves)
npm run build

# The production image (nginx on port 8080), as the release builds it
docker build -t frontend . && docker run -p 8080:8080 frontend
```

---

## 4. Real-time Updates & Event Subscriptions (Issue #81, C07 §3.3)

In accordance with [ADR-0024](adr/0024-containers-on-cloud-run-no-firestore-in-the-browser.md) (which replaces the browser-side listeners of [ADR-0008](adr/0008-firestore-listeners-for-realtime.md)) and module requirements:
- **No Polling**: the canvas changes only through updates pushed by the realtime service (Server-Sent Events); there is no polling loop and no refresh button. The only timer (`main.ts`, every 500 ms) is a UI clock with no network access: it refills the token gauge and removes the pending pixels never confirmed.
- **Viewport-Driven Chunk Subscriptions**:
  - The client computes which 64×64 chunks intersect the current viewport (`getVisibleChunkIds`).
  - As the user pans and zooms, newly visible chunks are subscribed to and chunks leaving the viewport are unsubscribed; 150 ms after the last change the browser opens one new stream for the whole set and closes the old one (§7).
  - When zoomed far out, subscriptions are capped to the 400 chunks closest to the center (`MAX_VIEWPORT_CHUNKS`); a hint asks to zoom in to load the grey areas.
- **Each Snapshot Is the Whole Chunk**:
  - A snapshot replaces its chunk in the `CanvasRenderer` (`replaceChunk`), so a pixel removed on the server disappears here too.
  - A chunk without a document yet arrives as an empty chunk: it is **loaded** and shows white. A chunk whose first snapshot has not arrived shows **grey**, and while nothing of the view is loaded a "Loading the canvas…" card is shown, so a canvas still loading never looks empty.
  - A chunk of an older epoch (before `/admin clear`) counts as empty.
- **Pending Pixels**:
  - A stroke shows at once, half transparent: it is pending until a snapshot of its chunk carries the same colour.
  - The proxy answers 202 as soon as the event is queued, and the worker answers the browser nothing, so a stroke refused by the worker (rate limit, pause, error) is only known by its absence: after 20 s without confirmation (`PENDING_TIMEOUT_MS`), the pixels are removed and a toast says so. A stroke the API refuses is removed at once and its tokens are given back.
- **Rendering**: each loaded chunk is drawn from a 64 × 64 bitmap rebuilt only when the chunk changes, and frames are coalesced with `requestAnimationFrame`, so the cost of a frame depends on the visible chunks, not on the number of painted pixels.
- **Author of a pixel**: `web-draw-proxy` sets it from the verified token (the Discord username, claim `name`), so the inspector shows who drew it.

---

## 5. Web Draw Proxy & Client Rate Limiting (Issue #76, C07 §3.2)

- **Asynchronous Pipeline**: The client never talks to Firestore. Each pixel of a stroke is posted to `<VITE_API_GATEWAY_URL>/draw` (default `/api/draw`), which API Gateway forwards to `web-draw-proxy`.
- **Discord Login Required**: With a remote gateway, a stroke without a Firebase ID token is refused with `Sign in with Discord to draw.`
- **Token Bucket HUD Indicator**: `N/limit` next to a coins icon, pushed live from the user's own `ratelimits/{userId}` document by the realtime service and computed with the worker's formula, so it is right after a reload or a Discord `/draw`; a progress bar shows the next token.
- **Error Handling**: A stroke with too few tokens, a 429 or any error answer shows a toast. A 2xx other than 202 means the request did not reach the API Gateway (typically the frontend's SPA fallback serving `index.html`), and the toast says so.
- **Build-Time Configuration**: `import.meta.env` must be written as one expression (`(import.meta as …).env?.VITE_…`) for Vite to inline it. Read through a variable holding `import.meta`, it stays undefined in the bundle (#191).

---

## 6. Discord OAuth2 Authentication & Session Flow (Issue #79, C07 §3.1, ADR-0009)

- **Anti-CSRF Protection**:
  - Before redirecting to Discord (scope `identify`), the client generates a random state (`csrf_<timestamp>_<random>`) stored in `sessionStorage`.
  - On return with `?code=...&state=...`, the client checks strict equality before exchanging the code.
- **Backend Auth Callback Cloud Function (`app/functions/auth-callback`)**:
  - Reads `discord-client-secret` from Secret Manager.
  - Exchanges the single-use code at the Discord token endpoint (`https://discord.com/api/oauth2/token`) and fetches the profile from `https://discord.com/api/users/@me`.
  - **No Access Token Persistence**: The Discord access token is dropped and never stored or logged.
  - Returns a Firebase **custom token** (valid 1 hour) for the UID `discord:<id>` with the claim `name` (username), signed through IAM signBlob.
- **Client Propagation**:
  - The client signs in to Firebase Auth with `signInWithCustomToken` and gets an ID token that the SDK refreshes.
  - That ID token is sent to the gateway (`Authorization: Bearer <ID token>`) on each draw, and to the realtime service when a stream is opened.
  - On reload, the session saved by the Firebase SDK is reused when it is the same Discord user (`ensureFirebaseSession`); the custom token is only used otherwise. If neither works (session gone, token older than 1 hour), the user is signed out with a toast asking to sign in again.
- **Signed Out**: the realtime service refuses a stream without a valid ID token, so none is opened and a card asks to sign in with Discord to see the canvas; on sign-out the canvas is forgotten.
- **Local Development**: Without `VITE_DISCORD_CLIENT_ID`, the login button signs in a simulated user (`DiscordUser#XXXX`).

---

## 7. Realtime Stream Provider & No-Polling Architecture (Issue #81, ADR-0024)

- **`StreamRealtimeProvider`** (`realtime/stream-provider.ts`):
  - Holds one stream `GET <VITE_REALTIME_URL>/stream?chunks=<ids>` with `Authorization: Bearer <Firebase ID token>`, read with `fetch` (EventSource cannot send that header).
  - Events: `chunk` (full state of one listened chunk, as before), `system` (`config/system`: pause, resume, clear), `ratelimit` (the user's own bucket; the service picks it from the token, never from the request).
  - The RealtimeManager still subscribes chunk by chunk; the provider gathers the subscriptions and replaces the stream 150 ms after the last change. With nothing listened to (signed out), no stream is open.
  - A dropped stream (Cloud Run's 60 min timeout, a deployment, the network) is opened again after 1 s, then 2 s, … up to 30 s. A refused one (401) is reported as `permission-denied`, and opened again on the next sign-in (`app/session.ts`: `onFirebaseUserChange`, then `RealtimeManager.restart` / `stop`).
- **The realtime service** (`app/realtime`, Cloud Run): verifies the ID token, then keeps one Firestore listener per document per instance, shared by every stream, with the last value cached. See [serverless.md](serverless.md) and [ADR-0024](adr/0024-containers-on-cloud-run-no-firestore-in-the-browser.md).
- **Fallback**:
  - `createRealtimeProvider()` (`realtime/create-provider.ts`) uses the stream when both `VITE_FIREBASE_PROJECT_ID` and `VITE_REALTIME_URL` are set.
  - If not (local dev, tests), it falls back to the in-memory `MockRealtimeProvider` (`realtime/mock-provider.ts`).

---

## 8. Firestore Security Rules & Static Serving (Issues #78, #84, ADR-0024)

- **Firestore Security Policy (`infra/serverless/firestore.rules`)**:
  - **Deny everything to clients**: `match /{document=**} { allow read, write: if false; }` and no other rule. The browser has no Firestore access at all; server-side identities use IAM (`draw-worker` writes, `realtime` reads).
- **nginx Configuration (`app/frontend/nginx.conf`)**, same behaviour as the former `firebase.json`:
  - Serves the Vite `dist/` on port 8080, as a non-root user (`nginx-unprivileged`).
  - Single-page application fallback: every unknown path serves `/index.html`.
  - Cache-Control: immutable 1-year cache on the hashed Vite assets (`/assets/*`), `no-cache` on everything else, so a release is visible on the next load.
  - `/health` answers `ok` (Cloud Run startup probe).

---

## 9. Build and Deployment (Issue #168, ADR-0024)

The frontend is released with the infrastructure, by the same tag `vX.Y.Z` (see [ci.md](ci.md#releasing)):

1. **The services are Terraform's.** `infra/serverless/cloud_run_services.tf` manages the `frontend`
   and `realtime` Cloud Run services (identity, scaling, environment, public access) and the
   `services` Artifact Registry repository. A first apply starts them on Google's placeholder image;
   after that Terraform ignores the image. `frontend_origin` is the URL of the `frontend` service.
2. **The images are the pipeline's.** After `serverless` is applied in an environment, the reusable
   workflow `.github/workflows/frontend-deploy.yml` runs two jobs:
   - *read the {env} configuration*: authenticates as the read-only plan account (Workload
     Identity, no key), runs `terraform init` on `infra/serverless` only to read outputs, and writes
     `.env.production` from `terraform output -json frontend_build_env` (gateway URL, realtime URL,
     Firebase web configuration, Discord client ID: public values that Vite inlines);
   - *deploy containers to {env}*: runs in the GitHub environment `{env}`; builds
     `app/frontend/Dockerfile` (with that `.env.production`) and `app/realtime/Dockerfile` **before**
     authenticating, so no npm script sees a credential; then authenticates as the apply account,
     pushes both images tagged with the commit SHA, and runs `gcloud run deploy --image` for each.
3. **Order.** dev: foundation → serverless → containers; prd starts only once dev is deployed. The
   build always uses the outputs of the apply that just ran, so the bundle and the URLs it calls
   cannot drift apart.

Nothing is configured by hand, except once per environment: register the frontend URL
(`terraform output frontend_origin`) as an OAuth2 redirect in the Discord developer portal. To replay
a deployment, re-run the failed job of the release. To roll back without a release, send traffic to a
previous revision (`gcloud run services update-traffic frontend --to-revisions=<rev>=100`); the next
release replaces it.

