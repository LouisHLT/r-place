/**
 * The user session: Discord login, Firebase sign-in, and the drawing budget.
 *
 * - Discord login: `authManager` (services/auth.ts) keeps the profile and the custom token.
 * - Firebase: the rules only serve signed-in users, so the listeners are opened when Firebase has a
 *   user (login, or session restored on reload) and closed, with the canvas forgotten, on sign-out.
 *   On reload the saved Firebase session is reused; if it is gone and the 1-hour custom token too,
 *   the user is signed out with a toast.
 * - Budget: the worker's bucket `ratelimits/{discord id}`, read live (domain/tokens.ts). It survives a
 *   sign-out and sign-in, a reload, and a `/draw` on Discord, because it lives on the server.
 */

import { authManager, type UserProfile } from '../services/auth.js';
import { ensureFirebaseSession, getFirebaseIdToken, isFirebaseEnabled, onFirebaseUserChange } from '../services/firebase.js';
import { DEMO_MODE, env } from '../config/env.js';
import {
  TokenBucket,
  availableTokens,
  bucketFromDoc,
  consumeTokens,
  fullBucket,
  refundTokens,
  secondsUntilAvailable,
} from '../domain/tokens.js';
import type { RealtimeManager } from '../realtime/realtime-manager.js';
import type { ToastType } from '../ui/toast.js';

export interface SessionEvents {
  /** The Firebase user changed: `uid` is `discord:<id>`, or null once signed out. */
  onFirebaseUser(uid: string | null): void;
  /** The Discord profile changed (login, logout, session restored). */
  onDiscordUser(user: UserProfile | null): void;
  /** The budget changed (server update, stroke, refund). */
  onBudget(): void;
  toast(message: string, type: ToastType): void;
}

export class Session {
  public readonly firebaseEnabled = isFirebaseEnabled();
  private firebaseUid: string | null = null;
  private bucket: TokenBucket = fullBucket(Date.now());
  private stopBudgetListener: (() => void) | null = null;

  constructor(
    private readonly realtime: RealtimeManager,
    private readonly events: SessionEvents
  ) {}

  public start(): void {
    onFirebaseUserChange((uid) => this.handleFirebaseUser(uid));

    authManager.onAuthStateChanged((user) => {
      this.events.onDiscordUser(user);
      if (!user) return;
      // No toast here: this also runs when the session is restored on every reload.
      void ensureFirebaseSession(user.id, authManager.getSessionToken()).then((ok) => {
        if (!ok && authManager.getCurrentUser()?.id === user.id) {
          authManager.logout();
          this.events.toast('Your session has expired: sign in with Discord again.', 'warning');
        }
      });
    });

    this.handleOAuthReturn();
  }

  // ---------------------------------------------------------------------------------------------
  // Identity
  // ---------------------------------------------------------------------------------------------

  /** Firebase signed in (always true without Firebase: local development reads the mock freely). */
  public isSignedIn(): boolean {
    return !this.firebaseEnabled || this.firebaseUid !== null;
  }

  public hasFirebaseUser(): boolean {
    return this.firebaseUid !== null;
  }

  public isDiscordLoggedIn(): boolean {
    return authManager.isAuthenticated();
  }

  public username(): string {
    return authManager.getCurrentUser()?.username || 'Anonymous';
  }

  public idToken(): Promise<string | null> {
    return getFirebaseIdToken();
  }

  public login(): void {
    // Real Discord OAuth2 when the application ID was built in; simulated login in local dev only.
    authManager.loginWithDiscord(DEMO_MODE ? undefined : env.VITE_DISCORD_CLIENT_ID || undefined);
  }

  public logout(): void {
    authManager.logout();
  }

  // ---------------------------------------------------------------------------------------------
  // Budget
  // ---------------------------------------------------------------------------------------------

  public limit(): number {
    return this.bucket.limit;
  }

  public availableTokens(now: number = Date.now()): number {
    return availableTokens(this.bucket, now);
  }

  public secondsUntil(count: number, now: number = Date.now()): number {
    return secondsUntilAvailable(this.bucket, count, now);
  }

  public spend(count: number, now: number = Date.now()): void {
    this.bucket = consumeTokens(this.bucket, count, now);
    this.events.onBudget();
  }

  /** Gives back the tokens of a stroke the API refused before the worker counted it. */
  public refund(count: number, now: number = Date.now()): void {
    this.bucket = refundTokens(this.bucket, count, now);
    this.events.onBudget();
  }

  // ---------------------------------------------------------------------------------------------

  private handleFirebaseUser(uid: string | null): void {
    this.firebaseUid = uid;
    this.stopBudgetListener?.();
    this.stopBudgetListener = null;
    // Until the server document arrives (a few ms), assume a full bucket.
    this.bucket = fullBucket(Date.now());

    const discordId = uid ? /^discord:(\d+)$/.exec(uid)?.[1] : undefined;
    if (discordId) {
      this.stopBudgetListener = this.realtime.subscribeRateLimit(discordId, (doc) => {
        this.bucket = bucketFromDoc(doc, Date.now());
        this.events.onBudget();
      });
    }
    this.events.onFirebaseUser(uid);
    this.events.onBudget();
  }

  /** Back from Discord with `?code=...&state=...`: exchange the code, then clean the URL. */
  private handleOAuthReturn(): void {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) return;

    window.history.replaceState({}, document.title, window.location.pathname);
    void authManager.handleOAuthReturn(code, state).then((result) => {
      if (result.success) {
        this.events.toast('Discord login successful!', 'success');
      } else {
        this.events.toast(`Discord login failed: ${result.error || 'Error'}`, 'error');
      }
    });
  }
}
