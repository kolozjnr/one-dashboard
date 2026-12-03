'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { HttpException } = require('@nestjs/common');
const {
  IntegrationError,
} = require('../dist/modules/integrations/integrations.types.js');
const {
  ApiExceptionFilter,
} = require('../dist/common/filters/api-exception.filter.js');

test('IntegrationError preserves its HTTP status and code', () => {
  const error = new IntegrationError(
    'NOT_CONFIGURED',
    'X login is not configured on this server.',
    503,
  );

  assert.ok(error instanceof HttpException);
  assert.equal(error.getStatus(), 503);
  assert.deepEqual(error.getResponse(), {
    code: 'NOT_CONFIGURED',
    message: 'X login is not configured on this server.',
  });
});

test('global filter answers NOT_CONFIGURED with 503 instead of 500', () => {
  const filter = new ApiExceptionFilter({ get: () => 'development' });
  let statusCode = 0;
  let body;

  const response = {
    status(code) {
      statusCode = code;
      return this;
    },
    json(payload) {
      body = payload;
      return this;
    },
  };
  const request = { method: 'POST', path: '/api/v1/workspaces/w/integrations/authorize', requestId: 'request-1' };
  const host = {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  };

  filter.catch(
    new IntegrationError('NOT_CONFIGURED', 'X login is not configured on this server.', 503),
    host,
  );

  assert.equal(statusCode, 503);
  assert.equal(body.success, false);
  assert.equal(body.error.code, 'NOT_CONFIGURED');
  assert.equal(body.error.message, 'X login is not configured on this server.');
  assert.equal(body.meta.requestId, 'request-1');
});
