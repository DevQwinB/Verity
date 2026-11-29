/** What a session token claims, read without verifying its signature: good
 * enough for display and for the dashboard's expiry clock, never to authorise
 * anything (the backend verifies the token itself on every call). */
export interface SessionClaims {
  account: string | null;
  /** The token's `exp` in milliseconds since the epoch; null when it has none. */
  expires_at: number | null;
  /** The time left until `exp`, measured here. The browser schedules its
   * sign-out from this, so a wrong clock on the visitor's machine cannot sign
   * them out early or keep them signed in late. */
  expires_in_ms: number | null;
}

const SIGNED_OUT: SessionClaims = { account: null, expires_at: null, expires_in_ms: null };

export function readSessionClaims(token: string | undefined, now = Date.now()): SessionClaims {
  if (!token) return SIGNED_OUT;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    if (typeof payload.sub !== "string") return SIGNED_OUT;
    const expiresAt = typeof payload.exp === "number" ? payload.exp * 1000 : null;
    if (expiresAt !== null && now >= expiresAt) return SIGNED_OUT;
    return {
      account: payload.sub,
      expires_at: expiresAt,
      expires_in_ms: expiresAt === null ? null : expiresAt - now,
    };
  } catch {
    return SIGNED_OUT;
  }
}
