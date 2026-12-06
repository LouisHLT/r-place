# Collaborative Pixel Canvas: Frontend

Real-time web interface for the 10,000 × 10,000 pixel grid (an r/place clone), part of the frontend
epic (#114, C07 §3.1–§3.6). The architecture, the real-time model and the deployment are described
in [docs/frontend.md](../../docs/frontend.md).

## Quick start

Requirements: Node.js 22 and npm.

```bash
cd app/frontend
npm install       # Vite, TypeScript, Firebase SDK
npm run dev       # dev server on http://localhost:5173
npm run dev:demo  # same, with the cloud simulated (see "Demo mode" below)
npm test          # tsc into .test-build/, then the node:test suites
npm run build     # type check, then the production bundle in dist/
npm run preview   # serve the production build locally
```

## Environment variables

`.env.example` lists them:

```env
# API Gateway base URL. Empty or omitted: '/api'
VITE_API_GATEWAY_URL=/api

# Discord application client ID. Omitted: a simulated Discord login is used (local dev only)
VITE_DISCORD_CLIENT_ID=

# Demo mode (.env.demo, `npm run dev:demo`): the cloud is simulated locally
VITE_DEMO_MODE=

# Realtime service (app/realtime, Cloud Run) streaming canvas updates. Omitted: in-memory MockRealtimeProvider
VITE_REALTIME_URL=

# Firebase web configuration (sign-in only, the browser never reads Firestore)
VITE_FIREBASE_PROJECT_ID=teampasx-cloudnative-dev
VITE_FIREBASE_API_KEY=
VITE_FIREBASE_AUTH_DOMAIN=teampasx-cloudnative-dev.firebaseapp.com
VITE_FIREBASE_STORAGE_BUCKET=teampasx-cloudnative-dev.firebasestorage.app
VITE_FIREBASE_MESSAGING_SENDER_ID=
VITE_FIREBASE_APP_ID=
```

Vite inlines these values at build time, and only when the code reads `import.meta.env` in one
expression (#191): it is read in one place, `src/config/env.ts`, and a test fails if a file reads it
through an alias. A release writes them into `.env.production` from the Terraform output
`frontend_build_env`; nothing is set by hand.

## Code layout

```
app/frontend/
├── index.html            page skeleton; links src/styles/index.css and src/main.ts
├── vite.config.ts        build (dist/), Firebase SDK in its own chunk
├── tsconfig.json         strict TypeScript; tests compile to .test-build/ (not served)
├── Dockerfile            production image: Vite build served by nginx on port 8080 (Cloud Run)
├── nginx.conf            SPA fallback, cache headers, /health
├── .env.example          build-time variables (above)
├── .env.demo             demo mode values (`npm run dev:demo`)
└── src/
    ├── main.ts           entry point: builds the objects and wires them, no logic of its own
    ├── config/           env.ts: the only place that reads import.meta.env
    ├── domain/           pure rules, no DOM: viewport maths, brush, token bucket, palette,
    │                     pixel type, inspector text
    ├── render/           painting on a 2D canvas: canvas-renderer.ts (chunks, pending pixels,
    │                     grid), minimap.ts
    ├── realtime/         live updates: realtime-manager.ts (visible chunks, system state,
    │                     own rate-limit bucket), stream-provider.ts (SSE stream of the realtime
    │                     service), mock-provider.ts (local dev
    │                     and tests), demo-provider.ts (demo mode: simulated worker, admin,
    │                     artwork), create-provider.ts (picks one)
    ├── services/         outside world: api.ts (POST /draw), auth.ts (Discord OAuth2),
    │                     firebase.ts (Firebase app, sign-in)
    ├── app/              behaviour: view.ts (viewport, frames, URL hash), session.ts (login,
    │                     Firebase user, budget), drawing.ts (a stroke, pending expiry),
    │                     system-state.ts (pause, clear), canvas-status.ts (loading / sign-in card),
    │                     demo.ts (demo mode: simulated players and control panel)
    ├── ui/               DOM only: dom.ts (every element), icons.ts (Lucide), hud.ts, toast.ts,
    │                     toolbar.ts, palette-panel.ts, modals.ts, inspector-panel.ts, input.ts
    │                     (pointer, wheel, keyboard)
    ├── styles/           index.css imports one file per component: base (theme), tooltip, topbar,
    │                     tool-rail, color-bar, navigation, inspector, modals, toast,
    │                     canvas-overlay, demo, responsive, utilities
    └── tests/            cross-cutting tests: integration, Firestore rules (deny all)
```

Dependencies go one way: `main` → `app` → `ui` / `render` / `realtime` / `services` → `domain`.
Unit tests sit next to their module (`*.test.ts`).

The TypeScript holds no styling: it toggles classes and passes runtime values to the CSS as custom
properties (`--swatch-color` for a swatch, `--pixel-color` for the inspected colour, `--progress` for
the token bar) or as `data-cursor` on the canvas. The only colours in code are those painted on the
2D canvas (`render/canvas-renderer.ts`), which CSS cannot reach.

## Interface

A white sheet on a neutral grey desk, light panels with a thin border, one blue accent. Icons are
[Lucide](https://lucide.dev): `index.html` writes `<i data-lucide="…">` placeholders that
`ui/icons.ts` turns into SVG at start-up (only the icons listed there are bundled).

```
+-------------------------------------------------------------------------------------------+
| [Pixel Canvas 10,000 x 10,000 | * 288 tiles]          [coins 20/20 | N px | keys | Sign in] |
|                                                                   +----------------------+ |
| +----+                                                            | Pixel (x, y)       x | |
| |Draw|  B                                                         | Author / Modified    | |
| |Pick|  I, Alt+click                                              | Color                | |
| |Insp|  V, right click                                            | [Use this color]     | |
| |Pan |  H, Space                                                  +----------------------+ |
| |----|                                                                   +-------------+ |
| |Eras|  E                                                                | Overview    | |
| |Grid|  G                                                                |  (minimap)  | |
| |PNG |                                                                   +-------------+ |
| +----+         +-------------------------------------------------+      [- 100% + | o]  |
| [x, y]         | [colour] #ff0000 | 16 colours | recent | brush   |                       |
|                +-------------------------------------------------+                       |
+-------------------------------------------------------------------------------------------+
```

- **Top bar**: a live dot (green, amber while paused or offline) with the number of Firestore chunks
  listened to, an `Offline` badge when the network drops; on the right the pixel budget `N/limit` with
  the bar of the next pixel, the pixels sent, the shortcuts, Discord login (or the user name and sign
  out).
- **Tool rail** (left): Draw, Pick, Inspect, Pan, then Eraser (sets white `#ffffff`), Grid and Export
  (PNG of the current view). Each button has a tooltip with its shortcut; the active tool is blue.
- **Colour bar** (bottom centre): the active colour (click it for a custom colour), the 16-colour
  palette, always visible, the 6 recent colours, and the brush: 1, 3, 5, 9 px. Brushes above the
  budget (5 and 9 px at 20) have a dashed outline; the hint under them says what a click costs.
  Picking a colour switches back to the Draw tool.
- **Coordinates** (bottom left): the pixel under the pointer; click it, or press `J`, to jump to a
  position and zoom.
- **Overview and zoom** (bottom right): the whole grid with the current view in blue (click or drag
  on it to move there; the chevron folds it), zoom 5% to 5000% and back to the centre (5000, 5000).
- **Inspector** (top right, only while a pixel is selected): coordinates, author (Discord username),
  time of the last change, colour, and `Use this color`. An unpainted pixel shows
  `Empty (unpainted)` and `Never modified`. The inspected pixel gets a blue frame; close or `Esc`
  clears it.
- **URL hash**: the view syncs with `#x=…&y=…&z=…`, so a link opens the same place.
- **Banner and toasts**: an amber banner while an admin has paused the canvas (`/admin pause`), a
  toast after `/admin clear`. Toasts show above the colour bar, with an icon and a close button.
  Errors never stack: the existing error toast blinks red again and the token gauge shakes.
- **Canvas states**: light grey areas are still loading, white areas are loaded; a card says "Loading
  the canvas…" while nothing is loaded, asks to sign in when signed out, and a hint asks to zoom in
  when the view shows more chunks than are listened to. A pixel just drawn is half transparent until
  the server confirms it.

## Demo mode

`npm run dev:demo` (`vite --mode demo`, values in `.env.demo`) runs the whole interface without the
cloud, to try drawing locally:

- no Firebase, no request to the API Gateway, and the Discord button signs in a simulated user;
- a stroke is answered 202 at once, then applied after a delay, as POST `/draw` → Pub/Sub →
  `draw-worker` → Firestore → snapshot would: the pixel stays half transparent, then turns solid;
- the canvas starts with some artwork around (5000, 5000), and simulated players draw where you look;
- the budget is the same token bucket as in production (20 pixels, refilled 20 per minute);
- a **Demo mode** panel (top right) sets the other players (off, calm, busy), the worker latency, a
  share of strokes the worker refuses (they disappear after 20 s with a warning), and plays the admin
  commands: pause / resume and clear.

`.env.demo` blanks the Firebase, Discord and gateway variables, so it wins over a local `.env`.
Without `VITE_DEMO_MODE`, `npm run dev` keeps the plain in-memory provider.

## Input

The same Pointer Events handle mouse, pen and touch.

| Action | Control |
|---|---|
| Apply the tool (draw, inspect, pick) | Click or tap without moving; it applies on release |
| Pan | Drag more than 6 CSS px, with any tool; or middle click, `Space` + drag, the Pan tool |
| Zoom | Mouse wheel (at the cursor), or two-finger pinch (zooms and pans together) |
| Inspect | Right click, or the Inspect tool |
| Pick a color | The Pick tool, or `Alt` + click |

A drag or a pinch never draws, and holding the button never draws in bursts. After a pinch, the
finger left on the screen keeps panning.

| Key | Action |
|---|---|
| `B` / `V` / `I` / `H` | Draw / Inspect / Pick / Pan tool |
| `Space` (held) | Temporary pan |
| `E` | Quick eraser (white) |
| `G` | Grid on / off |
| `1` `2` `3` `4` | Brush 1px, 3px, 5px, 9px |
| `+` `=` / `-` `_` | Zoom in (×1.25) / out (×0.8) |
| `0` or `C` | Recenter on (5000, 5000) |
| `J` | Jump to coordinates |
| `?` | Shortcuts help |
| `Esc` | Close the modal, otherwise deselect |

The layout adapts to the screen (breakpoints at 1180, 960, 760 and 640 px, plus `hover: none` for
touch screens): the colour bar drops the hex label and the recent colours, the minimap disappears
below 960 px, and on a phone the colour bar spans the width and scrolls, the rail keeps the tools a
tap needs, and the 5px / 9px brushes and the zoom buttons go (pinch instead).

## Rules

- **Discord login required**: drawing needs a Discord sign-in (a Firebase ID token sent to the
  gateway). Without `VITE_DISCORD_CLIENT_ID`, or in demo mode, the button signs in a simulated user
  `DiscordUser#XXXX` for local work.
- **Token bucket**: the worker's own bucket, read live from `ratelimits/{discord id}`: 20 pixels at
  most by default (or the `/admin ratelimit` override), refilled continuously at that rate per minute,
  shared with the Discord `/draw`. Signing out and in, or reloading, does not reset it.
- **A stroke is never cut**: a 5px (25 pixels) or 9px (81 pixels) stroke exceeds the 20-token
  capacity, so it is refused with an explanation instead of being truncated (#83).
- **Pending pixels**: a stroke shows at once, half transparent, until a chunk snapshot carries it. The
  worker answers the browser nothing, so a stroke it refuses (rate limit, pause, error) is removed
  after 20 s with a toast; a pixel the API refuses is removed at once and its token given back.
- **One request per pixel**: a stroke is sent as one `POST /draw` per pixel, all at once (9px brush:
  81 requests of 1 pixel), so the server's rate limiter decides pixel by pixel.
- **Admin events**, read from `config/system`: `/admin pause` blocks drawing and shows the banner,
  `/admin resume` lifts it, `/admin clear` empties the canvas (`clearAll()`) and the selection.
- **No polling**: one Server-Sent Events stream from the realtime service for the visible 64 × 64
  chunks (400 at most), `config/system` and the user's bucket; the browser never talks to Firestore.
  A draw goes `POST <gateway>/draw` → `web-draw-proxy` → Pub/Sub `pixel-draw-events` → `draw-worker`
  → Firestore → `realtime` → stream ([ADR-0024](../../docs/adr/0024-containers-on-cloud-run-no-firestore-in-the-browser.md)). The only timer
  is a UI clock (token gauge, pending expiry) with no network access.

## Tests

`npm test` compiles with `tsc` into `.test-build/`, then runs the Node.js test runner on every
`*.test.js` there:

- `domain/viewport.test.ts`: screen/world projection, zoom at a point, grid bounds;
- `domain/brush.test.ts`: brush geometry and the no-truncation rule;
- `domain/tokens.test.ts`: the token bucket (refill, override, wait before a stroke);
- `domain/palette.test.ts`: palette and recent colours;
- `domain/inspector.test.ts`: painted, unpainted and out-of-bounds pixels;
- `render/canvas-renderer.test.ts`: chunks loaded or not, snapshots, pending pixels, `clearAll`;
- `render/minimap.test.ts`: minimap size and rendering of the view and the pixels;
- `realtime/realtime-manager.test.ts`: visible chunks, listeners without polling, remote draws,
  full-chunk snapshots, stop / restart;
- `realtime/stream-provider.test.ts`: one stream for all chunks, replaced on viewport change,
  closed when nothing is listened to, 401 reported as `permission-denied`;
- `services/api.test.ts`: draw client, errors, authorization header, one request per pixel (burst),
  `import.meta.env` read in one piece;
- `services/auth.test.ts`: anti-CSRF state, Discord login, logout;
- `app/canvas-status.test.ts`: which card or hint the canvas shows;
- `tests/rules.test.ts`: `firestore.rules` denies every client read and write;
- `tests/integration.test.ts`: draw, publish, listen and render end to end.

## Deployment

The `frontend` Cloud Run service of each project, running the image of `Dockerfile`: nginx serves
`dist/` (`nginx.conf`: every unknown path falls back to `/index.html`, `/assets/*` cached one year
`immutable`, the rest `no-cache`). Each release (tag `vX.Y.Z`) builds the image with the
environment's `.env.production`, pushes it and deploys it with the `frontend-deploy` workflow after
the serverless stack is applied. Locally: `docker build -t frontend . && docker run -p 8080:8080 frontend`.
See [docs/frontend.md](../../docs/frontend.md#9-build-and-deployment-issue-168-adr-0024).
