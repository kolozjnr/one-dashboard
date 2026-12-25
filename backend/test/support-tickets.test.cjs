'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { SupportTicketStatus } = require('@prisma/client');
const { SupportService } = require('../dist/modules/support/support.service.js');

const actor = { userId: '33333333-3333-4333-8333-333333333333' };
const workspaceId = '22222222-2222-4222-8222-222222222222';
const ticketId = '11111111-1111-4111-8111-111111111111';
const createdAt = new Date('2026-01-01T10:00:00.000Z');
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from([0, 0, 0, 13])]);

function buildService(overrides = {}) {
  const calls = { emits: [], audits: [], updates: [], messages: [], attachments: [], tickets: [], created: [] };
  const prisma = {
    supportTicket: {
      findFirst: async () => null,
      findUnique: async () => null,
      findMany: async () => [],
      count: async () => 0,
      groupBy: async () => [],
      create: async (args) => { calls.created.push(args); return { id: ticketId, ...args.data }; },
      update: async (args) => { calls.updates.push(args); return {}; },
    },
    supportMessage: {
      create: async (args) => {
        calls.messages.push(args);
        return { id: 'message-1', body: args.data.body, createdAt };
      },
    },
    supportAttachment: {
      findFirst: async () => null,
      create: async (args) => {
        calls.attachments.push(args);
        const { id, fileName, contentType, size } = args.data;
        return { id: 'attachment-1', fileName, contentType, size, createdAt };
      },
    },
    supportMessageCount: {},
    auditLog: { create: async (args) => { calls.audits.push(args); return {}; } },
    adminMembership: { findUnique: async () => ({ userId: 'admin-1' }) },
  };
  Object.assign(prisma.supportTicket, overrides.supportTicket);
  Object.assign(prisma.supportMessage, overrides.supportMessage);
  Object.assign(prisma.supportAttachment, overrides.supportAttachment);
  prisma.$transaction = async (fn) => fn(prisma);

  const access = {
    requireWorkspacePermission: async () => ({}),
    requireAdminPermission: async () => ({}),
    ...overrides.access,
  };
  const audit = { record: async (entry) => { calls.audits.push(entry); } };
  const notifications = {
    emit: async (input) => { calls.emits.push(input); return { inApp: 0, emailsQueued: 0, skipped: 0 }; },
    ...overrides.notifications,
  };
  return { service: new SupportService(prisma, access, audit, notifications), calls };
}

function adminRow(overrides = {}) {
  return {
    id: ticketId,
    workspaceId,
    createdById: actor.userId,
    subject: 'Cannot export a report',
    status: SupportTicketStatus.OPEN,
    priority: 'NORMAL',
    category: 'technical',
    assignedAdminId: 'admin-1',
    createdAt,
    updatedAt: createdAt,
    closedAt: null,
    workspace: { name: 'Northstar Studio' },
    createdBy: { user: { email: 'owner@example.com', profile: { displayName: 'Ava Owner' } } },
    assignedAdmin: { id: 'admin-1', email: 'agent@metrispot.com', profile: null },
    messages: [{ id: 'm1', body: 'Export fails', isStaff: false, isInternal: false, createdAt, attachments: [] }],
    attachments: [],
    ...overrides,
  };
}

test('subscriber list is scoped to the acting member and the workspace', async () => {
  let where;
  const { service } = buildService({
    supportTicket: {
      findMany: async (args) => { where = args.where; return []; },
      count: async () => 0,
    },
  });
  await service.listSubscriber(actor, workspaceId, SupportTicketStatus.OPEN);
  assert.deepEqual(where, { workspaceId, createdById: actor.userId, status: SupportTicketStatus.OPEN });
});

test('subscriber detail never reads internal notes or note attachments', async () => {
  let args;
  const { service } = buildService({ supportTicket: { findFirst: async (value) => { args = value; return null; } } });
  await assert.rejects(() => service.getSubscriber(actor, workspaceId, ticketId), /Support ticket not found/);
  assert.deepEqual(args.where, { id: ticketId, workspaceId, createdById: actor.userId });
  assert.equal(args.include.messages.where.isInternal, false);
  assert.deepEqual(args.include.attachments.where, { messageId: null });
});

test('subscriber attachment download is scoped to their ticket and excludes internal notes', async () => {
  let args;
  const { service } = buildService({ supportAttachment: { findFirst: async (value) => { args = value; return null; } } });
  await assert.rejects(() => service.downloadSubscriber(actor, workspaceId, ticketId, 'attachment-1'), /Attachment not found/);
  assert.equal(args.where.ticket.createdById, actor.userId);
  assert.deepEqual(args.where.OR, [{ messageId: null }, { message: { isInternal: false } }]);
});

test('admin ticket detail returns the same flattened shape as the ticket list', async () => {
  const { service } = buildService({ supportTicket: { findUnique: async () => adminRow() } });
  const detail = await service.getAdmin(actor, ticketId);
  assert.equal(detail.workspaceName, 'Northstar Studio');
  assert.equal(detail.requesterName, 'Ava Owner');
  assert.equal(detail.requesterEmail, 'owner@example.com');
  assert.deepEqual(detail.assignedAdmin, { id: 'admin-1', name: 'agent@metrispot.com', email: 'agent@metrispot.com' });
  assert.equal(detail.workspace, undefined);
  assert.equal(detail.createdBy, undefined);
  assert.equal(detail.messages.length, 1);
  assert.equal(detail.messages[0].isInternal, false);
});

test('admin list applies status, priority and search filters and flattens rows', async () => {
  let args;
  const { service } = buildService({
    supportTicket: {
      findMany: async (value) => {
        args = value;
        return [adminRow({ _count: { messages: 3 } })];
      },
      count: async () => 1,
      groupBy: async () => [
        { status: SupportTicketStatus.OPEN, _count: { _all: 1 } },
        { status: SupportTicketStatus.CLOSED, _count: { _all: 4 } },
      ],
    },
  });
  const result = await service.listAdmin(actor, { page: 1, limit: 20, status: SupportTicketStatus.OPEN, priority: 'HIGH', q: 'billing' });
  assert.equal(args.where.status, SupportTicketStatus.OPEN);
  assert.equal(args.where.priority, 'HIGH');
  assert.equal(args.where.OR.length, 3);
  assert.equal(args.skip, 0);
  assert.equal(args.take, 20);
  assert.equal(result.items[0].workspaceName, 'Northstar Studio');
  assert.equal(result.items[0].requesterName, 'Ava Owner');
  assert.equal(result.items[0].messages, 3);
  assert.equal(result.items[0].workspace, undefined);
  assert.equal(result.counts.OPEN, 1);
  assert.equal(result.counts.CLOSED, 4);
  assert.equal(result.counts.IN_PROGRESS, 0);
});

test('subscribers cannot attach files to a closed ticket', async () => {
  const { service, calls } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.CLOSED }) } });
  await assert.rejects(
    () => service.attachSubscriber(actor, workspaceId, ticketId, { originalname: 'proof.png', mimetype: 'image/png', size: png.length, buffer: png }),
    /Reopen this ticket before adding attachments/,
  );
  assert.equal(calls.attachments.length, 0);
});

test('attachment uploads reject disallowed content types and spoofed signatures', async () => {
  const { service } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  await assert.rejects(
    () => service.attachSubscriber(actor, workspaceId, ticketId, { originalname: 'evil.html', mimetype: 'text/html', size: 12, buffer: Buffer.from('<script></script>') }),
    /Allowed attachments/,
  );
  await assert.rejects(
    () => service.attachSubscriber(actor, workspaceId, ticketId, { originalname: 'fake.png', mimetype: 'image/png', size: 9, buffer: Buffer.from('not a png') }),
    /Allowed attachments/,
  );
  await assert.rejects(
    () => service.attachSubscriber(actor, workspaceId, ticketId, { originalname: 'bin.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from([0x00, 0x01, 0x02]) }),
    /Allowed attachments/,
  );
});

test('attachment uploads reject files over the 10 MB limit before storing', async () => {
  const { service, calls } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  await assert.rejects(
    () => service.attachSubscriber(actor, workspaceId, ticketId, { originalname: 'big.pdf', mimetype: 'application/pdf', size: 10 * 1024 * 1024 + 1, buffer: Buffer.from('%PDF-') }),
    /10 MB or smaller/,
  );
  assert.equal(calls.attachments.length, 0);
});

test('valid attachments are stored with a sanitized name and a SHA-256 digest', async () => {
  const { service, calls } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  const stored = await service.attachSubscriber(actor, workspaceId, ticketId, { originalname: '..\\proof\u0000.png', mimetype: 'image/png', size: png.length, buffer: png });
  const data = calls.attachments[0].data;
  assert.equal(stored.fileName, '.._proof_.png');
  assert.equal(data.contentType, 'image/png');
  assert.equal(data.size, png.length);
  assert.equal(data.sha256, createHash('sha256').update(png).digest('hex'));
  assert.equal(data.uploadedById, actor.userId);
  assert.ok(data.data instanceof Uint8Array);
});

test('subscribers cannot reply to a closed ticket', async () => {
  const { service } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.CLOSED }) } });
  await assert.rejects(() => service.replySubscriber(actor, workspaceId, ticketId, 'Any update?'), /Reopen this ticket before replying/);
});

test('a customer reply moves a waiting or resolved ticket back to in progress', async () => {
  for (const status of [SupportTicketStatus.WAITING_ON_CUSTOMER, SupportTicketStatus.RESOLVED]) {
    const { service, calls } = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status }) } });
    await service.replySubscriber(actor, workspaceId, ticketId, '  Thanks, still broken  ');
    assert.equal(calls.messages[0].data.body, 'Thanks, still broken');
    assert.equal(calls.updates[0].data.status, SupportTicketStatus.IN_PROGRESS);
    assert.equal(calls.updates[0].data.closedAt, null);
  }
  const open = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  await open.service.replySubscriber(actor, workspaceId, ticketId, 'More detail');
  assert.equal(open.calls.updates[0].data.status, SupportTicketStatus.OPEN);
});

test('subscribers may reopen only resolved or closed tickets', async () => {
  const open = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  await assert.rejects(() => open.service.reopenSubscriber(actor, workspaceId, ticketId), /Only resolved or closed/);

  const closed = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.CLOSED }) } });
  await closed.service.reopenSubscriber(actor, workspaceId, ticketId);
  assert.equal(closed.calls.updates[0].data.status, SupportTicketStatus.OPEN);
  assert.equal(closed.calls.updates[0].data.closedAt, null);
});

test('creating a ticket stores the opening message in the actor workspace', async () => {
  const { service, calls } = buildService();
  const ticket = await service.create(actor, workspaceId, { subject: '  Billing question  ', category: 'Billing', body: '  Please explain my invoice  ' });
  assert.equal(ticket.id, ticketId);
  assert.equal(calls.created[0].data.subject, 'Billing question');
  assert.equal(calls.created[0].data.category, 'billing');
  assert.equal(calls.created[0].data.createdById, actor.userId);
  assert.equal(calls.messages[0].data.workspaceId, workspaceId);
  assert.equal(calls.messages[0].data.body, 'Please explain my invoice');
});

test('whitespace-only tickets and messages are rejected', async () => {
  const { service } = buildService();
  await assert.rejects(() => service.create(actor, workspaceId, { subject: '   ', category: 'general', body: 'Hello' }), /Subject and message are required/);
  await assert.rejects(() => service.create(actor, workspaceId, { subject: 'Subject', category: 'general', body: '   ' }), /Subject and message are required/);
  const subscriber = buildService({ supportTicket: { findFirst: async () => ({ id: ticketId, status: SupportTicketStatus.OPEN }) } });
  await assert.rejects(() => subscriber.service.replySubscriber(actor, workspaceId, ticketId, '   '), /Message cannot be empty/);
  const admin = buildService({ supportTicket: { findUnique: async () => adminRow() } });
  await assert.rejects(() => admin.service.replyAdmin(actor, ticketId, '   ', true), /Message cannot be empty/);
});

test('internal notes stay staff-only and never change status or notify the customer', async () => {
  const { service, calls } = buildService({ supportTicket: { findUnique: async () => ({ ...adminRow(), status: SupportTicketStatus.IN_PROGRESS }) } });
  await service.replyAdmin(actor, ticketId, '  Customer is on the Pro plan  ', true);
  assert.equal(calls.messages[0].data.isInternal, true);
  assert.equal(calls.messages[0].data.isStaff, true);
  assert.equal(calls.messages[0].data.senderId, null);
  assert.equal(calls.messages[0].data.body, 'Customer is on the Pro plan');
  assert.equal(calls.updates[0].data.status, undefined);
  assert.equal(calls.updates[0].data.closedAt, undefined);
  assert.equal(calls.emits.length, 0);
  assert.ok(calls.audits.some((entry) => entry.action === 'support.internal_note_added'));
});

test('a public staff reply hands the ticket back to the customer and reopens it', async () => {
  const { service, calls } = buildService({ supportTicket: { findUnique: async () => ({ ...adminRow(), status: SupportTicketStatus.CLOSED }) } });
  const reply = await service.replyAdmin(actor, ticketId, 'We fixed the exporter.', false);
  assert.equal(reply.status, SupportTicketStatus.WAITING_ON_CUSTOMER);
  assert.equal(calls.updates[0].data.status, SupportTicketStatus.WAITING_ON_CUSTOMER);
  assert.equal(calls.updates[0].data.closedAt, null);
  const events = calls.emits.map((entry) => entry.event);
  assert.deepEqual(events, ['support.reply', 'support.ticket_status_changed']);
  assert.equal(calls.emits[0].actionUrl, `/support?ticket=${ticketId}`);
  assert.equal(calls.emits[1].variables.ticket_status, 'Waiting on customer');
});

test('a public staff reply on an already-waiting ticket does not duplicate the status event', async () => {
  const { service, calls } = buildService({ supportTicket: { findUnique: async () => ({ ...adminRow(), status: SupportTicketStatus.WAITING_ON_CUSTOMER }) } });
  await service.replyAdmin(actor, ticketId, 'Any update?', false);
  assert.deepEqual(calls.emits.map((entry) => entry.event), ['support.reply']);
});

test('administrator status changes are humanized in the customer notification', async () => {
  const { service, calls } = buildService({ supportTicket: { findUnique: async () => adminRow() } });
  await service.updateAdmin(actor, ticketId, { status: SupportTicketStatus.CLOSED });
  assert.equal(calls.updates[0].data.status, SupportTicketStatus.CLOSED);
  assert.ok(calls.updates[0].data.closedAt instanceof Date);
  assert.equal(calls.emits[0].variables.ticket_status, 'Closed');
  assert.ok(calls.audits.some((entry) => entry.action === 'support.ticket_updated'));
});
