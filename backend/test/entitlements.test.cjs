'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EntitlementsService } = require('../dist/modules/billing/entitlements.service.js');

function planWithLimit(maxConnectedAccounts) {
  return {
    id: 'plan-1',
    key: 'pro',
    name: 'Pro',
    currency: 'USD',
    amount: 29,
    annualAmount: null,
    trialDays: 14,
    seatLimit: 5,
    maxConnectedAccounts,
    maxWebsites: 5,
    analyticsHistoryDays: 90,
    maxReportsPerMonth: 10,
    maxAiRequestsPerMonth: 100,
    features: [],
  };
}

// Minimal Prisma stand-in: the entitlement oracle only reads the subscription,
// its plan and the live connected-account count for this check.
function serviceFor({ maxConnectedAccounts, used }) {
  const plan = planWithLimit(maxConnectedAccounts);
  const prisma = {
    subscription: {
      findFirst: async () => ({ plan, status: 'ACTIVE' }),
    },
    subscriptionPlan: {
      findUnique: async () => plan,
    },
    connectedAccount: {
      count: async () => used,
    },
  };
  return new EntitlementsService(prisma);
}

test('allows a batch that fits exactly within the account limit', async () => {
  const service = serviceFor({ maxConnectedAccounts: 3, used: 1 });
  assert.equal(await service.canConnectAccounts('workspace-1', 2), true);
});

test('rejects a batch that would exceed the account limit', async () => {
  const service = serviceFor({ maxConnectedAccounts: 3, used: 2 });
  assert.equal(await service.canConnectAccounts('workspace-1', 2), false);
});

test('reconnecting an existing account consumes no seat at the limit', async () => {
  const service = serviceFor({ maxConnectedAccounts: 2, used: 2 });
  assert.equal(await service.canConnectAccounts('workspace-1', 0), true);
});

test('single account connect respects the same limit as the batch check', async () => {
  const full = serviceFor({ maxConnectedAccounts: 2, used: 2 });
  assert.equal(await full.canConnectAccount('workspace-1'), false);

  const roomy = serviceFor({ maxConnectedAccounts: 2, used: 1 });
  assert.equal(await roomy.canConnectAccount('workspace-1'), true);
});

test('zero or negative account limits mean unlimited', async () => {
  const service = serviceFor({ maxConnectedAccounts: 0, used: 500 });
  assert.equal(await service.canConnectAccounts('workspace-1', 100), true);
});

test('assertCanConnectAccounts throws a conflict when the limit is reached', async () => {
  const service = serviceFor({ maxConnectedAccounts: 1, used: 1 });
  await assert.rejects(
    () => service.assertCanConnectAccounts('workspace-1', 1),
    /connected account limit/i,
  );
});
