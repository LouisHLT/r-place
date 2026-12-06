/**
 * Build-time configuration, read in one place.
 *
 * Vite replaces the exact expression `import.meta.env` with the `VITE_*` values at build time. It must
 * stay written in one piece: read through a variable holding `import.meta`, it is not replaced and is
 * undefined in the bundle (#191). Outside Vite (Node tests) it falls back to `process.env`.
 *
 * Values (app/frontend/.env.example; written by the frontend-deploy workflow from Terraform outputs):
 * - VITE_API_GATEWAY_URL: API Gateway origin; without it, `/api` (local dev).
 * - VITE_FIREBASE_*: Firebase web configuration (sign-in only); without VITE_FIREBASE_PROJECT_ID, the
 *   in-memory provider is used and nothing is persisted.
 * - VITE_REALTIME_URL: origin of the realtime service (Cloud Run) that streams canvas updates; without
 *   it, the in-memory provider is used.
 * - VITE_DISCORD_CLIENT_ID: Discord application ID; without it, a simulated login (local dev only).
 * - VITE_DEMO_MODE: `true` (`npm run dev:demo`, .env.demo) simulates the cloud locally: no Firebase, no
 *   request to the API, strokes applied after a delay, simulated players and admin controls.
 */

export type BuildEnv = Record<string, string | undefined>;

const viteEnv = (import.meta as unknown as { env?: BuildEnv }).env;

export const env: BuildEnv = viteEnv ?? (typeof process !== 'undefined' ? process.env : {});

/** Local demo: the cloud is simulated (realtime/demo-provider.ts, app/demo.ts). */
export const DEMO_MODE = env.VITE_DEMO_MODE === 'true';
