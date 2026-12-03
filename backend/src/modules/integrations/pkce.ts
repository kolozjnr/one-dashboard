import { createHash, randomBytes } from 'node:crypto';

/**
 * PKCE (RFC 7636) helpers shared by the OAuth 2.0 adapters.
 *
 * Two providers in this module use PKCE, but they do NOT agree on how the
 * challenge is encoded:
 *
 *  - X (OAuth 2.0) follows RFC 7636: base64url(SHA256(verifier)).
 *  - TikTok Desktop Login Kit requires lowercase hex(SHA256(verifier)) — not
 *    the RFC 7636 base64url form. TikTok's authorize endpoint rejects a
 *    base64url challenge with `param_error`/errCode=10007/
 *    `error_type=code_challenge` before it ever redirects back to us.
 *  - TikTok Web Login Kit does not use PKCE at all.
 *
 * Keep the two challenge functions separate: changing the base64url helper to
 * hex would break X, and changing the hex helper to base64url breaks TikTok
 * Desktop.
 */
export function createPkceVerifier(): string {
  // 32 random bytes -> 43 base64url chars, inside RFC 7636's 43-128 window.
  return randomBytes(32).toString('base64url');
}

/** RFC 7636 S256 challenge: base64url(SHA256(verifier)). Used by X. */
export function pkceChallengeS256(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('base64url');
}

/**
 * TikTok Desktop Login Kit S256 challenge: lowercase hex(SHA256(verifier)).
 *
 * Official Desktop docs: "You must use hex encoding of SHA256 to generate the
 * code challenge from the code verifier."
 */
export function pkceChallengeS256Hex(verifier: string): string {
  return createHash('sha256').update(verifier, 'utf8').digest('hex');
}
