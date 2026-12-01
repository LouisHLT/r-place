/**
 * What the canvas area shows on top of the grid. Pure: decided from the state, drawn by ui/hud.ts.
 * - signed out (real Firestore only): the canvas cannot be read, ask to sign in;
 * - signed in but the Firebase session is not ready yet: "connecting";
 * - listeners refused: the session is no longer accepted, ask to sign in again;
 * - nothing of the visible area loaded yet: "loading" (grey chunks are areas still loading);
 * - zoomed out beyond the listened area: a hint to zoom in.
 */

export interface CanvasStatusInput {
  firebaseEnabled: boolean;
  firebaseSignedIn: boolean;
  discordLoggedIn: boolean;
  listenerRefused: boolean;
  listening: boolean;
  listenedChunks: number;
  loadingChunks: number;
  viewportTruncated: boolean;
}

export interface CanvasStatus {
  message: string | null;
  showLogin: boolean;
  showSpinner: boolean;
  showZoomHint: boolean;
}

export function canvasStatus(input: CanvasStatusInput): CanvasStatus {
  let message: string | null = null;
  let showLogin = false;
  let showSpinner = false;

  if (input.firebaseEnabled && !input.firebaseSignedIn) {
    if (input.discordLoggedIn) {
      message = 'Connecting your session…';
      showSpinner = true;
    } else {
      message = 'Sign in with Discord to see the canvas live and paint on it.';
      showLogin = true;
    }
  } else if (input.listenerRefused) {
    message = 'The canvas could not be read: your session is no longer accepted. Sign in again.';
    showLogin = true;
  } else if (input.listening && input.listenedChunks > 0 && input.loadingChunks === input.listenedChunks) {
    message = 'Loading the canvas…';
    showSpinner = true;
  }

  return { message, showLogin, showSpinner, showZoomHint: message === null && input.viewportTruncated };
}
