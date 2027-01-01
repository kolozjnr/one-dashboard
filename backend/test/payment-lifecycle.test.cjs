'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

const now = new Date();

test('Gateway provider keys and validation', () => {
  const { GATEWAY_PROVIDER_KEYS, isGatewayProviderKey } = require('../dist/modules/payments/gateway.types.js');
  assert.ok(Array.isArray(GATEWAY_PROVIDER_KEYS));
  assert.equal(GATEWAY_PROVIDER_KEYS.length, 4);
  assert.ok(GATEWAY_PROVIDER_KEYS.includes('paystack'));
  assert.ok(GATEWAY_PROVIDER_KEYS.includes('flutterwave'));
  assert.ok(GATEWAY_PROVIDER_KEYS.includes('stripe'));
  assert.ok(GATEWAY_PROVIDER_KEYS.includes('paypal'));
  assert.ok(isGatewayProviderKey('paystack'));
  assert.ok(!isGatewayProviderKey('invalid'));
});

test('Gateway registry functions', () => {
  const { adapterFor, registeredAdapters } = require('../dist/modules/payments/gateway.registry.js');
  const adapters = registeredAdapters();
  assert.equal(adapters.length, 4);
  for (const key of ['paystack', 'flutterwave', 'stripe', 'paypal']) {
    const adapter = adapterFor(key);
    assert.ok(adapter.key);
    assert.ok(adapter.displayName);
  }
  try {
    adapterFor('invalid');
    assert.fail('Should have thrown');
  } catch (e) {
    assert.ok(e.code === 'NOT_CONFIGURED');
  }
});

test('sameMoney comparison', () => {
  const { sameMoney } = require('../dist/modules/payments/gateway.util.js');
  assert.ok(sameMoney(50.00, 50.00, 'USD'));
  assert.ok(!sameMoney(50.00, 25.00, 'USD'));
  assert.ok(!sameMoney(50.00, 50.01, 'USD'));
  assert.ok(sameMoney(5000, 5000, 'USD'));
});

test('Currency normalization', () => {
  const { normalizeCurrency } = require('../dist/modules/payments/gateway.util.js');
  assert.equal(normalizeCurrency('usd'), 'USD');
  assert.equal(normalizeCurrency('USD'), 'USD');
  assert.equal(normalizeCurrency('eur'), 'EUR');
  assert.equal(normalizeCurrency(null), null);
  assert.equal(normalizeCurrency(undefined), null);
});

test('Body digest', () => {
  const { bodyDigest } = require('../dist/modules/payments/gateway.util.js');
  assert.equal(bodyDigest(Buffer.from(JSON.stringify({ id: 'test' }))), bodyDigest(Buffer.from(JSON.stringify({ id: 'test' }))));
  assert.notEqual(bodyDigest(Buffer.from(JSON.stringify({ id: 'test' }))), bodyDigest(Buffer.from(JSON.stringify({ id: 'different' }))));
  assert.ok(bodyDigest(Buffer.from('')).startsWith('sha256:'));
});

test('PaymentVerificationError codes', () => {
  const { PaymentVerificationError } = require('../dist/modules/payments/payment-processing.service.js');
  const payment = { provider: 'stripe', reference: 'internal-ref', amount: 50, currency: 'USD' };

  assert.throws(
    () => { const p = new (require('../dist/modules/payments/payment-processing.service.js').PaymentProcessingService)({}, {}, {}, {}, {}).assertEvidence(payment, { outcome: 'SUCCEEDED', reference: null, amount: 50, currency: 'USD' }); },
    (error) => error instanceof PaymentVerificationError && error.code === 'REFERENCE_MISSING',
  );

  assert.throws(
    () => { const p = new (require('../dist/modules/payments/payment-processing.service.js').PaymentProcessingService)({}, {}, {}, {}, {}).assertEvidence(payment, { outcome: 'SUCCEEDED', reference: 'other-ref', amount: 50, currency: 'USD' }); },
    (error) => error instanceof PaymentVerificationError && error.code === 'REFERENCE_MISMATCH',
  );

  assert.throws(
    () => { const p = new (require('../dist/modules/payments/payment-processing.service.js').PaymentProcessingService)({}, {}, {}, {}, {}).assertEvidence(payment, { outcome: 'SUCCEEDED', reference: 'internal-ref', amount: 75, currency: 'USD' }); },
    (error) => error instanceof PaymentVerificationError && error.code === 'AMOUNT_MISMATCH',
  );

  assert.throws(
    () => { const p = new (require('../dist/modules/payments/payment-processing.service.js').PaymentProcessingService)({}, {}, {}, {}, {}).assertEvidence(payment, { outcome: 'SUCCEEDED', reference: 'internal-ref', amount: 50, currency: 'EUR' }); },
    (error) => error instanceof PaymentVerificationError && error.code === 'CURRENCY_MISMATCH',
  );
});

test('Webhook event kind normalization', async () => {
  const { StripeAdapter } = require('../dist/modules/payments/gateways/stripe.adapter.js');
  const adapter = new StripeAdapter();

  const paymentEvent = adapter.parseWebhook(Buffer.from(JSON.stringify({
    id: 'evt_1',
    type: 'payment_intent.succeeded',
    data: { object: { id: 'pi_123', status: 'succeeded', amount: 5000, currency: 'usd' }},
  })));

  assert.equal(paymentEvent.kind, 'PAYMENT');
  assert.equal(paymentEvent.outcome, 'SUCCEEDED');
  assert.equal(paymentEvent.providerPaymentId, 'pi_123');
  assert.equal(paymentEvent.amount, 50);
  assert.equal(paymentEvent.currency, 'USD');
});

test('Payment processing basic setup', () => {
  // Just test that the service can be instantiated
  const { PaymentProcessingService } = require('../dist/modules/payments/payment-processing.service.js');
  const processing = new PaymentProcessingService({}, {}, {}, {}, {});
  assert.ok(processing);
});

test('Subscriptions service basic setup', () => {
  const { SubscriptionsService } = require('../dist/modules/billing/subscriptions.service.js');
  const subscriptions = new SubscriptionsService({}, {}, {}, {}, {});
  assert.ok(subscriptions);
});

console.log('All payment lifecycle tests completed');