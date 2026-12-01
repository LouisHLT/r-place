/**
 * The user's drawing budget, shown in the HUD and checked before a stroke is sent.
 *
 * The worker enforces it (app/functions/draw-worker/src/store.ts, `evaluateTokenBucket`): a bucket of
 * `limit` pixels refilled continuously at `limit` pixels per minute, stored in `ratelimits/{userId}`
 * and shared by the web and the Discord bot. The browser reads that document (its own only, see
 * infra/serverless/firestore.rules) and applies the same formula, so the HUD shows the real budget,
 * also after a reload or a `/draw` on Discord. Without the document it starts from a full bucket.
 */

/** The `ratelimits/{discordUserId}` document of the signed-in user, as the worker writes it. */
export interface RateLimitDoc {
  tokens?: number;
  lastRefill?: number;
  overrideLimit?: number;
}

/** Default of the worker (DEFAULT_PIXELS_PER_MINUTE). An admin may override it per user. */
export const DEFAULT_PIXELS_PER_MINUTE = 20;

export interface TokenBucket {
  tokens: number;
  lastRefill: number;
  limit: number;
}

export function fullBucket(now: number, limit: number = DEFAULT_PIXELS_PER_MINUTE): TokenBucket {
  return { tokens: limit, lastRefill: now, limit };
}

/** The bucket as the worker stored it; a missing document is a full bucket. */
export function bucketFromDoc(doc: RateLimitDoc | null, now: number): TokenBucket {
  const limit = typeof doc?.overrideLimit === 'number' ? doc.overrideLimit : DEFAULT_PIXELS_PER_MINUTE;
  if (typeof doc?.tokens !== 'number' || typeof doc?.lastRefill !== 'number') {
    return fullBucket(now, limit);
  }
  return { tokens: doc.tokens, lastRefill: doc.lastRefill, limit };
}

/** Tokens available at `now` (same formula as the worker). */
export function availableTokens(bucket: TokenBucket, now: number): number {
  if (bucket.limit <= 0) return 0;
  const elapsed = Math.max(0, now - bucket.lastRefill);
  return Math.min(bucket.limit, bucket.tokens + (elapsed / 60_000) * bucket.limit);
}

/** The bucket after spending `count` tokens at `now`. */
export function consumeTokens(bucket: TokenBucket, count: number, now: number): TokenBucket {
  return { tokens: availableTokens(bucket, now) - count, lastRefill: now, limit: bucket.limit };
}

/** Gives back `count` tokens (a stroke the API refused before the worker counted it). */
export function refundTokens(bucket: TokenBucket, count: number, now: number): TokenBucket {
  return { tokens: Math.min(bucket.limit, availableTokens(bucket, now) + count), lastRefill: now, limit: bucket.limit };
}

/** Seconds until `count` tokens are available (0 when they already are). */
export function secondsUntilAvailable(bucket: TokenBucket, count: number, now: number): number {
  if (bucket.limit <= 0) return Infinity;
  const missing = count - availableTokens(bucket, now);
  return missing <= 0 ? 0 : Math.ceil((missing / bucket.limit) * 60);
}
