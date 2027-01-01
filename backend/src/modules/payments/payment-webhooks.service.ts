import { BadRequestException, Injectable, PayloadTooLargeException, UnauthorizedException } from '@nestjs/common';
import type { Payment, PaymentEvent, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import type { GatewayTransaction, GatewayWebhookEvent } from './gateway.types';
import { bodyDigest, normalizeCurrency } from './gateway.util';
import { PaymentGatewaysService } from './payment-gateways.service';
import { PaymentProcessingService, PaymentVerificationError, type ProviderEvidence } from './payment-processing.service';
import { isUniqueViolation } from './prisma-errors';
import { sanitizeProviderPayload } from '../analytics/provider-response-capture';
import { logPaymentOperation } from './payment-operations.logger';

const MAX_WEBHOOK_BYTES = 1_000_000;

export interface WebhookOutcome {
  status: PaymentEvent['status'];
  message: string;
}

/**
 * Inbound webhook ingestion. The rules, in order:
 *
 *  1. A delivery is only acted on after its signature verifies against the exact raw
 *     bytes (constant-time compare, provider-specific scheme).
 *  2. Every delivery — valid or not — is logged as a `PaymentEvent` before anything
 *     else, keyed by `provider:eventId` so redeliveries are database-level no-ops.
 *  3. The payment is located by reference, provider reference, or the provider
 *     transaction id we stored at verification time; unmatched events are IGNORED.
 *  4. Amount, currency and association comparisons run before any money state moves;
 *     mismatches are REJECTED (never retried), unexpected errors are FAILED (the
 *     provider may retry those).
 *  5. Success/failure application and the subscription transition happen inside one
 *     database transaction via PaymentProcessingService.
 */
@Injectable()
export class PaymentWebhooksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly gateways: PaymentGatewaysService,
    private readonly processing: PaymentProcessingService,
  ) {}

  async handle(provider: string, rawBody: Buffer, headers: Record<string, string | string[] | undefined>): Promise<WebhookOutcome> {
    logPaymentOperation('payment.webhook_received', { provider, processingResult: 'RECEIVED' });
    if (rawBody.length > MAX_WEBHOOK_BYTES) {
      throw new PayloadTooLargeException({ code: 'WEBHOOK_TOO_LARGE', message: 'Webhook payload exceeds 1MB', details: [] });
    }
    // Unknown provider → 404, provider without stored credentials → 409.
    const gateway = await this.gateways.resolveConfigured(provider);
    const signatureValid = await gateway.adapter.verifyWebhookSignature(rawBody, headers, gateway.credentials, gateway.config);

    if (!signatureValid) {
      // Keep only a digest for untrusted deliveries; never persist their body.
      const { row } = await this.recordEvent({
        provider,
        event: null,
        rawBody,
        signatureValid: false,
        status: 'REJECTED',
        summary: 'Invalid webhook signature',
      });
      await this.audit.record({
        actorId: null,
        action: 'payment.webhook_rejected',
        targetType: 'payment_event',
        targetId: row.id,
        metadata: { provider, type: 'unknown', reason: 'signature' },
      });
      logPaymentOperation('payment.webhook_signature_rejected', {
        workspaceId: row.workspaceId,
        paymentId: row.paymentId,
        provider,
        processingResult: 'REJECTED',
        diagnosticCode: 'INVALID_SIGNATURE',
      });
      throw new UnauthorizedException({ code: 'WEBHOOK_SIGNATURE_INVALID', message: 'Webhook signature verification failed', details: [] });
    }

    let event: GatewayWebhookEvent | null = null;
    let parseError: string | null = null;
    try {
      event = gateway.adapter.parseWebhook(rawBody, headers);
    } catch {
      parseError = 'Webhook body could not be parsed';
    }

    if (!event || parseError) {
      const { row } = await this.recordEvent({
        provider,
        event: null,
        rawBody,
        signatureValid: true,
        status: 'REJECTED',
        summary: parseError ?? 'Webhook body could not be parsed',
      });
      logPaymentOperation('payment.webhook_rejected', {
        workspaceId: row.workspaceId,
        paymentId: row.paymentId,
        provider,
        processingResult: 'REJECTED',
        diagnosticCode: 'WEBHOOK_UNPARSEABLE',
      });
      throw new BadRequestException({ code: 'WEBHOOK_UNPARSEABLE', message: parseError ?? 'Webhook body could not be parsed', details: [], eventId: row.id });
    }

    const { row, created } = await this.recordEvent({
      provider,
      event,
      rawBody,
      signatureValid: true,
      status: 'RECEIVED',
      summary: 'Signature verified',
      payload: {
        type: event.type,
        kind: event.kind,
        outcome: event.outcome,
        amount: event.amount,
        currency: event.currency,
      },
      replayFailed: true,
    });
    if (!created) {
      // Duplicate delivery: the first attempt owns the outcome (PROCESSED, IGNORED,
      // REJECTED, ...). FAILED rows may be replayed so a crashed run can be retried.
      logPaymentOperation('payment.webhook_duplicate_ignored', {
        workspaceId: row.workspaceId,
        paymentId: row.paymentId,
        provider,
        processingResult: row.status,
        diagnosticCode: 'DUPLICATE_DELIVERY',
      });
      return { status: row.status, message: `Duplicate delivery; event already ${row.status}` };
    }

    const payment = await this.findPayment(provider, event);
    if (!payment) {
      await this.finalize(row.id, 'IGNORED', 'No payment matches this event');
      logPaymentOperation('payment.webhook_ignored', {
        provider,
        processingResult: 'IGNORED',
        diagnosticCode: 'PAYMENT_NOT_FOUND',
      });
      return { status: 'IGNORED', message: 'No payment matches this event' };
    }
    await this.prisma.paymentEvent.update({ where: { id: row.id }, data: { paymentId: payment.id, workspaceId: payment.workspaceId } });
    logPaymentOperation('payment.webhook_verified', {
      workspaceId: payment.workspaceId,
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      transactionReference: payment.reference,
      provider,
      processingResult: 'SIGNATURE_VALID',
    });

    if (event.kind === 'PAYMENT') return this.applyPaymentEvent(row, payment, event);
    if (event.kind === 'REFUND') return this.applyRefundEvent(row, payment, event);
    await this.finalize(row.id, 'IGNORED', `Unhandled event type ${event.type}`);
    logPaymentOperation('payment.webhook_ignored', {
      workspaceId: payment.workspaceId,
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      transactionReference: payment.reference,
      provider,
      processingResult: 'IGNORED',
      diagnosticCode: 'UNHANDLED_WEBHOOK_EVENT',
    });
    return { status: 'IGNORED', message: `Unhandled event type ${event.type}` };
  }

  // ---- Payment events -------------------------------------------------------------

  private async applyPaymentEvent(event: PaymentEvent, payment: Payment, delivery: GatewayWebhookEvent): Promise<WebhookOutcome> {
    if (!delivery.outcome || delivery.outcome === 'PENDING') {
      await this.finalize(event.id, 'IGNORED', `Provider reported a non-terminal state (${delivery.type})`);
      logPaymentOperation('payment.webhook_ignored', {
        workspaceId: payment.workspaceId,
        paymentId: payment.id,
        subscriptionId: payment.subscriptionId,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: 'IGNORED',
        diagnosticCode: 'NON_TERMINAL_PROVIDER_STATE',
      });
      return { status: 'IGNORED', message: 'Provider reported a non-terminal state' };
    }

    let evidence: ProviderEvidence = {
      source: 'webhook',
      outcome: delivery.outcome,
      reference: delivery.reference,
      amount: delivery.amount,
      currency: delivery.currency,
      providerReference: delivery.providerReference,
      providerPaymentId: delivery.providerPaymentId,
      customerEmail: delivery.customerEmail,
      providerCustomerReference: delivery.providerCustomerReference,
      providerAuthorizationReference: delivery.providerAuthorizationReference,
      authorizationReusable: delivery.authorizationReusable,
      association: {
        workspaceId: typeof delivery.metadata.workspaceId === 'string' ? delivery.metadata.workspaceId : null,
        subscriptionId: typeof delivery.metadata.subscriptionId === 'string' ? delivery.metadata.subscriptionId : null,
      },
    };

    try {
      const paymentMetadata = (payment.metadata ?? {}) as Prisma.JsonObject;
      const renewalAuthorizationMissing = paymentMetadata.autoRenew === true && evidence.authorizationReusable !== true;
      if (
        delivery.outcome === 'SUCCEEDED'
        && (!evidence.reference || evidence.amount === null || !evidence.currency || renewalAuthorizationMissing)
      ) {
        const gateway = await this.gateways.resolveConfigured(payment.provider);
        const verified = await gateway.adapter.retrieve(
          delivery.providerReference ?? payment.providerReference ?? payment.reference,
          gateway.credentials,
          gateway.config,
          { providerPaymentId: delivery.providerPaymentId ?? payment.providerPaymentId },
        );
        if (verified.outcome !== 'SUCCEEDED') {
          throw new Error(`Provider verification did not confirm webhook success (reported ${verified.outcome})`);
        }
        evidence = evidenceFromTransaction(verified);
      }
      const result = await this.processing.apply(payment, evidence, {
        eventId: event.id,
        metadata: { gatewayEvent: delivery.type },
      });
      const status = result.changed ? 'PROCESSED' : 'DUPLICATE';
      const summary = result.changed
        ? `Applied ${delivery.outcome} (${result.transition})`
        : `Already settled as ${result.payment.status}; delivery not reapplied`;
      await this.finalize(event.id, status, summary);
      logPaymentOperation('payment.webhook_processed', {
        workspaceId: payment.workspaceId,
        paymentId: payment.id,
        subscriptionId: payment.subscriptionId,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: status,
      });
      return { status, message: summary };
    } catch (error) {
      if (error instanceof PaymentVerificationError) {
        // Mismatched reference/amount/currency/association: log and never retry.
        await this.finalize(event.id, 'REJECTED', `${error.code}: ${error.message}`);
        await this.audit.record({
          workspaceId: payment.workspaceId,
          actorId: null,
          action: 'payment.verification_rejected',
          targetType: 'payment',
          targetId: payment.id,
          metadata: { code: error.code, message: error.message, source: 'webhook', eventId: event.id, gatewayEvent: delivery.type },
        });
        logPaymentOperation('payment.webhook_rejected', {
          workspaceId: payment.workspaceId,
          paymentId: payment.id,
          subscriptionId: payment.subscriptionId,
          transactionReference: payment.reference,
          provider: payment.provider,
          processingResult: 'REJECTED',
          diagnosticCode: error.code,
        });
        return { status: 'REJECTED', message: error.message };
      }
      // Unexpected failure (database, ...): mark FAILED so the provider's retry is allowed.
      await this.finalize(event.id, 'FAILED', `Processing error: ${this.message(error)}`);
      logPaymentOperation('payment.webhook_processing_failed', {
        workspaceId: payment.workspaceId,
        paymentId: payment.id,
        subscriptionId: payment.subscriptionId,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: 'FAILED',
        diagnosticCode: 'WEBHOOK_PROCESSING_ERROR',
      });
      throw error;
    }
  }

  // ---- Refund events --------------------------------------------------------------

  private async applyRefundEvent(event: PaymentEvent, payment: Payment, delivery: GatewayWebhookEvent): Promise<WebhookOutcome> {
    if (payment.status !== 'SUCCEEDED' && payment.status !== 'PARTIALLY_REFUNDED') {
      await this.finalize(event.id, 'IGNORED', `Payment is ${payment.status}; nothing to refund`);
      logPaymentOperation('payment.webhook_ignored', {
        workspaceId: payment.workspaceId,
        paymentId: payment.id,
        subscriptionId: payment.subscriptionId,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: 'IGNORED',
        diagnosticCode: 'PAYMENT_NOT_REFUNDABLE',
      });
      return { status: 'IGNORED', message: `Payment is ${payment.status}; nothing to refund` };
    }
    if (
      delivery.amount === null
      || delivery.amount <= 0
      || !delivery.currency
      || normalizeCurrency(delivery.currency) !== normalizeCurrency(payment.currency)
      || delivery.amount > Number(payment.amount)
    ) {
      await this.finalize(event.id, 'REJECTED', 'Refund event reported an invalid amount or currency');
      logPaymentOperation('payment.webhook_rejected', {
        workspaceId: payment.workspaceId,
        paymentId: payment.id,
        subscriptionId: payment.subscriptionId,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: 'REJECTED',
        diagnosticCode: 'REFUND_AMOUNT_OR_CURRENCY_INVALID',
      });
      return { status: 'REJECTED', message: 'Refund event reported an invalid amount or currency' };
    }
    let result: Awaited<ReturnType<PaymentProcessingService['recordRefund']>>;
    try {
      result = await this.processing.recordRefund(payment, {
        provider: payment.provider,
        providerReference: payment.provider === 'paypal'
          ? `webhook:${event.providerEventId}`
          : delivery.providerPaymentId ?? delivery.providerReference ?? delivery.reference ?? `webhook:${event.providerEventId}`,
        amount: delivery.amount,
        status: refundOutcomeFromType(delivery.type),
        reason: delivery.type,
        source: 'webhook',
        actorId: null,
      });
    } catch (error) {
      if (!(error instanceof PaymentVerificationError)) throw error;
      await this.finalize(event.id, 'REJECTED', `${error.code}: ${error.message}`);
      return { status: 'REJECTED', message: error.message };
    }
    const summary = `Refund ${result.refundId} recorded from ${delivery.type}`;
    await this.finalize(event.id, 'PROCESSED', summary);
    logPaymentOperation('payment.webhook_processed', {
      workspaceId: payment.workspaceId,
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      transactionReference: payment.reference,
      provider: payment.provider,
      processingResult: 'PROCESSED',
    });
    return { status: 'PROCESSED', message: summary };
  }

  // ---- Internals -----------------------------------------------------------------

  /** Locates the payment this delivery belongs to, across all three provider keys. */
  private async findPayment(provider: string, event: GatewayWebhookEvent): Promise<Payment | null> {
    const clauses: Prisma.PaymentWhereInput[] = [];
    if (event.reference) clauses.push({ reference: event.reference });
    if (event.providerReference) clauses.push({ provider, providerReference: event.providerReference });
    if (event.providerPaymentId) clauses.push({ provider, metadata: { path: ['providerTransactionId'], equals: event.providerPaymentId } });
    if (event.metadata.paymentIntentId) clauses.push({ provider, providerPaymentId: event.metadata.paymentIntentId });
    if (clauses.length === 0) return null;
    return this.prisma.payment.findFirst({ where: { provider, OR: clauses } });
  }

  private async recordEvent(input: {
    provider: string;
    event: GatewayWebhookEvent | null;
    rawBody: Buffer;
    signatureValid: boolean;
    status: PaymentEvent['status'];
    summary: string;
    payload?: unknown;
    replayFailed?: boolean;
  }): Promise<{ row: PaymentEvent; created: boolean }> {
    const providerEventId = (input.event?.eventId ?? bodyDigest(input.rawBody)).slice(0, 200);
    const idempotencyKey = `${input.provider}:${providerEventId}`.slice(0, 260);
    const existing = await this.prisma.paymentEvent.findFirst({
      where: { OR: [{ idempotencyKey }, { provider: input.provider, providerEventId }] },
    });
    if (existing) {
      if (input.replayFailed && existing.status === 'FAILED') {
        const row = await this.prisma.paymentEvent.update({
          where: { id: existing.id },
          data: {
            status: 'RECEIVED',
            signatureValid: input.signatureValid,
            receivedAt: new Date(),
            summary: 'Replayed after a failed processing attempt',
            ...(input.payload !== undefined
              ? { payload: sanitizeProviderPayload(input.payload, { maxBytes: 64_000 }).payload as Prisma.InputJsonValue }
              : {}),
          },
        });
        return { row, created: true };
      }
      return { row: existing, created: false };
    }

    try {
      const row = await this.prisma.paymentEvent.create({
        data: {
          provider: input.provider,
          providerEventId,
          idempotencyKey,
          type: input.event?.type ?? 'unknown',
          status: input.status,
          signatureValid: input.signatureValid,
          outcome: input.event?.outcome ?? null,
          summary: input.summary.slice(0, 500),
          ...(input.payload !== undefined
            ? { payload: sanitizeProviderPayload(input.payload, { maxBytes: 64_000 }).payload as Prisma.InputJsonValue }
            : {}),
        },
      });
      return { row, created: true };
    } catch (error) {
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.paymentEvent.findFirst({ where: { OR: [{ idempotencyKey }, { provider: input.provider, providerEventId }] } });
        if (raced) return { row: raced, created: false };
      }
      throw error;
    }
  }

  private async finalize(eventId: string, status: PaymentEvent['status'], summary: string): Promise<void> {
    await this.prisma.paymentEvent.update({
      where: { id: eventId },
      data: { status, summary: summary.slice(0, 500), processedAt: new Date() },
    });
  }

  private message(_error: unknown): string {
    return 'Webhook processing failed';
  }
}

function evidenceFromTransaction(transaction: GatewayTransaction): ProviderEvidence {
  return {
    source: 'verify_endpoint',
    outcome: transaction.outcome === 'SUCCEEDED' ? 'SUCCEEDED' : transaction.outcome === 'CANCELED' ? 'CANCELED' : 'FAILED',
    reference: transaction.reference,
    amount: transaction.amount,
    currency: transaction.currency,
    providerReference: transaction.providerReference,
    providerPaymentId: transaction.providerPaymentId,
    paidAt: transaction.paidAt,
    channel: transaction.channel,
    customerEmail: transaction.customerEmail,
    providerCustomerReference: transaction.providerCustomerReference,
    providerAuthorizationReference: transaction.providerAuthorizationReference,
    authorizationReusable: transaction.authorizationReusable,
    requiresCustomerAction: transaction.requiresCustomerAction,
    failureReason: transaction.failureReason,
  };
}

/** Conservative refund interpretation of a provider event type string. */
function refundOutcomeFromType(type: string): 'SUCCEEDED' | 'PENDING' | 'FAILED' {
  const normalized = type.toLowerCase();
  if (normalized.includes('fail') || normalized.includes('reject')) return 'FAILED';
  if (normalized.includes('pending') || normalized.includes('created') || normalized.includes('requested') || normalized.includes('processing')) return 'PENDING';
  return 'SUCCEEDED';
}
