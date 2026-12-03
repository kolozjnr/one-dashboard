'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createPkceVerifier,
  pkceChallengeS256,
  pkceChallengeS256Hex,
} = require('../dist/modules/integrations/pkce.js');

/** RFC 7636 Appendix B verifier. */
const RFC_VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

test('generated verifier is 43 base64url characters', () => {
  const verifier = createPkceVerifier();
  assert.match(verifier, /^[A-Za-z0-9_-]{43}$/);
});

test('X keeps the RFC 7636 base64url challenge', () => {
  assert.equal(
    pkceChallengeS256(RFC_VERIFIER),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
});

test('TikTok Desktop uses lowercase hex SHA-256, not base64url', () => {
  assert.equal(
    pkceChallengeS256Hex(RFC_VERIFIER),
    '13d31e961a1ad8ec2f16b10c4c982e0876a878ad6df144566ee1894acb70f9c3',
  );
  assert.match(pkceChallengeS256Hex(RFC_VERIFIER), /^[0-9a-f]{64}$/);
});
