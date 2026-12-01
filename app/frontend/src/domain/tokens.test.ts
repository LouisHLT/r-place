import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_PIXELS_PER_MINUTE,
  availableTokens,
  bucketFromDoc,
  consumeTokens,
  refundTokens,
  secondsUntilAvailable,
} from './tokens.js';

test('a missing bucket document is a full bucket at the default limit', () => {
  const bucket = bucketFromDoc(null, 1000);
  assert.equal(bucket.limit, DEFAULT_PIXELS_PER_MINUTE);
  assert.equal(availableTokens(bucket, 1000), DEFAULT_PIXELS_PER_MINUTE);
});

test('the bucket refills continuously, like the worker, up to the limit', () => {
  const bucket = bucketFromDoc({ tokens: 0, lastRefill: 0 }, 0);
  assert.equal(availableTokens(bucket, 30_000), 10); // half a minute at 20/min
  assert.equal(availableTokens(bucket, 120_000), 20); // capped
});

test('an admin override changes the limit, 0 disables drawing', () => {
  assert.equal(bucketFromDoc({ tokens: 5, lastRefill: 0, overrideLimit: 50 }, 0).limit, 50);
  const disabled = bucketFromDoc({ tokens: 0, lastRefill: 0, overrideLimit: 0 }, 0);
  assert.equal(availableTokens(disabled, 60_000), 0);
  assert.equal(secondsUntilAvailable(disabled, 1, 0), Infinity);
});

test('consume, refund and the wait before a stroke', () => {
  let bucket = bucketFromDoc(null, 0);
  bucket = consumeTokens(bucket, 9, 0);
  assert.equal(availableTokens(bucket, 0), 11);
  assert.equal(secondsUntilAvailable(bucket, 9, 0), 0);
  assert.equal(secondsUntilAvailable(bucket, 20, 0), 27); // 9 missing at 20/min
  bucket = refundTokens(bucket, 9, 0);
  assert.equal(availableTokens(bucket, 0), 20);
});
