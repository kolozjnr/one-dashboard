import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Payment, Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { SubscriptionsService, type SubscriptionWithPlan } from '../billing/subscriptions.service';
import { NotificationsService } from '../notifications/notifications.service';
import { formatDate, formatMoney } from '../notifications/notification.utils';
import { sameMoney, normalizeCurrency } from './gateway.util';
import type { GatewayOutcome } from './gateway.types';
import { SecretVaultService } from './secret-vault.service';
import { isUniqueViolation } from './prisma-errors';
import { logPaymentOperation } from './payment-operations.logger';

export type EvidenceOutcome = Extract<GatewayOutcome, 'SUCCEEDED' | 'FAILED' | 'CANCELED'>;
export type VerificationRejectionCode = 'REFERENCE_MISSING' | 'REFERENCE_MISMATCH' | 'AMOUNT_MISMATCH' | 'AMOUNT_UNREPORTED' | 'CURRENCY_MISMATCH' | 'ASSOCIATION_MISMATCH' | 'PROVIDER_TRANSACTION_ALREADY_PROCESSED';

/**
 * Thrown when what the provider reports does not line up with what we recorded when
 * the checkout was created. Rejections are logged against the payment/event and are
 * never allowed to move money state.
 */
export class PaymentVerificationError extends Error {
  constructor(
    readonly code: VerificationRejectionCode,
    message: string,
  ) {
    super(message);
    this.name = 'PaymentVerificationError';
  }
}

/** Normalized, provider-reported facts about one transaction, already fetched from a trusted endpoint. */
export interface ProviderEvidence {
  /** Where the outcome was established, including a server-validated zero-balance coupon redemption. */
  source: 'verify_endpoint' | 'webhook' | 'admin_verification' | 'workspace' | 'manual_evidence' | 'coupon_redemption';
  outcome: EvidenceOutcome;
  /** Reference echoed back by the provider (null when the provider does not echo one). */
  reference: string | null;
  amount: number | null;
  currency: string | null;
  providerReference?: string | null;
  providerPaymentId?: string | null;
  paidAt?: Date | null;
  channel?: string | null;
  customerEmail?: string | null;
  providerCustomerReference?: string | null;
  providerAuthorizationReference?: string | null;
  authorizationReusable?: boolean;
  requiresCustomerAction?: boolean;
  failureReason?: string | null;
  /** Workspace/subscription ids the provider echoed; checked when present. */
  association?: { workspaceId?: string | null; subscriptionId?: string | null };
}

export interface ApplyOptions {
  actorId?: string | null;
  /** Provider event id, for correlation in audit/subscription metadata. */
  eventId?: string | null;
  /** Extra metadata merged into the audit entry. */
  metadata?: Prisma.InputJsonValue;
}

export interface ApplyResult {
  payment: Payment;
  subscription: SubscriptionWithPlan | null;
  transition: 'ACTIVATED' | 'RENEWED' | 'PLAN_CHANGED' | 'CYCLE_CHANGED' | 'PAYMENT_FAILED' | 'RECORDED' | 'SKIPPED';
  /** False when an earlier delivery already settled this payment (idempotent replay). */
  changed: boolean;
}

const SUCCESS_CLAIMABLE: Payment['status'][] = ['PENDING', 'FAILED', 'CANCELED'];
const FAILURE_CLAIMABLE: Payment['status'][] = ['PENDING'];

/**
 * Transactional core of the payment lifecycle. It is the only place that writes
 * payment, refund, subscription and subscription-event rows together, always inside
 * one database transaction, so a payment can never be "successful" while its
 * subscription stayed pending (or the other way around).
 *
 * Nothing in here talks to a gateway: callers must have already fetched evidence
 * from a trusted provider endpoint, verified a webhook, or validated a zero-balance coupon.
 */
@Injectable()
export class PaymentProcessingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly vault: SecretVaultService,
  ) {}

  /**
   * Reference, amount, currency and association comparison. A successful redirect is
   * never evidence; even a genuine provider payload is rejected when any of these
   * four checks does not match what we stored at initialize time.
   */
  assertEvidence(payment: Payment, evidence: ProviderEvidence): void {
    if (evidence.outcome === 'SUCCEEDED' && payment.provider !== 'manual' && !evidence.reference) {
      throw new PaymentVerificationError('REFERENCE_MISSING', 'Provider did not report the internal payment reference');
    }
    if (evidence.reference && evidence.reference !== payment.reference) {
      throw new PaymentVerificationError('REFERENCE_MISMATCH', 'Provider reference does not match this payment');
    }
    const currency = normalizeCurrency(evidence.currency);
    const expectedCurrency = normalizeCurrency(payment.currency);
    if (evidence.outcome === 'SUCCEEDED') {
      if (evidence.amount === null || !currency) {
        throw new PaymentVerificationError('AMOUNT_UNREPORTED', 'Provider did not report an amount and currency for this transaction');
      }
      if (currency !== expectedCurrency) {
        throw new PaymentVerificationError('CURRENCY_MISMATCH', `Provider reported ${currency} but this payment is ${expectedCurrency}`);
      }
      if (!sameMoney(Number(payment.amount), evidence.amount, expectedCurrency!)) {
        throw new PaymentVerificationError('AMOUNT_MISMATCH', 'Provider amount does not match the amount charged');
      }
    } else if (evidence.amount !== null && currency && (currency !== expectedCurrency || !sameMoney(Number(payment.amount), evidence.amount, expectedCurrency!))) {
      // A failed/cancelled charge with a mismatched amount is still a mismatch worth flagging.
      throw new PaymentVerificationError('AMOUNT_MISMATCH', 'Provider amount does not match the amount charged');
    }
    const association = evidence.association;
    if (association) {
      if (association.workspaceId && association.workspaceId !== payment.workspaceId) {
        throw new PaymentVerificationError('ASSOCIATION_MISMATCH', 'Provider metadata points at a different workspace');
      }
      if (association.subscriptionId && association.subscriptionId !== payment.subscriptionId) {
        throw new PaymentVerificationError('ASSOCIATION_MISMATCH', 'Provider metadata points at a different subscription');
      }
    }
  }

  /** Applies verified evidence to the payment and its subscription in one transaction. */
  async apply(payment: Payment, evidence: ProviderEvidence, options: ApplyOptions = {}): Promise<ApplyResult> {
    this.assertEvidence(payment, evidence);
    await this.assertProviderTransactionNotUsed(payment, evidence);
    try {
      const result = await this.prisma.$transaction((tx) => this.applyInTransaction(tx, payment, evidence, options));
      if (result.changed) {
        const fields = {
          userId: options.actorId,
          workspaceId: result.payment.workspaceId,
          paymentId: result.payment.id,
          subscriptionId: result.payment.subscriptionId,
          transactionReference: result.payment.reference,
          provider: result.payment.provider,
          processingResult: result.payment.status,
        };
        logPaymentOperation('payment.status_changed', fields);
        const paymentMetadata = (payment.metadata ?? {}) as Prisma.JsonObject;
        if (
          result.payment.status === 'SUCCEEDED'
          && paymentMetadata.autoRenew === true
          && evidence.authorizationReusable === true
          && evidence.providerAuthorizationReference
          && evidence.providerCustomerReference
        ) {
          logPaymentOperation('payment.authorization_completed', {
            ...fields,
            processingResult: 'REUSABLE_AUTHORIZATION_STORED',
          });
        }
        if (result.transition === 'ACTIVATED') {
          logPaymentOperation('subscription.activated', { ...fields, processingResult: 'ACTIVE' });
        } else if (result.transition === 'RENEWED' || result.transition === 'CYCLE_CHANGED') {
          logPaymentOperation('subscription.extended', { ...fields, processingResult: 'RENEWED' });
        } else if (result.transition === 'PLAN_CHANGED') {
          logPaymentOperation('subscription.package_changed', { ...fields, processingResult: 'PLAN_CHANGED' });
        }

        const metadata = {
          ...paymentMetadata,
          ...((options.metadata ?? {}) as Prisma.JsonObject),
        };
        if (metadata.autoRenewal === true) {
          logPaymentOperation(
            result.payment.status === 'SUCCEEDED'
              ? 'subscription.automatic_renewal_succeeded'
              : 'subscription.automatic_renewal_failed',
            fields,
          );
        }
      }
      return result;
    } catch (error) {
      if (isUniqueViolation(error)) {
        await this.assertProviderTransactionNotUsed(payment, evidence);
      }
      throw error;
    }
  }

  private async assertProviderTransactionNotUsed(payment: Payment, evidence: ProviderEvidence): Promise<void> {
    const identifiers: Prisma.PaymentWhereInput[] = [];
    if (evidence.providerReference) identifiers.push({ providerReference: evidence.providerReference });
    if (evidence.providerPaymentId) identifiers.push({ providerPaymentId: evidence.providerPaymentId });
    if (identifiers.length === 0) return;
    const existing = await this.prisma.payment.findFirst({
      where: { provider: payment.provider, OR: identifiers, NOT: { id: payment.id } },
      select: { id: true },
    });
    if (existing) {
      throw new PaymentVerificationError('PROVIDER_TRANSACTION_ALREADY_PROCESSED', 'Provider transaction is already attached to another payment');
    }
  }

  private async applyInTransaction(
    tx: Prisma.TransactionClient,
    payment: Payment,
    evidence: ProviderEvidence,
    options: ApplyOptions,
  ): Promise<ApplyResult> {
    const now = new Date();
    const claimable = evidence.outcome === 'SUCCEEDED' ? SUCCESS_CLAIMABLE : FAILURE_CLAIMABLE;
    const claim = await tx.payment.updateMany({
      where: { id: payment.id, status: { in: claimable } },
      data: this.paymentChanges(payment, evidence, now),
    });
    const claimed = claim.count === 1;

    const settled = await tx.payment.findUnique({ where: { id: payment.id } });
    if (!settled) throw new NotFoundException('Payment disappeared while being processed');

    // A later provider state never downgrades money that already settled: a
    // failed/cancelled delivery arriving after a success is recorded but ignored.
    const settledOutcome = this.settledOutcome(settled);
    const extra = (options.metadata ?? {}) as Prisma.JsonObject;
    const paymentMetadata = (payment.metadata ?? {}) as Prisma.JsonObject;
    if (evidence.outcome !== 'SUCCEEDED' && settledOutcome === 'SUCCEEDED') {
      await this.audit.record(
        {
          actorId: options.actorId ?? null,
          action: 'payment.outcome_ignored',
          targetType: 'payment',
          targetId: payment.id,
          workspaceId: payment.workspaceId,
          metadata: { reported: evidence.outcome, current: settled.status, source: evidence.source, ...extra },
        },
        tx,
      );
      return { payment: settled, subscription: null, transition: 'SKIPPED', changed: false };
    }

    const baseMetadata: Prisma.InputJsonValue = {
      paymentId: payment.id,
      reference: payment.reference,
      provider: payment.provider,
      source: evidence.source,
      ...(options.eventId ? { eventId: options.eventId } : {}),
      ...paymentMetadata,
      ...extra,
      ...(evidence.requiresCustomerAction ? { renewalRequiresAction: true } : {}),
    };

    let transition: ApplyResult['transition'] = 'RECORDED';
    let subscription: SubscriptionWithPlan | null = null;

    if (settledOutcome === 'SUCCEEDED') {
      if (claimed) {
        const outcome = await this.settleSubscriptionFromSuccess(tx, settled, evidence, baseMetadata, options.actorId ?? null);
        subscription = outcome.subscription;
        transition = outcome.transition;
      } else {
        subscription = await this.attachRenewalAuthorization(tx, settled, evidence);
      }
      if (claimed) await this.recordCouponRedemption(tx, settled);
    } else if (settledOutcome === 'FAILED' && claimed) {
      const outcome = await this.subscriptions.failFromPayment(tx, settled.subscriptionId, {
        source: evidence.source,
        actorId: options.actorId ?? null,
        metadata: baseMetadata,
      });
      subscription = outcome.subscription;
      transition = outcome.changed ? 'PAYMENT_FAILED' : 'RECORDED';
    }

    await this.audit.record(
      {
        actorId: options.actorId ?? null,
        action: `payment.${settled.status.toLowerCase()}`,
        targetType: 'payment',
        targetId: payment.id,
        workspaceId: payment.workspaceId,
        metadata: { ...(baseMetadata as Prisma.JsonObject), amount: Number(settled.amount), currency: settled.currency },
      },
      tx,
    );

    // Outbox rows are written in this same transaction; the worker, not this call,
    // performs the email send once the payment has committed.
    if (claimed) await this.emitPaymentEvents(tx, settled, subscription, transition);

    return { payment: settled, subscription, transition, changed: claimed };
  }

  /**
   * Writes the money/notification outbox rows atomically with the settled payment.
   * A database failure while recording the outbox rolls back the payment transition
   * too, so the provider/webhook can retry the complete operation safely.
   */
  private async emitPaymentEvents(
    tx: Prisma.TransactionClient,
    payment: Payment,
    subscription: SubscriptionWithPlan | null,
    transition: ApplyResult['transition'],
  ): Promise<void> {
    const amount = formatMoney(Number(payment.amount), payment.currency);
    const planName = subscription?.plan.name ?? null;
    const base = {
      workspaceId: payment.workspaceId,
      tx,
      actionUrl: '/billing',
      payload: { paymentId: payment.id } as Prisma.InputJsonValue,
    };
    if (payment.status === 'SUCCEEDED') {
      await this.notifications.emit({
        ...base,
        event: 'payment.succeeded',
        dedupeKey: `payment.succeeded:${payment.id}`,
        variables: { amount, currency: payment.currency, reference: payment.reference, plan_name: planName },
      });
      await this.notifications.emit({
        ...base,
        event: 'payment.receipt',
        dedupeKey: `payment.receipt:${payment.id}`,
        variables: {
          amount,
          currency: payment.currency,
          reference: payment.reference,
          paid_at: formatDate(payment.paidAt ?? new Date()),
          plan_name: planName,
        },
      });
      if (transition === 'ACTIVATED' && subscription) {
        await this.notifications.emit({
          workspaceId: payment.workspaceId,
          tx,
          event: 'subscription.activated',
          dedupeKey: `subscription.activated:${subscription.id}:${subscription.currentPeriodEnd?.toISOString() ?? 'start'}`,
          variables: { plan_name: subscription.plan.name, expiry_date: formatDate(subscription.currentPeriodEnd) },
          actionUrl: '/billing',
          payload: { subscriptionId: subscription.id, paymentId: payment.id },
        });
      }
    } else if (
      transition === 'PAYMENT_FAILED'
      || (payment.status === 'FAILED' && (payment.metadata as Prisma.JsonObject | null)?.autoRenewal === true)
    ) {
      await this.notifications.emit({
        ...base,
        event: 'payment.failed',
        dedupeKey: `payment.failed:${payment.id}`,
        variables: {
          amount,
          currency: payment.currency,
          reference: payment.reference,
          reason: payment.failureReason ?? 'The payment was declined by the provider.',
          plan_name: planName,
        },
      });
    }
  }

  // Success handling: PENDING subscriptions activate (start/expiry/entitlements/event),
  // anything already entitled is renewed for a fresh period from this payment.
  private async settleSubscriptionFromSuccess(
    tx: Prisma.TransactionClient,
    payment: Payment,
    evidence: ProviderEvidence,
    metadata: Prisma.InputJsonValue,
    actorId: string | null,
  ): Promise<{ subscription: SubscriptionWithPlan | null; transition: ApplyResult['transition'] }> {
    const current = await tx.subscription.findUnique({ where: { id: payment.subscriptionId }, include: { plan: { include: { features: true } } } });
    if (!current) throw new ConflictException('Payment is not attached to an existing subscription');

    if (current.status === 'PENDING') {
      const activated = await this.subscriptions.activateFromPayment(tx, current.id, {
        source: evidence.source,
        actorId,
        paymentId: payment.id,
        metadata,
      });
      const subscription = await this.attachRenewalAuthorization(tx, payment, evidence, activated.subscription);
      return { subscription, transition: activated.changed ? 'ACTIVATED' : 'RECORDED' };
    }
    if (['TRIALING', 'ACTIVE', 'PAST_DUE'].includes(current.status)) {
      const renewed = await this.subscriptions.renewFromPayment(tx, current.id, {
        source: evidence.source,
        actorId,
        paymentId: payment.id,
        metadata,
      });
      const subscription = await this.attachRenewalAuthorization(tx, payment, evidence, renewed.subscription);
      return { subscription, transition: renewed.type ?? 'RECORDED' };
    }
    // SUSPENDED/CANCELED/EXPIRED: record the money, do not resurrect the subscription.
    return { subscription: current, transition: 'RECORDED' };
  }

  private async attachRenewalAuthorization(
    tx: Prisma.TransactionClient,
    payment: Payment,
    evidence: ProviderEvidence,
    current?: SubscriptionWithPlan,
  ): Promise<SubscriptionWithPlan | null> {
    const metadata = (payment.metadata ?? {}) as Prisma.JsonObject;
    if (metadata.autoRenew !== true) return current ?? null;
    const subscription = current ?? await tx.subscription.findUnique({
      where: { id: payment.subscriptionId },
      include: { plan: { include: { features: true } } },
    });
    if (!subscription) throw new ConflictException('Payment is not attached to an existing subscription');

    const authorizationReady = evidence.authorizationReusable === true
      && Boolean(evidence.providerCustomerReference)
      && Boolean(evidence.providerAuthorizationReference);
    if (!authorizationReady && subscription.renewalStatus === 'ACTIVE') return subscription;

    return tx.subscription.update({
      where: { id: subscription.id },
      data: {
        autoRenew: true,
        paymentProvider: payment.provider,
        providerCustomerReference: authorizationReady
          ? this.vault.encrypt(evidence.providerCustomerReference!)
          : subscription.providerCustomerReference,
        providerAuthorizationReference: authorizationReady
          ? this.vault.encrypt(evidence.providerAuthorizationReference!)
          : subscription.providerAuthorizationReference,
        renewalStatus: authorizationReady ? 'ACTIVE' : 'AUTHORIZATION_REQUIRED',
        nextRenewalDate: subscription.currentPeriodEnd,
        lastRenewalStatus: authorizationReady ? 'READY' : 'AUTHORIZATION_REQUIRED',
      },
      include: { plan: { include: { features: true } } },
    });
  }

  private paymentChanges(payment: Payment, evidence: ProviderEvidence, now: Date): Prisma.PaymentUpdateManyMutationInput {
    const base: Prisma.PaymentUpdateManyMutationInput = {
      verifiedAt: now,
      verificationSource: evidence.source,
    };
    if (evidence.providerReference && !payment.providerReference) base.providerReference = evidence.providerReference;
    if (evidence.providerPaymentId) base.providerPaymentId = evidence.providerPaymentId;
    if (evidence.customerEmail && !payment.customerEmail) base.customerEmail = evidence.customerEmail;
    if (evidence.channel && !payment.channel) base.channel = evidence.channel;

    if (evidence.outcome === 'SUCCEEDED') {
      return {
        ...base,
        status: 'SUCCEEDED',
        paidAt: evidence.paidAt ?? payment.paidAt ?? now,
        failureReason: null,
        ...(evidence.providerPaymentId ? { metadata: this.withProviderTransactionId(payment, evidence.providerPaymentId) } : {}),
      };
    }
    if (evidence.outcome === 'FAILED') {
      return { ...base, status: 'FAILED', failureReason: (evidence.failureReason ?? 'Gateway reported a failed payment').slice(0, 300) };
    }
    return { ...base, status: 'CANCELED', failureReason: 'Checkout canceled at the gateway' };
  }

  private withProviderTransactionId(payment: Payment, providerPaymentId: string): Prisma.InputJsonValue {
    const current = (payment.metadata ?? {}) as Prisma.JsonObject;
    return { ...current, providerTransactionId: providerPaymentId };
  }

  private async recordCouponRedemption(tx: Prisma.TransactionClient, payment: Payment): Promise<void> {
    const metadata = payment.metadata as Prisma.JsonObject | null;
    const couponId = metadata && typeof metadata.couponId === 'string' ? metadata.couponId : null;
    if (!couponId) return;

    const existing = await tx.couponRedemption.findUnique({
      where: { couponId_workspaceId: { couponId, workspaceId: payment.workspaceId } },
    });
    if (existing) return;

    const coupon = await tx.coupon.findUnique({ where: { id: couponId }, select: { id: true, maxRedemptions: true } });
    if (!coupon) {
      await this.audit.record({
        actorId: null,
        action: 'payment.coupon_unavailable',
        targetType: 'payment',
        targetId: payment.id,
        workspaceId: payment.workspaceId,
        metadata: { couponId },
      }, tx);
      return;
    }

    const capacity = await tx.coupon.updateMany({
      where: {
        id: couponId,
        ...(coupon.maxRedemptions === null ? {} : { redemptionCount: { lt: coupon.maxRedemptions } }),
      },
      data: { redemptionCount: { increment: 1 } },
    });
    if (capacity.count !== 1) {
      await this.audit.record({
        actorId: null,
        action: 'payment.coupon_capacity_reached',
        targetType: 'payment',
        targetId: payment.id,
        workspaceId: payment.workspaceId,
        metadata: { couponId },
      }, tx);
      return;
    }

    await tx.couponRedemption.create({
      data: { couponId, workspaceId: payment.workspaceId, paymentId: payment.id },
    });
  }

  private settledOutcome(payment: Payment): Payment['status'] {
    if (payment.status === 'SUCCEEDED') return 'SUCCEEDED';
    if (payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') return 'REFUNDED';
    if (payment.status === 'FAILED') return 'FAILED';
    if (payment.status === 'CANCELED') return 'CANCELED';
    return 'PENDING';
  }

  // ---- Refunds ------------------------------------------------------------------

  /**
   * Records a refund outcome against the payment. A completed full refund suspends the
   * subscription (money returned = entitlement revoked); partial refunds keep the
   * subscription running and only adjust the refunded total.
   */
  async recordRefund(
    payment: Payment,
    input: {
      provider: string;
      providerReference: string | null;
      amount: number;
      status: 'SUCCEEDED' | 'PENDING' | 'FAILED';
      reason?: string | null;
      failureReason?: string | null;
      requestedById?: string | null;
      source: 'admin' | 'webhook';
      actorId?: string | null;
    },
  ): Promise<{ refundId: string; payment: Payment; subscription: SubscriptionWithPlan | null; suspended: boolean }> {
    const result = await this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const existing = input.providerReference
        ? await tx.paymentRefund.findUnique({
            where: { provider_providerReference: { provider: input.provider, providerReference: input.providerReference } },
          })
        : null;
      if (existing && existing.paymentId !== payment.id) {
        throw new PaymentVerificationError('ASSOCIATION_MISMATCH', 'Provider refund is already attached to another payment');
      }
      if (existing?.status === 'SUCCEEDED' || (existing?.status === 'FAILED' && input.status !== 'SUCCEEDED')) {
        const unchangedPayment = await tx.payment.findUnique({ where: { id: payment.id } });
        if (!unchangedPayment) throw new NotFoundException('Payment disappeared while recording its refund');
        return { refundId: existing.id, payment: unchangedPayment, subscription: null, suspended: false, changed: false };
      }
      const refund = existing
        ? await tx.paymentRefund.update({
            where: { id: existing.id },
            data: {
              status: input.status,
              amount: input.amount,
              reason: input.reason ?? existing.reason,
              failureReason: input.failureReason ?? null,
              requestedById: input.requestedById ?? existing.requestedById,
              completedAt: input.status === 'SUCCEEDED' ? now : null,
            },
          })
        : await tx.paymentRefund.create({
            data: {
              workspaceId: payment.workspaceId,
              paymentId: payment.id,
              provider: input.provider,
              providerReference: input.providerReference,
              amount: input.amount,
              currency: payment.currency,
              status: input.status,
              reason: input.reason ?? null,
              failureReason: input.failureReason ?? null,
              requestedById: input.requestedById ?? null,
              completedAt: input.status === 'SUCCEEDED' ? now : null,
            },
          });

      let updated = payment;
      let suspended = false;
      let subscription: SubscriptionWithPlan | null = null;

      if (input.status === 'SUCCEEDED') {
        updated = await tx.payment.update({
          where: { id: payment.id },
          data: { refundedAmount: { increment: input.amount }, status: 'PARTIALLY_REFUNDED', refundedAt: now },
        });
        const refundedTotal = Number(updated.refundedAmount);
        if (refundedTotal > Number(payment.amount)) {
          throw new PaymentVerificationError('AMOUNT_MISMATCH', 'Refund amount exceeds the remaining captured payment');
        }
        const full = refundedTotal >= Number(payment.amount);
        if (full) {
          updated = await tx.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED' } });
          const outcome = await this.subscriptions.suspendFromRefund(tx, payment.subscriptionId, {
            source: input.source,
            actorId: input.actorId ?? null,
            paymentId: payment.id,
            metadata: { refundId: refund.id, amount: input.amount, provider: input.provider },
          });
          subscription = outcome.subscription;
          suspended = outcome.changed;
        }
      }

      await this.audit.record(
        {
          actorId: input.actorId ?? null,
          action: `payment.refund.${input.status.toLowerCase()}`,
          targetType: 'payment',
          targetId: payment.id,
          workspaceId: payment.workspaceId,
          metadata: {
            refundId: refund.id,
            amount: input.amount,
            currency: payment.currency,
            provider: input.provider,
            providerReference: input.providerReference,
            source: input.source,
            suspended,
          },
        },
        tx,
      );
      if (input.status === 'SUCCEEDED') {
        await this.notifications.emit({
          event: 'payment.refunded', workspaceId: payment.workspaceId, tx,
          dedupeKey: `payment.refunded:${refund.id}`,
          variables: { refund_amount: formatMoney(input.amount, payment.currency), amount: formatMoney(input.amount, payment.currency), currency: payment.currency, reference: payment.reference },
          actionUrl: '/billing', payload: { paymentId: payment.id, refundId: refund.id },
        });
      }
      return { refundId: refund.id, payment: updated, subscription, suspended, changed: true };
    });
    if (result.changed) {
      logPaymentOperation(
        input.status === 'SUCCEEDED' ? 'payment.refund_processed' : `payment.refund_${input.status.toLowerCase()}`,
        {
          userId: input.actorId,
          workspaceId: result.payment.workspaceId,
          paymentId: result.payment.id,
          subscriptionId: result.payment.subscriptionId,
          transactionReference: result.payment.reference,
          provider: input.provider,
          processingResult: input.status,
        },
      );
    }
    return {
      refundId: result.refundId,
      payment: result.payment,
      subscription: result.subscription,
      suspended: result.suspended,
    };
  }

  // ---- Lookup -------------------------------------------------------------------

  async findPayment(where: Prisma.PaymentWhereInput): Promise<Payment | null> {
    return this.prisma.payment.findFirst({ where });
  }

  /** Workspace-scoped read used by every caller-facing path (tenant boundary). */
  async workspacePayment(workspaceId: string, paymentId: string): Promise<Payment> {
    const payment = await this.prisma.payment.findFirst({ where: { id: paymentId, workspaceId } });
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }
}
