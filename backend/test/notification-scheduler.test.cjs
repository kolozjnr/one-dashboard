'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NotificationSchedulerService } = require('../dist/modules/notifications/notifications.scheduler.js');

test('notification schedule registration does not block API startup while Redis is unavailable', () => {
  let registrationStarted = false;
  const queue = {
    upsertJobScheduler: () => {
      registrationStarted = true;
      return new Promise(() => {});
    },
  };
  const delivery = {
    expireAuthLinks: async () => 0,
    relay: async () => ({ sent: 0, failed: 0, retried: 0 }),
  };
  const scheduler = new NotificationSchedulerService(queue, delivery);

  assert.equal(scheduler.onModuleInit(), undefined);
  assert.equal(registrationStarted, true);
  scheduler.onModuleDestroy();
});
