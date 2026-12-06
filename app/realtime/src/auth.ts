/**
 * Verifies the Firebase ID token the browser sends (`Authorization: Bearer <token>`).
 *
 * The same checks API Gateway does on /draw (infra/serverless/openapi.yaml.tftpl): signature against
 * Google's securetoken keys, issuer https://securetoken.google.com/<project>, audience <project>, not
 * expired. This service is not behind the gateway (API Gateway does not stream responses), so it checks
 * the token itself.
 */

import { OAuth2Client } from 'google-auth-library';

const SECURETOKEN_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export interface VerifiedUser {
  /** Firebase UID, `discord:<discord user id>` for users created by auth-callback. */
  uid: string;
}

export type VerifyToken = (token: string) => Promise<VerifiedUser | null>;

export function firebaseTokenVerifier(projectId: string, fetchFn: typeof fetch = fetch): VerifyToken {
  const client = new OAuth2Client();
  let certs: Record<string, string> | null = null;
  let certsExpireAt = 0;

  async function getCerts(): Promise<Record<string, string>> {
    if (certs && Date.now() < certsExpireAt) return certs;
    const res = await fetchFn(SECURETOKEN_CERTS_URL);
    if (!res.ok) throw new Error(`securetoken certificates: HTTP ${res.status}`);
    certs = (await res.json()) as Record<string, string>;
    const maxAge = /max-age=(\d+)/.exec(res.headers.get('cache-control') ?? '');
    certsExpireAt = Date.now() + (maxAge ? Number(maxAge[1]) * 1000 : 3_600_000);
    return certs;
  }

  return async (token) => {
    try {
      const ticket = await client.verifySignedJwtWithCertsAsync(token, await getCerts(), projectId, [
        `https://securetoken.google.com/${projectId}`,
      ]);
      const uid = ticket.getPayload()?.sub;
      return uid ? { uid } : null;
    } catch {
      return null;
    }
  };
}
