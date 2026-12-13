'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const {
  createOAuthState,
  verifyOAuthState,
} = require('../dist/modules/integrations/oauth.state.js');
const {
  IntegrationsVaultService,
} = require('../dist/modules/integrations/integrations-vault.service.js');

const SECRET = 'test-secret-at-least-32-characters-long';
const INPUT = {
  product: 'tiktok',
  workspaceId: 'workspace-1',
  userId: 'user-1',
  nonce: 'nonce-1',
  codeVerifier: 'verifier-123',
};

function signWithoutStateHelper(payload, secret) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

test('round-trips a legacy plaintext verifier', () => {
  const state = createOAuthState(INPUT, SECRET);
  const payload = verifyOAuthState(state, SECRET);
  assert.equal(payload.p, 'tiktok');
  assert.equal(payload.w, 'workspace-1');
  assert.equal(payload.u, 'user-1');
  assert.equal(payload.cv, 'verifier-123');
});

test('seals the verifier in the state and opens it on callback', () => {
  // Stand-in for the integrations vault envelope; the contract is only that
  // sealed values start with "v1:" and are not the plaintext.
  const seal = (value) => `v1:${Buffer.from(value, 'utf8').toString('base64')}`;
  const open = (value) => Buffer.from(value.slice(3), 'base64').toString('utf8');

  const state = createOAuthState(INPUT, SECRET, seal);
  const body = JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8'));
  assert.notEqual(body.cv, 'verifier-123');
  assert.match(body.cv, /^v1:/);

  const payload = verifyOAuthState(state, SECRET, open);
  assert.equal(payload.cv, 'verifier-123');
});

test('round-trips through the real integrations vault envelope', () => {
  const vault = new IntegrationsVaultService({
    get: () => undefined,
    getOrThrow: () => SECRET,
  });

  const state = createOAuthState(INPUT, SECRET, (value) => vault.encrypt(value));
  const body = JSON.parse(Buffer.from(state.split('.')[0], 'base64url').toString('utf8'));
  assert.match(body.cv, /^v1:/);
  assert.notEqual(body.cv, 'verifier-123');

  const payload = verifyOAuthState(state, SECRET, (value) => vault.decrypt(value));
  assert.equal(payload.cv, 'verifier-123');
});

test('rejects a sealed verifier when no opener is supplied', () => {
  const seal = (value) => `v1:${Buffer.from(value, 'utf8').toString('base64')}`;
  const state = createOAuthState(INPUT, SECRET, seal);
  assert.throws(() => verifyOAuthState(state, SECRET), /invalid or has expired/i);
});

test('rejects a tampered payload even with a valid-looking signature', () => {
  const state = createOAuthState(INPUT, SECRET);
  const [body, signature] = state.split('.');
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  payload.w = 'attacker-workspace';
  const tamperedBody = Buffer.from(JSON.stringify(payload)).toString('base64url');

  assert.throws(
    () => verifyOAuthState(`${tamperedBody}.${signature}`, SECRET),
    /invalid or has expired/i,
  );
});

test('rejects an expired state', () => {
  const state = signWithoutStateHelper(
    {
      v: 1,
      p: 'tiktok',
      w: 'workspace-1',
      u: 'user-1',
      n: 'nonce-1',
      exp: Date.now() - 1,
    },
    SECRET,
  );

  assert.throws(() => verifyOAuthState(state, SECRET), /invalid or has expired/i);
});

test('carries the discovery and reconnect flags through the signature', () => {
  const state = createOAuthState(
    { ...INPUT, select: true, reconnectAccountId: 'account-1' },
    SECRET,
  );

  const payload = verifyOAuthState(state, SECRET);
  assert.equal(payload.s, true);
  assert.equal(payload.r, 'account-1');
});

test('omits the discovery and reconnect flags when not requested', () => {
  const payload = verifyOAuthState(createOAuthState(INPUT, SECRET), SECRET);
  assert.equal(payload.s, undefined);
  assert.equal(payload.r, undefined);
});

test('rejects a state with an empty reconnect id', () => {
  const state = signWithoutStateHelper(
    {
      v: 1,
      p: 'tiktok',
      w: 'workspace-1',
      u: 'user-1',
      n: 'nonce-1',
      r: '',
      exp: Date.now() + 60_000,
    },
    SECRET,
  );

  assert.throws(() => verifyOAuthState(state, SECRET), /invalid or has expired/i);
});

test('rejects a state with a non-boolean discovery flag', () => {
  const state = signWithoutStateHelper(
    {
      v: 1,
      p: 'tiktok',
      w: 'workspace-1',
      u: 'user-1',
      n: 'nonce-1',
      s: 'yes',
      exp: Date.now() + 60_000,
    },
    SECRET,
  );

  assert.throws(() => verifyOAuthState(state, SECRET), /invalid or has expired/i);
});

test('two attempts with different nonces and verifiers stay independent', () => {
  const first = createOAuthState({ ...INPUT, nonce: 'nonce-a', codeVerifier: 'verifier-a' }, SECRET);
  const second = createOAuthState({ ...INPUT, nonce: 'nonce-b', codeVerifier: 'verifier-b' }, SECRET);

  assert.notEqual(first, second);
  assert.equal(verifyOAuthState(first, SECRET).cv, 'verifier-a');
  assert.equal(verifyOAuthState(second, SECRET).cv, 'verifier-b');
});
