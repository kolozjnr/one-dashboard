import { createHmac, timingSafeEqual } from 'node:crypto';
import { IntegrationError, isSocialProduct, type SocialProduct } from './integrations.types';

/**
 * Signed OAuth `state` parameter (CSRF protection for every provider redirect
 * — Meta, TikTok and X all reuse it).
 *
 * Stateless by design: the payload carries the workspace, the initiating user,
 * the product, an optional PKCE code_verifier and an expiry, all bound by an
 * HMAC over the JWT_SECRET key material. The authorization code the provider
 * returns is single-use at the provider, which closes the replay window on the
 * callback itself. No server-side state store means a lost Redis or cleaned
 * table can never strand a login flow.
 *
 * The PKCE verifier travels inside the payload rather than in a cookie because
 * the callback is a cross-site redirect handled by a `@Public()` endpoint: X's
 * authorization code is single-use and expires in 30 seconds, and the verifier
 * alone (or the code alone) cannot exchange a token — both are useless without
 * the other.
 *
 * The payload is signed, not encrypted, so a verifier written as plaintext
 * would be readable by anyone holding the authorization URL (the browser gets
 * that URL, and it travels through the provider). Callers that have an
 * encryption service (the integrations vault) pass `seal`/`open`; new states
 * then carry an AES-GCM envelope in `cv`. Legacy plaintext states are still
 * accepted for the 10-minute rollout window.
 */
export interface OAuthStatePayload {
  v: 1;
  /** Product this authorization was started for — the callback must match. */
  p: SocialProduct;
  /** Workspace the accounts will be connected to. */
  w: string;
  /** User who started the flow (state is not a session; this is binding only). */
  u: string;
  /** Random nonce so two flows from the same user are never interchangeable. */
  n: string;
  /**
   * PKCE code_verifier for flows that use it (X, TikTok Desktop). New states
   * store an AES-GCM envelope (`v1:...`); plaintext is accepted only as a
   * legacy value from an in-flight flow.
   */
  cv?: string;
  /**
   * Discovery mode: the callback must NOT auto-store every discovered account;
   * it creates a short-lived selection the person completes explicitly.
   */
  s?: boolean;
  /** Reconnect mode: the discovered account updates this existing row. */
  r?: string;
  /** Unix millis after which the state is rejected. */
  exp: number;
}

const STATE_TTL_MS = 10 * 60 * 1000;

function sign(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body).digest('base64url');
}

export function createOAuthState(
  input: {
    product: SocialProduct;
    workspaceId: string;
    userId: string;
    nonce: string;
    codeVerifier?: string;
    select?: boolean;
    reconnectAccountId?: string;
  },
  secret: string,
  /** Optional AES-GCM sealer so the verifier is never readable from `state`. */
  seal?: (value: string) => string,
): string {
  const payload: OAuthStatePayload = {
    v: 1,
    p: input.product,
    w: input.workspaceId,
    u: input.userId,
    n: input.nonce,
    ...(input.codeVerifier ? { cv: seal ? seal(input.codeVerifier) : input.codeVerifier } : {}),
    ...(input.select ? { s: true } : {}),
    ...(input.reconnectAccountId ? { r: input.reconnectAccountId } : {}),
    exp: Date.now() + STATE_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body, secret)}`;
}

/** Verifies signature, expiry and shape. Throws STATE_INVALID on any mismatch. */
export function verifyOAuthState(
  state: string | undefined,
  secret: string,
  /** Optional AES-GCM opener matching the sealer used by createOAuthState. */
  open?: (value: string) => string,
): OAuthStatePayload {
  const invalid = new IntegrationError(
    'STATE_INVALID',
    'The sign-in link is invalid or has expired. Please start the connection again.',
    400,
  );
  if (!state) throw invalid;
  const [body, signature] = state.split('.');
  if (!body || !signature) throw invalid;

  const expected = Buffer.from(sign(body, secret));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) throw invalid;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalid;
  }
  if (typeof payload !== 'object' || payload === null) throw invalid;
  const candidate = payload as Partial<OAuthStatePayload>;
  if (
    candidate.v !== 1 ||
    typeof candidate.p !== 'string' ||
    !isSocialProduct(candidate.p) ||
    typeof candidate.w !== 'string' ||
    !candidate.w ||
    typeof candidate.u !== 'string' ||
    !candidate.u ||
    typeof candidate.n !== 'string' ||
    !candidate.n ||
    (candidate.s !== undefined && typeof candidate.s !== 'boolean') ||
    (candidate.r !== undefined && (typeof candidate.r !== 'string' || !candidate.r)) ||
    typeof candidate.exp !== 'number' ||
    candidate.exp < Date.now()
  ) {
    throw invalid;
  }

  let codeVerifier = candidate.cv;
  if (codeVerifier !== undefined) {
    if (typeof codeVerifier !== 'string' || !codeVerifier) throw invalid;
    if (codeVerifier.startsWith('v1:')) {
      // Encrypted verifier: without the matching opener there is nothing the
      // callback could safely send to the provider.
      if (!open) throw invalid;
      try {
        codeVerifier = open(codeVerifier);
      } catch {
        throw invalid;
      }
      if (!codeVerifier) throw invalid;
    }
  }

  return {
    ...(candidate as OAuthStatePayload),
    ...(codeVerifier !== undefined ? { cv: codeVerifier } : {}),
  };
}
