# Frontend Architecture & Canvas Rendering

This document describes the reactive web frontend for the collaborative pixel canvas (r/place clone), fulfilling GitHub Issues **#77**, **#80**, **#82**, and **#83** (C07 §3.1–§3.6).

---

## 1. Overview & Technology Stack

- **Stack**: TypeScript in strict mode (NodeNext, zero `any`), Vite bundler, HTML5 Canvas 2D, Firebase JS SDK (Firestore, Auth). No UI framework ([ADR-0017](adr/0017-frontend-stack-and-rendering.md)).
- **Location**: `app/frontend/`. Code layered by role under `src/`: `domain/` (pure rules), `render/` (2D canvas), `realtime/` (Firestore listeners), `services/` (API Gateway, Discord, Firebase), `app/` (behaviour), `ui/` (DOM), `styles/` (one CSS file per component), with `main.ts` only wiring them. The tree and the dependency direction are in [app/frontend/README.md](../app/frontend/README.md#code-layout).
- **Styling**: all in `src/styles/`; the TypeScript only toggles classes and passes runtime values as CSS custom properties (`--swatch-color`, `--pixel-color`, `--progress`) or `data-cursor`.
- **Hosting**: the default Firebase Hosting site of each environment (`https://<project>.web.app`), deployed by each release ([ADR-0009](adr/0009-firebase-hosting-and-discord-oauth.md), §9 below).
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
- **Stroke Larger Than Limit Explained, Not Cut**:
  - The budget is the worker's own bucket (`ratelimits/{userId}`, `domain/tokens.ts`): at most `limit` tokens (20 by default, or the `/admin ratelimit` override), refilled continuously at `limit` per minute, shared with the Discord `/draw`.
  - A brush needing more pixels than the limit (5px: 25, 9px: 81 at the default 20) is drawn with a dashed outline in the brush selector, and the brush hint turns red.
  - Such a stroke is refused with an explanatory toast (`Stroke exceeds max capacity (25 pixels requested, max capacity is 20 pixels). Reduce brush size (1px or 3px). The stroke is not truncated to preserve artwork integrity.`) rather than clipped. A stroke with too few tokens left says how many seconds to wait.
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

# Install dependencies (Vite + TypeScript + Firebase SDK)
npm install

# Run unit tests: compiled into .test-build/ (never served), then node --test
npm test

# Run local development server
npm run dev

# Same, with the cloud simulated (see app/frontend/README.md#demo-mode)
npm run dev:demo

# Type check, then build the production bundle (dist/, what Hosting serves)
npm run build
```

---

## 4. Real-time Updates & Event Subscriptions (Issue #81, C07 §3.3)

In accordance with [ADR-0008](adr/0008-firestore-listeners-for-realtime.md) and module requirements:
- **No Polling**: the canvas changes only through Firestore snapshots; there is no polling loop and no refresh button. The only timer (`main.ts`, every 500 ms) is a UI clock with no network access: it refills the token gauge and removes the pending pixels never confirmed.
- **Viewport-Driven Chunk Subscriptions**:
  - The client computes which 64×64 chunks intersect the current viewport (`getVisibleChunkIds`).
  - As the user pans and zooms, newly visible chunks are subscribed to (`onSnapshot`), and chunks leaving the viewport are unsubscribed.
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

- **Asynchronous Pipeline**: The client never writes to Firestore. Each stroke is posted to `<VITE_API_GATEWAY_URL>/draw` (default `/api/draw`), which API Gateway forwards to `web-draw-proxy`.
- **Discord Login Required**: With a remote gateway, a stroke without a Firebase ID token is refused with `Sign in with Discord to draw.`
- **Token Bucket HUD Indicator**: `N/limit` next to a coins icon, read live from the user's own `ratelimits/{userId}` document and computed with the worker's formula, so it is right after a reload or a Discord `/draw`; a progress bar shows the next token.
- **Error Handling**: A stroke with too few tokens, a 429 or any error answer shows a toast. A 2xx other than 202 means the request did not reach the API Gateway (typically the Hosting SPA fallback serving `index.html`), and the toast says so.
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
  - That ID token is sent to the gateway (`Authorization: Bearer <ID token>`) on each draw, and the same Firebase session authorizes the Firestore listeners.
  - On reload, the session saved by the Firebase SDK is reused when it is the same Discord user (`ensureFirebaseSession`); the custom token is only used otherwise. If neither works (session gone, token older than 1 hour), the user is signed out with a toast asking to sign in again.
- **Signed Out**: the rules refuse every read, so no listener is opened and a card asks to sign in with Discord to see the canvas; on sign-out the canvas is forgotten.
- **Local Development**: Without `VITE_DISCORD_CLIENT_ID`, the login button signs in a simulated user (`DiscordUser#XXXX`).

---

## 7. Native Firebase Client SDK & No-Polling Architecture (Issue #81, ADR-0008)

- **Native Real-time Provider (`FirestoreRealtimeProvider`)**:
  - Uses the Firebase JS SDK (`firebase/firestore`, `firebase/auth`).
  - Opens `onSnapshot(doc(firestore, 'chunks', chunkId))` for each visible chunk, and detaches chunks leaving the viewport.
  - Subscribes to `config/system` to react to admin pause, resume and clear.
  - Listens to the user's own `ratelimits/{discord id}` document for the drawing budget.
  - The rules only serve signed-in users, so the listeners are opened as soon as Firebase has a user and closed on sign-out (`app/session.ts`: `onFirebaseUserChange`, then `RealtimeManager.restart` / `stop`).
- **Fallback**:
  - `createRealtimeProvider()` (`realtime/create-provider.ts`) checks whether `VITE_FIREBASE_PROJECT_ID` is set.
  - If not (local dev, tests), it falls back to the in-memory `MockRealtimeProvider` (`realtime/mock-provider.ts`).

---

## 8. Firestore Security Rules & Firebase Hosting (Issues #78, #84, ADR-0008, ADR-0009)

- **Firestore Security Policy (`infra/serverless/firestore.rules`)**:
  - **Default Deny**: `match /{document=**} { allow read, write: if false; }`.
  - **Read Only for Authenticated Users**: `match /chunks/{chunkId}` (and its `deltas` subcollection) and `match /config/{docId}` require `request.auth != null`.
  - **No Client Writes**: every client write is rejected (`write: if false`). Pixel updates go through API Gateway ➔ Web Draw Proxy ➔ Pub/Sub ➔ Worker.
  - **Own Rate Limit Only**: `match /ratelimits/{userId}` lets a signed-in user read only their own bucket (`request.auth.uid == 'discord:' + userId`) and rejects every client write (only the worker writes, through the Admin SDK).
- **Firebase Hosting Configuration (`app/frontend/firebase.json`)**:
  - Serves static assets from `app/frontend/dist`.
  - Single-page application URL rewrites: `**` rewrites to `/index.html`.
  - Cache-Control headers: Immutable 1-year cache on the hashed Vite assets (`/assets/**`: `public, max-age=31536000, immutable`), and `no-cache` on `/`, `/index.html` and extension-less routes, so a release is visible at the next visit.
  - It only configures Hosting: the Firestore rules are released by Terraform (`infra/serverless/firestore_rules.tf`), never by `firebase deploy`.

---

## 9. Build and Deployment (Issue #168)

The frontend is released with the infrastructure, by the same tag `vX.Y.Z` (see [ci.md](ci.md#releasing)):

1. **The site is Terraform's.** `infra/serverless/firebase.tf` manages the project's default Hosting
   site (`google_firebase_hosting_site.default`, `site_id` = project ID, so `https://<project>.web.app`,
   which is `frontend_origin`). Firebase may already have created it: the provider then adopts it
   instead of failing, and a destroy only forgets it, because a default site cannot be deleted.
2. **The content is the pipeline's.** After `serverless` is applied in an environment, the reusable
   workflow `.github/workflows/frontend-deploy.yml` runs two jobs:
   - *build frontend for {env}*: `npm ci` first, so no npm lifecycle script sees any credential;
     then it authenticates as the read-only plan account (Workload Identity, no key) and runs
     `terraform init` on `infra/serverless`, only to read outputs; it writes
     `app/frontend/.env.production` from `terraform output -json frontend_build_env` (gateway URL,
     Firebase web configuration, Discord client ID: public values that Vite inlines), runs
     `npm run build` and uploads `dist/` as an artifact;
   - *deploy frontend to {env}*: runs in the GitHub environment `{env}`, downloads `dist/`,
     authenticates as that environment's apply account (it holds `roles/firebase.admin`), and
     `firebase-tools` (pinned version) runs
     `deploy --only hosting --project <project_id> --non-interactive`.
3. **Order.** dev: foundation → serverless → frontend; prd starts only once the dev frontend is
   deployed. The build always uses the outputs of the apply that just ran, so the bundle and the
   gateway it calls cannot drift apart.

Nothing is configured by hand for it. To replay a deployment, re-run the failed `frontend-*` job of
the release. To roll back without a release, the Firebase console (*Hosting → Release history →
Rollback*) restores a previous version; the next release overwrites it.
