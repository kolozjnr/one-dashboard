'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { PaymentsService } = require('../dist/modules/payments/payments.service.js');
const { PaymentWebhooksService } = require('../dist/modules/payments/payment-webhooks.service.js');
const { PaymentProcessingService, PaymentVerificationError } = require('../dist/modules/payments/payment-processing.service.js');
const { SubscriptionsService } = require('../dist/modules/billing/subscriptions.service.js');
const { addInterval, serializeSubscription } = require('../dist/modules/billing/billing.util.js');
const { createPaymentOperationLogEntry } = require('../dist/modules/payments/payment-operations.logger.js');
const { gatewayError, gatewayFetch } = require('../dist/modules/payments/gateway.util.js');

const plan = {
  id: 'dbe08e7b-b640-4f36-96f3-76a42b4df7a1',
  key: 'pro',
  name: 'Professional',
  description: 'Professional plan',
  amount: 50,
  annualAmount: 500,
  currency: 'USD',
  interval: 'MONTHLY',
  trialDays: 0,
  seatLimit: 10,
  maxConnectedAccounts: 5,
  maxWebsites: 2,
  analyticsHistoryDays: 90,
  maxReportsPerMonth: 20,
  maxAiRequestsPerMonth: 100,
  displayOrder: 1,
  isActive: true,
  features: [{ key: 'exports', label: 'Exports', value: 'Included' }],
};

test('payment operational log records are structured and reject secret-shaped diagnostics', () => {
  const timestamp = new Date('2026-12-29T07:00:00.000Z');
  const entry = createPaymentOperationLogEntry('payment.verification_failed', {
    userId: 'user-1',
    workspaceId: 'workspace-1',
    paymentId: 'payment-1',
    subscriptionId: 'subscription-1',
    transactionReference: 'txn-reference',
    provider: 'stripe',
    processingResult: 'FAILED',
    diagnosticCode: 'sk_live_do_not_log',
    authorizationReference: 'must-not-be-recorded',
  }, timestamp);

  assert.deepEqual(entry, {
    userId: 'user-1',
    workspaceId: 'workspace-1',
    paymentId: 'payment-1',
    subscriptionId: 'subscription-1',
    transactionReference: 'txn-reference',
    provider: 'stripe',
    eventType: 'payment.verification_failed',
    timestamp: timestamp.toISOString(),
    processingResult: 'FAILED',
  });
});

test('gateway errors do not expose provider response text', () => {
  const error = gatewayError(502, { message: 'request rejected with sk_live_secret' }, 'Stripe could not verify the transaction');

  assert.equal(error.message, 'Stripe could not verify the transaction');
  assert.equal(error.code, 'UPSTREAM_ERROR');
  assert.equal(error.message.includes('sk_live_secret'), false);
});

test('gateway network errors do not expose raw fetch messages', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('request included sk_live_secret'); };
  try {
    await assert.rejects(
      () => gatewayFetch({ url: 'https://gateway.example.test' }),
      (error) => error.message === 'Payment gateway request failed',
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('invalid webhook signatures are rejected before the adapter parses the body', async () => {
  let parsed = false;
  const service = new PaymentWebhooksService(
    {
      paymentEvent: {
        findFirst: async () => null,
        create: async ({ data }) => ({ id: 'event-1', workspaceId: null, paymentId: null, ...data }),
      },
    },
    { record: async () => undefined },
    {
      resolveConfigured: async () => ({
        credentials: {},
        config: {},
        adapter: {
          verifyWebhookSignature: async () => false,
          parseWebhook: () => { parsed = true; throw new Error('untrusted body parsed'); },
        },
      }),
    },
    {},
  );

  await assert.rejects(
    () => service.handle('stripe', Buffer.from('untrusted'), {}),
    (error) => error.status === 401,
  );
  assert.equal(parsed, false);
});

function serviceFor({ coupon = null, currentSubscription = null } = {}) {
  const prisma = {
    subscriptionPlan: { findUnique: async () => plan },
    coupon: { findUnique: async () => coupon },
    couponRedemption: { findUnique: async () => null },
    subscription: { findFirst: async () => currentSubscription },
  };
  const access = { requireWorkspacePermission: async () => undefined };
  const gateways = {
    checkoutMethods: async () => [
      { provider: 'paystack', displayName: 'Paystack', available: true, reason: null },
      { provider: 'paypal', displayName: 'PayPal', available: false, reason: 'Currently unavailable' },
    ],
  };
  return new PaymentsService(prisma, {}, access, {}, gateways, {}, {}, {});
}

test('workspace payment details include the purchased plan and its subscription dates', async () => {
  const now = new Date();
  const payment = {
    id: 'payment-1',
    workspaceId: 'workspace-1',
    subscriptionId: 'subscription-1',
    reference: 'payment-reference',
    provider: 'stripe',
    providerReference: 'provider-reference',
    amount: 50,
    currency: 'USD',
    status: 'SUCCEEDED',
    channel: null,
    failureReason: null,
    verifiedAt: now,
    verificationSource: 'verify_endpoint',
    refundedAmount: 0,
    paidAt: now,
    refundedAt: null,
    createdAt: now,
  };
  const subscription = {
    id: payment.subscriptionId,
    workspaceId: payment.workspaceId,
    planId: plan.id,
    status: 'ACTIVE',
    interval: 'MONTHLY',
    autoRenew: false,
    paymentProvider: null,
    nextRenewalDate: null,
    renewalStatus: 'DISABLED',
    lastRenewalAttemptAt: null,
    lastRenewalStatus: null,
    currentPeriodStart: now,
    currentPeriodEnd: new Date(now.getTime() + 30 * 86_400_000),
    cancelAtPeriodEnd: false,
    canceledAt: null,
    createdAt: now,
    updatedAt: now,
    plan,
  };
  const service = new PaymentsService(
    {
      paymentEvent: { findMany: async () => [] },
      paymentRefund: { findMany: async () => [] },
      subscription: { findFirst: async () => subscription },
    },
    {},
    { requireWorkspacePermission: async () => undefined },
    {},
    {},
    { workspacePayment: async () => payment },
    {},
    {},
    {},
  );

  const result = await service.details({ userId: 'actor-1' }, payment.workspaceId, payment.id, {});

  assert.equal(result.payment.reference, payment.reference);
  assert.equal(result.plan.name, plan.name);
  assert.deepEqual(result.plan.features, plan.features);
  assert.equal(result.subscription.id, subscription.id);
  assert.equal(result.subscription.currentPeriodStart, now);
  assert.equal(result.subscription.status, 'ACTIVE');
});

test('checkout quote uses the database plan price and applies a rounded coupon discount', async () => {
  const service = serviceFor({
    coupon: {
      id: 'coupon-1',
      code: 'SAVE25',
      type: 'PERCENTAGE',
      percentOff: 25,
      amountOff: null,
      currency: null,
      maxRedemptions: null,
      redemptionCount: 0,
      startsAt: null,
      expiresAt: null,
      isActive: true,
    },
  });

  const quote = await service.checkoutPreview(
    { userId: 'actor-1' },
    'workspace-1',
    { planId: plan.id, interval: 'YEARLY', couponCode: ' save25 ' },
  );

  assert.equal(quote.baseAmount, 500);
  assert.equal(quote.discountAmount, 125);
  assert.equal(quote.totalAmount, 375);
  assert.equal(quote.plan.name, 'Professional');
  assert.deepEqual(quote.plan.features, [{ key: 'exports', label: 'Exports', value: 'Included' }]);
  assert.equal(quote.methods.length, 2);
  assert.equal(quote.eligible, true);
});

test('checkout quote rejects expired or exhausted coupons', async () => {
  const service = serviceFor({
    coupon: {
      id: 'coupon-1',
      code: 'SAVE25',
      type: 'PERCENTAGE',
      percentOff: 25,
      amountOff: null,
      currency: null,
      maxRedemptions: 2,
      redemptionCount: 2,
      startsAt: null,
      expiresAt: null,
      isActive: true,
    },
  });

  await assert.rejects(
    () => service.checkoutPreview({ userId: 'actor-1' }, 'workspace-1', { planId: plan.id, couponCode: 'SAVE25' }),
    (error) => error.status === 409 && error.response.message === 'This coupon is invalid or no longer available',
  );
});

test('checkout quote allows active subscribers to buy a package and preserve paid time', async () => {
  const service = serviceFor({
    currentSubscription: {
      status: 'ACTIVE',
      cancelAtPeriodEnd: false,
      currentPeriodEnd: new Date(Date.now() + 86_400_000),
      planId: 'another-plan',
      interval: 'MONTHLY',
    },
  });

  const quote = await service.checkoutPreview({ userId: 'actor-1' }, 'workspace-1', { planId: plan.id });
  assert.equal(quote.eligible, true);
  assert.equal(quote.eligibilityMessage, null);
});

test('successful provider evidence must include the internal payment reference', () => {
  const processing = new PaymentProcessingService({}, {}, {}, {}, {});
  const payment = { provider: 'stripe', reference: 'internal-ref', amount: 50, currency: 'USD' };
  assert.throws(
    () => processing.assertEvidence(payment, { outcome: 'SUCCEEDED', reference: null, amount: 50, currency: 'USD' }),
    (error) => error instanceof PaymentVerificationError && error.code === 'REFERENCE_MISSING',
  );
});

test('replaying a settled payment does not apply the subscription transition again', async () => {
  let subscriptionTransitions = 0;
  const payment = {
    id: 'payment-1',
    workspaceId: 'workspace-1',
    subscriptionId: 'subscription-1',
    provider: 'stripe',
    reference: 'internal-ref',
    providerReference: 'cs_123',
    providerPaymentId: 'pi_123',
    amount: 50,
    currency: 'USD',
    status: 'SUCCEEDED',
    metadata: { autoRenew: false },
  };
  const tx = {
    payment: {
      updateMany: async () => ({ count: 0 }),
      findUnique: async () => payment,
    },
  };
  const prisma = {
    payment: { findFirst: async () => null },
    $transaction: async (callback) => callback(tx),
  };
  const processing = new PaymentProcessingService(
    prisma,
    { record: async () => undefined },
    { renewFromPayment: async () => { subscriptionTransitions += 1; } },
    {},
    {},
  );

  const result = await processing.apply(payment, {
    source: 'verify_endpoint',
    outcome: 'SUCCEEDED',
    reference: 'internal-ref',
    amount: 50,
    currency: 'USD',
    providerPaymentId: 'pi_123',
  });

  assert.equal(result.changed, false);
  assert.equal(subscriptionTransitions, 0);
});

test('a provider transaction id already attached to another payment is rejected', async () => {
  const processing = new PaymentProcessingService(
    { payment: { findFirst: async () => ({ id: 'other-payment' }) } },
    {},
    {},
    {},
    {},
  );
  const payment = { id: 'payment-1', provider: 'stripe', reference: 'internal-ref', amount: 50, currency: 'USD' };

  await assert.rejects(
    () => processing.apply(payment, {
      source: 'verify_endpoint',
      outcome: 'SUCCEEDED',
      reference: 'internal-ref',
      amount: 50,
      currency: 'USD',
      providerPaymentId: 'pi_already_used',
    }),
    (error) => error instanceof PaymentVerificationError && error.code === 'PROVIDER_TRANSACTION_ALREADY_PROCESSED',
  );
});

test('billing intervals handle month ends and leap days in UTC', () => {
  assert.equal(
    addInterval(new Date('2024-01-31T10:15:00.000Z'), 'MONTHLY').toISOString(),
    '2024-02-29T10:15:00.000Z',
  );
  assert.equal(
    addInterval(new Date('2024-02-29T10:15:00.000Z'), 'YEARLY').toISOString(),
    '2025-02-28T10:15:00.000Z',
  );
});

test('a paid plan purchase extends from the later of now or the existing expiry', async () => {
  const now = new Date();
  const existingExpiry = new Date(now.getTime() + 12 * 86_400_000);
  const plan = { id: 'plan-1', key: 'pro', amount: 50, name: 'Pro', features: [] };
  const subscription = {
    id: 'subscription-1',
    status: 'ACTIVE',
    planId: plan.id,
    interval: 'MONTHLY',
    currentPeriodEnd: existingExpiry,
    plan,
  };
  const tx = {
    subscription: { findUnique: async () => subscription },
    subscriptionPlan: { findUnique: async () => ({ id: plan.id, key: plan.key, amount: plan.amount }) },
  };
  const service = new SubscriptionsService({}, {}, {}, {}, {});
  service.applyTransition = async (_tx, _current, changes) => ({ ...subscription, ...changes, plan });

  const result = await service.renewFromPayment(tx, subscription.id, {
    source: 'verify_endpoint',
    actorId: null,
    paymentId: 'payment-1',
    metadata: { checkoutPurchase: true, planId: plan.id, interval: 'MONTHLY', autoRenew: false },
  });

  assert.equal(result.subscription.currentPeriodStart.getTime(), existingExpiry.getTime());
  assert.equal(result.subscription.currentPeriodEnd.toISOString(), addInterval(existingExpiry, 'MONTHLY').toISOString());

  const expired = { ...subscription, currentPeriodEnd: new Date(now.getTime() - 3 * 86_400_000) };
  tx.subscription.findUnique = async () => expired;
  const renewalTime = new Date();
  const expiredResult = await service.renewFromPayment(tx, expired.id, {
    source: 'verify_endpoint',
    actorId: null,
    paymentId: 'payment-2',
    metadata: { checkoutPurchase: true, planId: plan.id, interval: 'MONTHLY', autoRenew: false },
  });
  assert.ok(expiredResult.subscription.currentPeriodStart.getTime() >= renewalTime.getTime());
  assert.equal(
    expiredResult.subscription.currentPeriodEnd.toISOString(),
    addInterval(expiredResult.subscription.currentPeriodStart, 'MONTHLY').toISOString(),
  );
});

test('disabling renewal preserves the already-paid subscription period', async () => {
  const expiry = new Date(Date.now() + 20 * 86_400_000);
  const subscription = {
    id: 'subscription-1',
    workspaceId: 'workspace-1',
    status: 'ACTIVE',
    autoRenew: true,
    renewalStatus: 'ACTIVE',
    nextRenewalDate: expiry,
    currentPeriodEnd: expiry,
    paymentProvider: 'stripe',
    plan: { key: 'pro', name: 'Pro' },
  };
  let updateData;
  const service = new SubscriptionsService(
    { subscription: { update: async ({ data }) => { updateData = data; return { ...subscription, ...data }; } } },
    {},
    { record: async () => undefined },
    {},
    {},
  );
  service.memberSubscription = async () => subscription;

  const result = await service.setAutoRenewal({ userId: 'actor-1' }, 'workspace-1', { autoRenew: false });

  assert.equal(result.subscription.status, 'ACTIVE');
  assert.equal(result.subscription.currentPeriodEnd.getTime(), expiry.getTime());
  assert.equal(updateData.status, undefined);
  assert.equal(updateData.currentPeriodEnd, undefined);
  assert.equal(updateData.autoRenew, false);
});

test('billing subscription serialization omits reusable provider references', () => {
  const serialized = serializeSubscription({
    id: 'subscription-1',
    workspaceId: 'workspace-1',
    planId: 'plan-1',
    autoRenew: true,
    paymentProvider: 'stripe',
    providerCustomerReference: 'encrypted-customer-ref',
    providerAuthorizationReference: 'encrypted-method-ref',
    providerSubscriptionId: 'provider-subscription-ref',
    plan: { id: 'plan-1', key: 'pro', name: 'Pro', features: [] },
  });

  const response = JSON.stringify(serialized);
  assert.doesNotMatch(response, /encrypted-customer-ref|encrypted-method-ref|provider-subscription-ref/);
  assert.match(response, /"paymentProvider":"stripe"/);
});

test('a completed provider refund delivery cannot increment refunded totals twice', async () => {
  let refundTotalWrites = 0;
  const payment = { id: 'payment-1', workspaceId: 'workspace-1', subscriptionId: 'subscription-1', amount: 50, refundedAmount: 20, currency: 'USD' };
  const tx = {
    paymentRefund: {
      findUnique: async () => ({ id: 'refund-1', paymentId: payment.id, status: 'SUCCEEDED' }),
    },
    payment: {
      findUnique: async () => payment,
      update: async () => { refundTotalWrites += 1; return payment; },
    },
  };
  const processing = new PaymentProcessingService({ $transaction: async (callback) => callback(tx) }, {}, {}, {}, {});

  const result = await processing.recordRefund(payment, {
    provider: 'stripe',
    providerReference: 're_123',
    amount: 20,
    status: 'SUCCEEDED',
    source: 'webhook',
  });

  assert.equal(result.refundId, 'refund-1');
  assert.equal(result.payment.refundedAmount, 20);
  assert.equal(refundTotalWrites, 0);
});
