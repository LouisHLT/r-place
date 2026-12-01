import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canvasStatus, type CanvasStatusInput } from './canvas-status.js';

const ready: CanvasStatusInput = {
  firebaseEnabled: true,
  firebaseSignedIn: true,
  discordLoggedIn: true,
  listenerRefused: false,
  listening: true,
  listenedChunks: 10,
  loadingChunks: 0,
  viewportTruncated: false,
};

test('signed out: ask to sign in', () => {
  const status = canvasStatus({ ...ready, firebaseSignedIn: false, discordLoggedIn: false });
  assert.match(status.message ?? '', /Sign in with Discord/);
  assert.equal(status.showLogin, true);
});

test('Discord login known, Firebase not ready yet: connecting', () => {
  const status = canvasStatus({ ...ready, firebaseSignedIn: false });
  assert.match(status.message ?? '', /Connecting/);
  assert.equal(status.showSpinner, true);
});

test('nothing loaded yet: loading; partly loaded: no card', () => {
  assert.match(canvasStatus({ ...ready, loadingChunks: 10 }).message ?? '', /Loading/);
  assert.equal(canvasStatus({ ...ready, loadingChunks: 3 }).message, null);
});

test('refused listeners ask to sign in again', () => {
  const status = canvasStatus({ ...ready, listenerRefused: true });
  assert.match(status.message ?? '', /Sign in again/);
  assert.equal(status.showLogin, true);
});

test('the zoom hint only shows when no card does', () => {
  assert.equal(canvasStatus({ ...ready, viewportTruncated: true }).showZoomHint, true);
  assert.equal(canvasStatus({ ...ready, viewportTruncated: true, loadingChunks: 10 }).showZoomHint, false);
});

test('without Firebase (local development) there is no sign-in card', () => {
  const status = canvasStatus({ ...ready, firebaseEnabled: false, firebaseSignedIn: false, discordLoggedIn: false });
  assert.equal(status.message, null);
});
