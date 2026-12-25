'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { renderVerificationEmailHtml } = require('../dist/modules/notifications/email/verification-email.template.js');

const actionUrl = 'https://app.metrispot.com/verify-email?token=abc123';

function sampleBody(name = 'Amara Okafor') {
  return [
    `Hi ${name},`,
    '',
    'Thanks for signing up for Metrispot! Please verify your email address to activate your account and enable sign in. This verification link expires in 24 hours and can only be used once.',
    '',
    `Verify your email: ${actionUrl}`,
    '',
    'If you did not create a Metrispot account, you can safely ignore this email or contact support@metrispot.com.',
  ].join('\n');
}

test('verification email renders brand button, name greeting and copyable fallback link', () => {
  const html = renderVerificationEmailHtml({
    subject: 'Verify your email address, Amara Okafor',
    body: sampleBody(),
    recipientEmail: 'amara@example.com',
    payload: {
      action_url: actionUrl,
      user_name: 'Amara Okafor',
      expiry_hours: 24,
      support_email: 'support@metrispot.com',
    },
  });

  assert.match(html, /Hi Amara Okafor,/);
  assert.match(html, /background-color:#ff5c39/);
  assert.match(html, /href="https:\/\/app\.metrispot\.com\/verify-email\?token=abc123"/);
  assert.match(html, /Button not working\?/);
  assert.match(html, /user-select:all/);
  assert.match(html, /expires in 24 hours/);
  assert.doesNotMatch(html, /Verify your email:/);
  assert.equal((html.match(/verify-email\?token=abc123/g) || []).length, 3);
});

test('verification email falls back to the URL in the body and escapes user-supplied names', () => {
  const html = renderVerificationEmailHtml({
    body: sampleBody('<script>alert(1)</script>'),
    payload: { user_name: '<script>alert(1)</script>' },
  });

  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /Hi &lt;script&gt;alert\(1\)&lt;\/script&gt;,/);
  assert.match(html, /href="https:\/\/app\.metrispot\.com\/verify-email\?token=abc123"/);
  assert.match(html, /support@metrispot\.com/);
});
