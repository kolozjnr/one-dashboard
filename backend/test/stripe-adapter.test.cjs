'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StripeAdapter } = require('../dist/modules/payments/gateways/stripe.adapter.js');

test('Stripe surfaces off-session authentication requirements without retrying the charge', async () => {
  const adapter = new StripeAdapter();
  const originalFetch = global.fetch;
  const requests = [];
  const responses = [
    {
      status: 402,
      json: { error: { message: 'Authentication required', payment_intent: { id: 'pi_requires_auth' } } },
    },
    {
      status: 200,
      json: {
        id: 'pi_requires_auth',
        status: 'requires_action',
        amount: 5000,
        currency: 'usd',
        customer: 'cus_123',
        payment_method: 'pm_123',
        metadata: { reference: 'renewal-ref' },
      },
    },
  ];
  global.fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    const next = responses.shift();
    return { status: next.status, text: async () => JSON.stringify(next.json) };
  };

  try {
    const recurring = await adapter.chargeRecurring({
      reference: 'renewal-ref',
      amount: 50,
      currency: 'USD',
      email: 'person@example.com',
      description: 'Pro subscription',
      customerReference: 'cus_123',
      authorizationReference: 'pm_123',
      metadata: { reference: 'renewal-ref' },
    }, { secretKey: 'sk_test' }, { environment: 'test' });
    assert.equal(recurring.providerReference, 'pi_requires_auth');
    assert.equal(requests[0].init.headers['Idempotency-Key'], 'renewal-ref');

    const verified = await adapter.retrieve(recurring.providerReference, { secretKey: 'sk_test' }, { environment: 'test' });
    assert.equal(verified.outcome, 'FAILED');
    assert.equal(verified.requiresCustomerAction, true);
    assert.match(verified.failureReason, /authentication is required/i);
  } finally {
    global.fetch = originalFetch;
  }
});
