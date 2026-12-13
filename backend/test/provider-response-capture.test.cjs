'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  captureModeFromEnv,
  captureProviderResponses,
  recordProviderResponse,
  redactSensitiveText,
  sanitizeEndpoint,
  sanitizeProviderPayload,
} = require('../dist/modules/analytics/provider-response-capture.js');

test('redactSensitiveText removes credentials from free text and URLs', () => {
  const redacted = redactSensitiveText(
    'GET https://api.example.com/me?access_token=supersecret&fields=id Authorization: Bearer abcdefghijklmnop',
  );

  assert.equal(redacted.includes('supersecret'), false);
  assert.equal(redacted.includes('abcdefghijklmnop'), false);
  assert.match(redacted, /access_token=\[redacted\]/);
  assert.match(redacted, /Bearer \[redacted\]/);
});

test('sanitizeProviderPayload redacts secrets recursively and preserves ordinary data', () => {
  const result = sanitizeProviderPayload({
    id: 'account-1',
    access_token: 'token-value',
    nested: {
      Authorization: 'Bearer somethinglong',
      cookie: 'session=abc',
      metrics: [{ views: 10 }, { views: 12 }],
      note: 'see ?client_secret=hidden',
    },
  });

  assert.equal(result.truncated, false);
  const payload = result.payload;
  assert.equal(payload.id, 'account-1');
  assert.equal(payload.access_token, '[redacted]');
  assert.equal(payload.nested.Authorization, '[redacted]');
  assert.equal(payload.nested.cookie, '[redacted]');
  assert.deepEqual(payload.nested.metrics, [{ views: 10 }, { views: 12 }]);
  assert.equal(payload.nested.note.includes('hidden'), false);
});

test('sanitizeProviderPayload handles circular references and non-JSON values', () => {
  const input = { when: new Date('2026-12-13T10:00:00.000Z'), count: 5n, ok: true };
  input.self = input;

  const result = sanitizeProviderPayload(input);
  assert.equal(result.payload.when, '2026-12-13T10:00:00.000Z');
  assert.equal(result.payload.count, '5');
  assert.equal(result.payload.ok, true);
  assert.equal(result.payload.self, '[circular]');
});

test('sanitizeProviderPayload caps arrays and marks the payload truncated', () => {
  const result = sanitizeProviderPayload([1, 2, 3, 4], { maxArrayItems: 2 });

  assert.equal(result.truncated, true);
  assert.deepEqual(result.payload, [1, 2, '[+2 more]']);
});

test('sanitizeProviderPayload replaces an oversized payload with a bounded preview', () => {
  const result = sanitizeProviderPayload({ data: 'x'.repeat(1_000) }, { maxBytes: 200 });

  assert.equal(result.truncated, true);
  assert.equal(result.size, 200);
  assert.equal(result.payload.__truncated, true);
  assert.ok(result.payload.originalBytes > 200);
  assert.equal(typeof result.payload.preview, 'string');
  assert.ok(result.payload.preview.length <= 200);
});

test('sanitizeEndpoint keeps the path but redacts secret query values', () => {
  const endpoint = sanitizeEndpoint(
    'https://graph.facebook.com/v20.0/ig-user/insights?access_token=secret-token&fields=id,name',
  );

  assert.equal(endpoint.includes('secret-token'), false);
  assert.match(endpoint, /\/v20\.0\/ig-user\/insights/);
  assert.match(endpoint, /access_token=%5Bredacted%5D/);
  assert.match(endpoint, /fields=id%2Cname/);
});

test('capture policy defaults to errors and accepts only known modes', () => {
  assert.equal(captureModeFromEnv({}), 'errors');
  assert.equal(captureModeFromEnv({ ANALYTICS_RAW_CAPTURE: 'ALL' }), 'all');
  assert.equal(captureModeFromEnv({ ANALYTICS_RAW_CAPTURE: 'off' }), 'off');
  assert.equal(captureModeFromEnv({ ANALYTICS_RAW_CAPTURE: 'sometimes' }), 'errors');
});

test('errors mode stores failed calls only and records the sanitized exchange', async () => {
  const outcome = await captureProviderResponses(
    { workspaceId: 'workspace-1', accountId: 'account-1', providerKey: 'instagram', mode: 'errors' },
    async () => {
      recordProviderResponse({ method: 'get', url: 'https://api.example.com/ok', status: 200, body: { ok: true } });
      recordProviderResponse({
        method: 'get',
        url: 'https://api.example.com/fail?access_token=secret',
        status: 500,
        body: { access_token: 'secret', error: 'boom' },
        errorKind: 'UPSTREAM',
      });
      return 'result';
    },
  );

  assert.equal(outcome.result, 'result');
  assert.equal(outcome.entries.length, 1);
  const entry = outcome.entries[0];
  assert.equal(entry.workspaceId, 'workspace-1');
  assert.equal(entry.accountId, 'account-1');
  assert.equal(entry.providerKey, 'instagram');
  assert.equal(entry.method, 'GET');
  assert.equal(entry.httpStatus, 500);
  assert.equal(entry.errorKind, 'UPSTREAM');
  assert.equal(entry.payload.access_token, '[redacted]');
  assert.equal(entry.endpoint.includes('secret'), false);
});

test('off mode stores nothing, even failures', async () => {
  const outcome = await captureProviderResponses(
    { workspaceId: 'workspace-1', providerKey: 'instagram', mode: 'off' },
    async () => {
      recordProviderResponse({ method: 'get', url: 'https://api.example.com/fail', status: 500 });
      return null;
    },
  );

  assert.equal(outcome.entries.length, 0);
});

test('sampled mode is deterministic and respects the sample rate bounds', async () => {
  const all = await captureProviderResponses(
    { workspaceId: 'workspace-1', providerKey: 'instagram', mode: 'sampled', sampleRate: 1 },
    async () => {
      recordProviderResponse({ method: 'get', url: 'https://api.example.com/ok', status: 200 });
      return null;
    },
  );
  assert.equal(all.entries.length, 1);

  const none = await captureProviderResponses(
    { workspaceId: 'workspace-1', providerKey: 'instagram', mode: 'sampled', sampleRate: 0 },
    async () => {
      recordProviderResponse({ method: 'get', url: 'https://api.example.com/ok', status: 200 });
      return null;
    },
  );
  assert.equal(none.entries.length, 0);
});

test('capture windows cap the number of stored entries', async () => {
  const outcome = await captureProviderResponses(
    { workspaceId: 'workspace-1', providerKey: 'instagram', mode: 'all', maxEntries: 2 },
    async () => {
      for (let index = 0; index < 4; index += 1) {
        recordProviderResponse({ method: 'get', url: `https://api.example.com/${index}`, status: 200 });
      }
      return null;
    },
  );

  assert.equal(outcome.entries.length, 2);
});

test('a thrown provider call is returned, not swallowed, with its captured failure', async () => {
  const outcome = await captureProviderResponses(
    { workspaceId: 'workspace-1', providerKey: 'instagram', mode: 'all' },
    async () => {
      recordProviderResponse({ method: 'get', url: 'https://api.example.com/fail', status: 503, errorKind: 'HTTP' });
      throw new Error('provider exploded');
    },
  );

  assert.equal(outcome.result, undefined);
  assert.ok(outcome.error instanceof Error);
  assert.equal(outcome.error.message, 'provider exploded');
  assert.equal(outcome.entries.length, 1);
});

test('recording outside a capture window is a no-op', () => {
  assert.doesNotThrow(() =>
    recordProviderResponse({ method: 'get', url: 'https://api.example.com/ok', status: 200, body: { ok: true } }),
  );
});
