/**
 * Entry point of the realtime service container (Cloud Run, ADR-0024).
 *
 * Environment:
 * - PORT                  set by Cloud Run (8080 by default);
 * - GOOGLE_CLOUD_PROJECT  the project of the Firestore database and of the Firebase users;
 * - FRONTEND_ORIGIN       the only origin allowed by CORS.
 */

import { createServer } from 'node:http';
import { Firestore } from '@google-cloud/firestore';
import { DocHub, type DocSource } from './hub.js';
import { firebaseTokenVerifier } from './auth.js';
import { createHandler } from './server.js';

const projectId = process.env.GOOGLE_CLOUD_PROJECT;
const frontendOrigin = process.env.FRONTEND_ORIGIN;
if (!projectId || !frontendOrigin) {
  console.error(JSON.stringify({ severity: 'ERROR', message: 'GOOGLE_CLOUD_PROJECT and FRONTEND_ORIGIN are required.' }));
  process.exit(1);
}

const firestore = new Firestore({ projectId });

const firestoreSource: DocSource = {
  watch(path, onData, onError) {
    return firestore.doc(path).onSnapshot(
      (snapshot) => onData(snapshot.exists ? (snapshot.data() as Record<string, unknown>) : null),
      (error) => {
        console.error(JSON.stringify({ severity: 'ERROR', message: 'Firestore listener failed', path, error: String(error) }));
        onError(error);
      }
    );
  },
};

const server = createServer(
  createHandler({
    hub: new DocHub(firestoreSource),
    verifyToken: firebaseTokenVerifier(projectId),
    frontendOrigin,
  })
);

// Streams are long requests: no Node timeout, Cloud Run's request timeout ends them (the browser reconnects).
server.requestTimeout = 0;
server.headersTimeout = 30_000;

const port = Number(process.env.PORT ?? 8080);
server.listen(port, () => {
  console.log(JSON.stringify({ severity: 'INFO', message: `realtime listening on ${port}` }));
});

// Cloud Run sends SIGTERM before stopping an instance: close the streams, the browsers reconnect elsewhere.
process.on('SIGTERM', () => {
  server.close();
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 2_000).unref();
});
