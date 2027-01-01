'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PayPalAdapter } = require('../dist/modules/payments/gateways/paypal.adapter.js');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('PayPal capture webhook normalizes to a verified payment fact', () => {
  const adapter = new PayPalAdapter();
  const event = adapter.parseWebhook(Buffer.from(JSON.stringify({
    id: 'WH-1',
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: {
      id: 'CAPTURE-1',
      custom_id: 'mp_checkout_ref',
      amount: { value: '49.99', currency_code: 'USD' },
      supplementary_data: { related_ids: { order_id: 'ORDER-1' } },
    },
  })));

  assert.equal(event.kind, 'PAYMENT');
  assert.equal(event.outcome, 'SUCCEEDED');
  assert.equal(event.reference, 'mp_checkout_ref');
  assert.equal(event.providerReference, 'ORDER-1');
  assert.equal(event.providerPaymentId, 'CAPTURE-1');
  assert.equal(event.amount, 49.99);
  assert.equal(event.currency, 'USD');
});

test('PayPal verifies webhook signatures with PayPal and the configured webhook id', async () => {
  const adapter = new PayPalAdapter();
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'access-token' });
    return jsonResponse({ verification_status: 'SUCCESS' });
  };
  try {
    const valid = await adapter.verifyWebhookSignature(
      Buffer.from('{"id":"WH-1"}'),
      {
        'paypal-auth-algo': 'SHA256withRSA',
        'paypal-cert-url': 'https://api.paypal.com/cert',
        'paypal-transmission-id': 'transmission',
        'paypal-transmission-sig': 'signature',
        'paypal-transmission-time': '2026-01-01T00:00:00Z',
      },
      { clientId: 'client', clientSecret: 'secret', webhookId: 'webhook-id' },
      { environment: 'sandbox' },
    );

    assert.equal(valid, true);
    assert.match(requests[0].url, /sandbox/);
    assert.equal(requests[1].url, 'https://api-m.sandbox.paypal.com/v1/notifications/verify-webhook-signature');
    assert.equal(JSON.parse(requests[1].init.body).webhook_id, 'webhook-id');
    assert.equal(JSON.parse(requests[1].init.body).transmission_sig, 'signature');
  } finally {
    global.fetch = originalFetch;
  }
});

test('PayPal verification captures an approved order before reporting success', async () => {
  const adapter = new PayPalAdapter();
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init.method });
    if (String(url).endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'access-token' });
    if (init.method === 'GET') return jsonResponse({ id: 'ORDER-1', status: 'APPROVED', purchase_units: [{ reference_id: 'mp_ref', amount: { value: '25.00', currency_code: 'USD' } }] });
    return jsonResponse({
      id: 'ORDER-1',
      status: 'COMPLETED',
      purchase_units: [{
        custom_id: 'mp_ref',
        payments: { captures: [{ id: 'CAPTURE-1', status: 'COMPLETED', create_time: '2026-01-01T00:00:00Z', amount: { value: '25.00', currency_code: 'USD' } }] },
      }],
    });
  };
  try {
    const result = await adapter.retrieve('ORDER-1', { clientId: 'client', clientSecret: 'secret' }, { environment: 'sandbox' });
    assert.equal(result.outcome, 'SUCCEEDED');
    assert.equal(result.reference, 'mp_ref');
    assert.equal(result.providerPaymentId, 'CAPTURE-1');
    assert.equal(result.amount, 25);
    assert.equal(requests[1].method, 'GET');
    assert.equal(requests[2].method, 'POST');
    assert.match(requests[2].url, /\/v2\/checkout\/orders\/ORDER-1\/capture$/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('PayPal refunds the verified capture id and reports provider status', async () => {
  const adapter = new PayPalAdapter();
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    if (String(url).endsWith('/v1/oauth2/token')) return jsonResponse({ access_token: 'access-token' });
    return jsonResponse({
      id: 'REFUND-1',
      status: 'COMPLETED',
      amount: { value: '12.50', currency_code: 'USD' },
    });
  };
  try {
    const result = await adapter.refund({
      reference: 'mp_ref',
      providerReference: 'ORDER-1',
      providerPaymentId: 'CAPTURE-1',
      amount: 12.5,
      currency: 'USD',
      reason: 'Customer request',
    }, { clientId: 'client', clientSecret: 'secret' }, { environment: 'sandbox' });

    assert.equal(result.providerReference, 'REFUND-1');
    assert.equal(result.amount, 12.5);
    assert.equal(result.status, 'SUCCEEDED');
    assert.match(requests[1].url, /\/v2\/payments\/captures\/CAPTURE-1\/refund$/);
    assert.deepEqual(JSON.parse(requests[1].init.body), {
      amount: { currency_code: 'USD', value: '12.50' },
      note_to_payer: 'Customer request',
    });
  } finally {
    global.fetch = originalFetch;
  }
});
