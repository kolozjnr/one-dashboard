'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('minimal test', () => {
  assert.ok(true);
});

test('assert equality', () => {
  assert.equal(1 + 1, 2);
});