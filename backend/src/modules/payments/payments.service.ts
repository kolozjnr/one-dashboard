import { BadGatewayException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BillingInterval, CouponType, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { Payment } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { AuditService } from '../audit/audit.service';
import { TenantAccessService } from '../permissions/tenant-access.service';
import { effectiveStatus, expectedChargeAmount, newPaymentReference, serializePayment, serializePlan, serializeSubscription } from '../billing/billing.util';
import { SubscriptionsService, type SubscriptionWithPlan } from '../billing/subscriptions.service';
import { GatewayError, type GatewayTransaction } from './gateway.types';
import { fromMinorUnits, normalizeCurrency, sameMoney, toMinorUnits } from './gateway.util';
import { PaymentGatewaysService } from './payment-gateways.service';
import { PaymentProcessingService, PaymentVerificationError, type ApplyResult, type ProviderEvidence } from './payment-processing.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { ActivateSubscriptionDto, CheckoutPreviewQueryDto, InitializePaymentDto, PaymentDetailsQueryDto, PaymentHistoryQueryDto, RedeemCheckoutDto, RefundPaymentDto } from './payments.dto';
import { isUniqueViolation } from './prisma-errors';
import { SecretVaultService } from './secret-vault.service';
import { logPaymentOperation } from './payment-operations.logger';

type Actor = AuthenticatedRequest['user'];
type SubscriptionWithPlanAndFeatures = SubscriptionWithPlan;
type AutoRenewalSubscription = Prisma.SubscriptionGetPayload<{
  include: { plan: true; workspace: { include: { owner: { select: { id: true; email: true } } } } };
}>;

const PAYABLE_STATUSES = ['PENDING', 'TRIALING', 'ACTIVE', 'PAST_DUE'];
const SETTLED_STATUSES: Payment['status'][] = ['SUCCEEDED', 'REFUNDED', 'PARTIALLY_REFUNDED'];
const MANUAL_PROVIDER = 'manual';
const AUTO_RENEWAL_LEAD_MS = 3 * 86_400_000;
const AUTO_RENEWAL_RETRY_MS = 24 * 60 * 60_000;
const AUTO_RENEWAL_STALE_MS = 10 * 60_000;
const AUTO_RENEWAL_MAX_ATTEMPTS = 3;

/** Result of one trusted verification round trip (raw rows, serialized by callers). */
type VerifyOutcome =
  | { state: 'PENDING'; payment: Payment; message: string }
  | { state: 'SETTLED'; payment: Payment; alreadyVerified: boolean; transition?: ApplyResult['transition'] }
  | { state: 'REJECTED'; payment: Payment; message: string };

/**
 * Caller-facing payment API: checkout initialization, transaction history, details,
 * verification, cancellation, refunds and the auditable manual activation workflow.
 *
 * Every state change goes through PaymentProcessingService inside a database
 * transaction, and every "is this paid?" answer comes from a trusted provider endpoint,
 * signature-verified webhook, or server-validated zero-balance coupon — never a redirect.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly gateways: PaymentGatewaysService,
    private readonly processing: PaymentProcessingService,
    private readonly subscriptions: SubscriptionsService,
    private readonly notifications: NotificationsService,
    private readonly vault: SecretVaultService,
  ) {}

  // ---- Checkout ------------------------------------------------------------------

  async checkoutMethods(actor: Actor, workspaceId: string, currency: string) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    return this.gateways.checkoutMethods(currency);
  }

  async processDueAutoRenewals(): Promise<void> {
    const now = new Date();
    const retryBefore = new Date(now.getTime() - AUTO_RENEWAL_RETRY_MS);
    const staleBefore = new Date(now.getTime() - AUTO_RENEWAL_STALE_MS);
    const dueBefore = new Date(now.getTime() + AUTO_RENEWAL_LEAD_MS);
    const subscriptions = await this.prisma.subscription.findMany({
      where: {
        autoRenew: true,
        status: { in: ['ACTIVE', 'PAST_DUE'] },
        nextRenewalDate: { lte: dueBefore },
        OR: [
          { renewalStatus: 'ACTIVE', OR: [{ lastRenewalAttemptAt: null }, { lastRenewalAttemptAt: { lt: retryBefore } }] },
          { renewalStatus: 'PROCESSING', lastRenewalAttemptAt: { lt: staleBefore } },
        ],
      },
      include: { plan: true, workspace: { include: { owner: { select: { id: true, email: true } } } } },
      orderBy: { nextRenewalDate: 'asc' },
      take: 25,
    });

    for (const subscription of subscriptions) {
      try {
        await this.processAutoRenewal(subscription, now, retryBefore, staleBefore);
      } catch (error) {
        logPaymentOperation('subscription.automatic_renewal_failed', {
          userId: subscription.workspace.owner.id,
          workspaceId: subscription.workspaceId,
          subscriptionId: subscription.id,
          provider: subscription.paymentProvider,
          processingResult: 'FAILED',
          diagnosticCode: error instanceof GatewayError ? error.code : 'RENEWAL_PROCESSING_ERROR',
        });
      }
    }
  }

  private async processAutoRenewal(
    subscription: AutoRenewalSubscription,
    now: Date,
    retryBefore: Date,
    staleBefore: Date,
  ): Promise<void> {
    const isRetry = subscription.renewalStatus === 'PROCESSING';
    const claim = await this.prisma.subscription.updateMany({
      where: {
        id: subscription.id,
        autoRenew: true,
        renewalStatus: subscription.renewalStatus,
        nextRenewalDate: subscription.nextRenewalDate,
        ...(isRetry
          ? { lastRenewalAttemptAt: { lt: staleBefore } }
          : { OR: [{ lastRenewalAttemptAt: null }, { lastRenewalAttemptAt: { lt: retryBefore } }] }),
      },
      data: { renewalStatus: 'PROCESSING', lastRenewalAttemptAt: now, lastRenewalStatus: 'PROCESSING' },
    });
    if (claim.count !== 1 || !subscription.nextRenewalDate) return;
    logPaymentOperation('subscription.automatic_renewal_attempted', {
      userId: subscription.workspace.owner.id,
      workspaceId: subscription.workspaceId,
      subscriptionId: subscription.id,
      provider: subscription.paymentProvider,
      processingResult: isRetry ? 'RETRY_CLAIMED' : 'ATTEMPT_CLAIMED',
    });

    const period = subscription.nextRenewalDate.toISOString();
    const previousPending = await this.prisma.payment.findFirst({
      where: {
        subscriptionId: subscription.id,
        status: 'PENDING',
        metadata: { path: ['renewalPeriod'], equals: period },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (previousPending) {
      const gateway = await this.gateways.resolveConfigured(previousPending.provider);
      logPaymentOperation('payment.automatic_renewal_initialized', {
        userId: subscription.workspace.owner.id,
        workspaceId: subscription.workspaceId,
        paymentId: previousPending.id,
        subscriptionId: subscription.id,
        transactionReference: previousPending.reference,
        provider: previousPending.provider,
        processingResult: 'RETRY_PENDING_PAYMENT',
      });
      await this.chargeAndVerifyRenewal(previousPending, subscription, gateway);
      return;
    }

    const attemptCount = await this.prisma.payment.count({
      where: {
        subscriptionId: subscription.id,
        metadata: { path: ['renewalPeriod'], equals: period },
      },
    });
    if (attemptCount >= AUTO_RENEWAL_MAX_ATTEMPTS) {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          autoRenew: false,
          renewalStatus: 'FAILED',
          lastRenewalStatus: 'FAILED',
        },
      });
      logPaymentOperation('subscription.automatic_renewal_failed', {
        userId: subscription.workspace.owner.id,
        workspaceId: subscription.workspaceId,
        subscriptionId: subscription.id,
        provider: subscription.paymentProvider,
        processingResult: 'MAX_ATTEMPTS_REACHED',
        diagnosticCode: 'MAX_ATTEMPTS_REACHED',
      });
      return;
    }

    if (!subscription.paymentProvider || !subscription.providerCustomerReference || !subscription.providerAuthorizationReference) {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          autoRenew: false,
          renewalStatus: 'AUTHORIZATION_REQUIRED',
          lastRenewalStatus: 'AUTHORIZATION_REQUIRED',
        },
      });
      logPaymentOperation('subscription.automatic_renewal_failed', {
        userId: subscription.workspace.owner.id,
        workspaceId: subscription.workspaceId,
        subscriptionId: subscription.id,
        provider: subscription.paymentProvider,
        processingResult: 'AUTHORIZATION_REQUIRED',
        diagnosticCode: 'AUTHORIZATION_REQUIRED',
      });
      return;
    }

    const gateway = await this.gateways.resolveConfigured(subscription.paymentProvider);
    if (!gateway.adapter.supportsRecurringCharges) {
      await this.prisma.subscription.update({
        where: { id: subscription.id },
        data: {
          autoRenew: false,
          renewalStatus: 'UNSUPPORTED',
          lastRenewalStatus: 'UNSUPPORTED',
        },
      });
      logPaymentOperation('subscription.automatic_renewal_failed', {
        userId: subscription.workspace.owner.id,
        workspaceId: subscription.workspaceId,
        subscriptionId: subscription.id,
        provider: subscription.paymentProvider,
        processingResult: 'UNSUPPORTED',
        diagnosticCode: 'AUTO_RENEWAL_UNSUPPORTED',
      });
      return;
    }

    const attempt = attemptCount + 1;
    const idempotencyKey = `renewal:${subscription.id}:${period}:${attempt}`;
    let payment: Payment;
    try {
      payment = await this.prisma.payment.create({
        data: {
          workspaceId: subscription.workspaceId,
          subscriptionId: subscription.id,
          reference: newPaymentReference(),
          idempotencyKey,
          provider: subscription.paymentProvider,
          amount: expectedChargeAmount(subscription.plan, subscription.interval),
          currency: subscription.plan.currency.toUpperCase(),
          status: 'PENDING',
          customerEmail: subscription.workspace.owner.email,
          metadata: {
            autoRenew: true,
            autoRenewal: true,
            renewalAttempt: attempt,
            renewalPeriod: period,
            planId: subscription.planId,
            interval: subscription.interval,
            gateway: subscription.paymentProvider,
          },
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey } });
      if (!existing) throw error;
      payment = existing;
      if (payment.status !== 'PENDING') return;
    }

    logPaymentOperation('payment.automatic_renewal_initialized', {
      userId: subscription.workspace.owner.id,
      workspaceId: subscription.workspaceId,
      paymentId: payment.id,
      subscriptionId: subscription.id,
      transactionReference: payment.reference,
      provider: payment.provider,
      processingResult: 'PENDING',
    });
    await this.chargeAndVerifyRenewal(payment, subscription, gateway);
  }

  private async chargeAndVerifyRenewal(
    payment: Payment,
    subscription: AutoRenewalSubscription,
    gateway: Awaited<ReturnType<PaymentGatewaysService['resolveConfigured']>>,
  ): Promise<void> {
    if (!payment.providerReference) {
      const renewalState = await this.prisma.subscription.findUnique({
        where: { id: subscription.id },
        select: { autoRenew: true, renewalStatus: true },
      });
      if (!renewalState?.autoRenew || renewalState.renewalStatus !== 'PROCESSING') return;
      if (!subscription.providerCustomerReference || !subscription.providerAuthorizationReference) {
        throw new ConflictException('Reusable payment authorization is no longer available');
      }
      let charged;
      try {
        charged = await gateway.adapter.chargeRecurring({
          reference: payment.reference,
          amount: Number(payment.amount),
          currency: payment.currency,
          email: payment.customerEmail ?? subscription.workspace.owner.email,
          description: `${subscription.plan.name} (${subscription.interval.toLowerCase()})`,
          customerReference: this.vault.decrypt(subscription.providerCustomerReference),
          authorizationReference: this.vault.decrypt(subscription.providerAuthorizationReference),
          metadata: {
            workspaceId: subscription.workspaceId,
            subscriptionId: subscription.id,
            paymentId: payment.id,
            reference: payment.reference,
          },
        }, gateway.credentials, gateway.config);
      } catch (error) {
        if (!(error instanceof GatewayError) || !error.status || error.status < 400 || error.status >= 500 || error.status === 429) throw error;
        let transaction: GatewayTransaction;
        try {
          transaction = await gateway.adapter.retrieve(payment.reference, gateway.credentials, gateway.config);
        } catch (lookupError) {
          if (lookupError instanceof GatewayError && lookupError.code === 'NOT_FOUND') {
            await this.failMissingRenewal(payment);
            return;
          }
          throw error;
        }
        if (transaction.outcome === 'PENDING') {
          logPaymentOperation('subscription.automatic_renewal_pending', {
            workspaceId: subscription.workspaceId,
            paymentId: payment.id,
            subscriptionId: subscription.id,
            transactionReference: payment.reference,
            provider: payment.provider,
            processingResult: 'PENDING',
          });
          return;
        }
        await this.applyRenewalTransaction(payment, transaction);
        return;
      }
      payment = await this.prisma.payment.update({
        where: { id: payment.id },
        data: { providerReference: charged.providerReference },
      });
    }
    let transaction: GatewayTransaction;
    try {
      transaction = await gateway.adapter.retrieve(
        payment.providerReference!,
        gateway.credentials,
        gateway.config,
        { providerPaymentId: payment.providerPaymentId ?? this.storedProviderTransactionId(payment) },
      );
    } catch (error) {
      if (!(error instanceof GatewayError) || error.code !== 'NOT_FOUND') throw error;
      await this.failMissingRenewal(payment);
      return;
    }
    if (transaction.outcome === 'PENDING') {
      logPaymentOperation('subscription.automatic_renewal_pending', {
        workspaceId: subscription.workspaceId,
        paymentId: payment.id,
        subscriptionId: subscription.id,
        transactionReference: payment.reference,
        provider: payment.provider,
        processingResult: 'PENDING',
      });
      return;
    }
    await this.applyRenewalTransaction(payment, transaction);
  }

  private async applyRenewalTransaction(payment: Payment, transaction: GatewayTransaction): Promise<void> {
    if (transaction.outcome === 'PENDING') return;
    await this.processing.apply(payment, this.evidenceFromTransaction('verify_endpoint', transaction), { metadata: { autoRenewal: true } });
  }

  private async failMissingRenewal(payment: Payment): Promise<void> {
    await this.processing.apply(payment, {
      source: 'verify_endpoint',
      outcome: 'FAILED',
      reference: null,
      amount: null,
      currency: null,
      failureReason: 'Provider did not find the renewal transaction',
    }, { metadata: { autoRenewal: true } });
  }

  async checkoutPreview(actor: Actor, workspaceId: string, query: CheckoutPreviewQueryDto) {
    return this.buildCheckoutPreview(actor, workspaceId, query.planId, query.interval, query.couponCode);
  }

  async redeemCheckout(actor: Actor, workspaceId: string, input: RedeemCheckoutDto) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    const preview = await this.buildCheckoutPreview(actor, workspaceId, input.planId, input.interval, input.couponCode);
    if (!preview.eligible) throw new ConflictException(preview.eligibilityMessage);
    if (preview.baseAmount <= 0 || preview.totalAmount !== 0 || !preview.coupon) {
      throw new ConflictException('Only a valid coupon that covers the full plan price can be redeemed without payment');
    }

    const subscription = await this.getOrCreateCheckoutSubscription(
      actor!,
      workspaceId,
      preview.plan.id,
      preview.interval,
      'coupon',
      false,
    );
    const created = await this.createPayment({
      workspaceId,
      subscriptionId: subscription.id,
      reference: newPaymentReference(),
      provider: 'coupon',
      amount: 0,
      currency: preview.currency,
      customerEmail: actor!.email,
      idempotencyKey: null,
      metadata: {
        provider: 'coupon',
        planId: preview.plan.id,
        planKey: preview.plan.key,
        interval: preview.interval,
        couponId: preview.coupon.id,
        couponCode: preview.coupon.code,
        discountAmount: preview.discountAmount,
      },
    });
    if (created.reused) throw new ConflictException('A checkout attempt is already pending for this subscription');

    const result = await this.processing.apply(
      created.payment,
      {
        source: 'coupon_redemption',
        outcome: 'SUCCEEDED',
        reference: created.payment.reference,
        amount: 0,
        currency: created.payment.currency,
      },
      { actorId: actor!.userId },
    );
    return {
      payment: serializePayment(result.payment),
      subscription: result.subscription ? serializeSubscription(result.subscription) : null,
    };
  }

  async initialize(actor: Actor, workspaceId: string, input: InitializePaymentDto, idempotencyKeyHeader?: string) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    const requestedIdempotencyKey = idempotencyKeyHeader?.trim();
    if (idempotencyKeyHeader !== undefined && (!requestedIdempotencyKey || requestedIdempotencyKey.length > 120 || !/^[A-Za-z0-9._:-]+$/.test(requestedIdempotencyKey))) {
      throw new ConflictException('Idempotency-Key must be 1-120 letters, numbers, dots, underscores, colons or hyphens');
    }
    const idempotencyKey = `${workspaceId}:${requestedIdempotencyKey ?? randomUUID()}`;
    if (input.planId && input.subscriptionId) throw new ConflictException('Choose a plan or an existing subscription, not both');
    if (!input.planId && !input.subscriptionId) throw new ConflictException('A plan or subscription is required');
    if (input.subscriptionId && input.autoRenew) {
      throw new ConflictException('Automatic renewal must be enabled from billing settings or during a new plan checkout');
    }

    let subscription: SubscriptionWithPlan;
    let amount: number;
    let checkoutMetadata: Prisma.InputJsonValue;
    let provider: string | undefined;
    let chargeCurrency: string;
    let purchasedPlan: Pick<SubscriptionWithPlan['plan'], 'name'>;
    let purchaseInterval: BillingInterval;
    if (input.planId) {
      const preview = await this.buildCheckoutPreview(actor, workspaceId, input.planId, input.interval, input.couponCode);
      if (!preview.eligible) throw new ConflictException(preview.eligibilityMessage);
      if (preview.totalAmount <= 0) {
        throw new ConflictException({ code: 'PAYMENT_NOT_REQUIRED', message: 'This plan does not require a payment', details: [] });
      }
      const gateway = await this.gateways.resolveOutbound(input.gateway);
      this.assertGatewayCurrency(gateway.config, preview.plan.currency);
      if (input.autoRenew && !gateway.adapter.supportsRecurringCharges) {
        throw new ConflictException({
          code: 'AUTO_RENEWAL_UNSUPPORTED',
          message: `${gateway.adapter.displayName} does not establish a reusable authorization through this checkout. Choose manual renewal or another payment provider.`,
          details: [],
        });
      }
      provider = gateway.row.provider;
      amount = preview.totalAmount;
      chargeCurrency = preview.currency;
      purchasedPlan = preview.plan;
      purchaseInterval = preview.interval;
      checkoutMetadata = {
        checkoutPurchase: true,
        gateway: provider,
        planId: preview.plan.id,
        planKey: preview.plan.key,
        interval: preview.interval,
        autoRenew: input.autoRenew ?? false,
        ...(preview.coupon ? { couponId: preview.coupon.id, couponCode: preview.coupon.code, discountAmount: preview.discountAmount } : {}),
      };
      const existing = requestedIdempotencyKey
        ? await this.prisma.payment.findUnique({ where: { idempotencyKey } })
        : null;
      if (existing) {
        if (existing.workspaceId !== workspaceId) throw new ConflictException('The idempotency key was already used for another checkout');
        this.assertSameCheckoutRequest(existing, {
          subscriptionId: existing.subscriptionId,
          provider,
          amount,
          currency: chargeCurrency,
          metadata: checkoutMetadata,
        });
        if (existing.status === 'PENDING' && !existing.checkoutUrl) {
          throw new ConflictException({ code: 'PAYMENT_ALREADY_PENDING', message: 'A payment attempt is already being initialized', details: [] });
        }
        return this.checkoutResponse(existing, true);
      }
      subscription = await this.getOrCreateCheckoutSubscription(actor!, workspaceId, preview.plan.id, preview.interval, provider, input.autoRenew ?? false);
    } else {
      if (input.couponCode) throw new ConflictException('Coupons can only be applied to a new plan checkout');
      subscription = await this.resolvePayableSubscription(workspaceId, input.subscriptionId);
      amount = expectedChargeAmount(subscription.plan, subscription.interval);
      chargeCurrency = subscription.plan.currency;
      purchasedPlan = subscription.plan;
      purchaseInterval = subscription.interval;
      checkoutMetadata = { gateway: input.gateway ?? null, planKey: subscription.plan.key, interval: subscription.interval };
    }
    if (amount <= 0) throw new ConflictException({ code: 'PAYMENT_NOT_REQUIRED', message: 'This plan does not require a payment', details: [] });

    const gateway = provider
      ? await this.gateways.resolveOutbound(provider)
      : await this.gateways.resolveOutbound(input.gateway);
    provider = gateway.row.provider;
    this.assertGatewayCurrency(gateway.config, chargeCurrency);
    const expectedMetadata = { ...(checkoutMetadata as Prisma.JsonObject), gateway: provider };
    const expectedRequest = { subscriptionId: subscription.id, provider, amount, currency: chargeCurrency, metadata: expectedMetadata };
    const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey } });
    if (existing) {
      this.assertSameCheckoutRequest(existing, expectedRequest);
      if (existing.status === 'PENDING' && !existing.checkoutUrl) {
        throw new ConflictException({ code: 'PAYMENT_ALREADY_PENDING', message: 'A payment attempt is already being initialized', details: [] });
      }
      return this.checkoutResponse(existing, true);
    }

    const pendingPayment = await this.prisma.payment.findFirst({
      where: { workspaceId, subscriptionId: subscription.id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });
    if (pendingPayment) {
      this.assertSameCheckoutRequest(pendingPayment, expectedRequest);
      if (pendingPayment.checkoutUrl) {
        return this.checkoutResponse(pendingPayment, true);
      }
      throw new ConflictException({ code: 'PAYMENT_ALREADY_PENDING', message: 'A payment attempt is already pending for this subscription', details: [] });
    }

    const payment = await this.createPayment({
      workspaceId,
      subscriptionId: subscription.id,
      reference: newPaymentReference(),
      provider: gateway.row.provider,
      amount,
      currency: chargeCurrency,
      customerEmail: actor!.email,
      idempotencyKey,
      metadata: expectedMetadata,
    });
    if (payment.reused) {
      if (!payment.payment.checkoutUrl) {
        throw new ConflictException({ code: 'PAYMENT_ALREADY_PENDING', message: 'A payment attempt is already being initialized', details: [] });
      }
      return this.checkoutResponse(payment.payment, true);
    }
    const created = payment.payment;
    logPaymentOperation('payment.initialized', {
      userId: actor!.userId,
      workspaceId,
      paymentId: created.id,
      subscriptionId: subscription.id,
      transactionReference: created.reference,
      provider: created.provider,
      processingResult: 'PENDING',
    });

    let checkoutUrl: string;
    let providerReference: string | null;
    try {
      const checkout = await gateway.adapter.initialize(
        {
          reference: created.reference,
          amount,
          currency: created.currency,
          email: actor!.email,
          description: `${purchasedPlan.name} (${purchaseInterval.toLowerCase()})`,
          callbackUrl: this.callbackUrl(workspaceId, created.id),
          metadata: { workspaceId, subscriptionId: subscription.id, paymentId: created.id, reference: created.reference },
          autoRenew: input.autoRenew === true,
        },
        gateway.credentials,
        gateway.config,
      );
      checkoutUrl = checkout.checkoutUrl;
      providerReference = checkout.providerReference;
    } catch (error) {
      const message = (error instanceof GatewayError ? error.message : 'The payment gateway could not start this checkout').slice(0, 300);
      // Release the idempotency key so the client may retry the same request; keep the
      // failed row for history.
      await this.prisma.payment.update({ where: { id: created.id }, data: { status: 'FAILED', failureReason: message, ...(idempotencyKey ? { idempotencyKey: null } : {}) } });
      await this.audit.record({
        workspaceId,
        actorId: actor!.userId,
        action: 'payment.initialization_failed',
        targetType: 'payment',
        targetId: created.id,
        metadata: { provider: created.provider, reference: created.reference, message },
      });
      logPaymentOperation('payment.authorization_failed', {
        userId: actor!.userId,
        workspaceId,
        paymentId: created.id,
        subscriptionId: subscription.id,
        transactionReference: created.reference,
        provider: created.provider,
        processingResult: 'FAILED',
        diagnosticCode: error instanceof GatewayError ? error.code : 'GATEWAY_INITIALIZATION_ERROR',
      });
      throw new BadGatewayException({ code: 'GATEWAY_ERROR', message, details: [] });
    }

    const stored = await this.prisma.payment.update({
      where: { id: created.id },
      data: { checkoutUrl, ...(created.providerReference ? {} : providerReference ? { providerReference } : {}) },
    });
    await this.audit.record({
      workspaceId,
      actorId: actor!.userId,
      action: 'payment.initialized',
      targetType: 'payment',
      targetId: stored.id,
      metadata: { reference: stored.reference, provider: stored.provider, amount: Number(stored.amount), currency: stored.currency, subscriptionId: subscription.id },
    });
    logPaymentOperation('payment.checkout_ready', {
      userId: actor!.userId,
      workspaceId,
      paymentId: stored.id,
      subscriptionId: subscription.id,
      transactionReference: stored.reference,
      provider: stored.provider,
      processingResult: 'CHECKOUT_READY',
    });
    return this.checkoutResponse(stored, false);
  }

  // ---- Reads ---------------------------------------------------------------------

  async history(actor: Actor, workspaceId: string, query: PaymentHistoryQueryDto) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.view');
    const skip = (query.page - 1) * query.limit;
    const where: Prisma.PaymentWhereInput = { workspaceId, ...(query.status ? { status: query.status } : {}) };
    const [rows, total] = await Promise.all([
      this.prisma.payment.findMany({
        where,
        include: { subscription: { include: { plan: { select: { key: true, name: true } } } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.payment.count({ where }),
    ]);
    return {
      items: rows.map((row) => ({
        ...serializePayment(row),
        planKey: row.subscription.plan.key,
        planName: row.subscription.plan.name,
        subscriptionStatus: row.subscription.status,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async details(actor: Actor, workspaceId: string, paymentId: string, query: PaymentDetailsQueryDto) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.view');
    const payment = await this.processing.workspacePayment(workspaceId, paymentId);
    const [events, refunds, subscription] = await Promise.all([
      this.prisma.paymentEvent.findMany({ where: { paymentId: payment.id }, orderBy: { receivedAt: 'desc' }, take: 25 }),
      this.prisma.paymentRefund.findMany({ where: { paymentId: payment.id }, orderBy: { createdAt: 'desc' } }),
      this.prisma.subscription.findFirst({
        where: { id: payment.subscriptionId, workspaceId },
        include: { plan: { include: { features: true } } },
      }),
    ]);
    if (!subscription) throw new NotFoundException('Subscription not found');
    const provider = query.refresh && payment.provider !== MANUAL_PROVIDER ? await this.providerSnapshot(payment) : null;
    return {
      payment: serializePayment(payment),
      subscription: serializeSubscription({ ...subscription, status: effectiveStatus(subscription) }),
      plan: serializePlan(subscription.plan),
      events: events.map((event) => ({
        id: event.id,
        provider: event.provider,
        type: event.type,
        status: event.status,
        outcome: event.outcome,
        summary: event.summary,
        signatureValid: event.signatureValid,
        receivedAt: event.receivedAt,
        processedAt: event.processedAt,
      })),
      refunds: refunds.map((refund) => ({
        id: refund.id,
        provider: refund.provider,
        providerReference: refund.providerReference,
        amount: Number(refund.amount),
        currency: refund.currency,
        status: refund.status,
        reason: refund.reason,
        failureReason: refund.failureReason,
        createdAt: refund.createdAt,
        completedAt: refund.completedAt,
      })),
      provider,
    };
  }

  // ---- Verification --------------------------------------------------------------

  async verify(actor: Actor, workspaceId: string, paymentId: string) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    const payment = await this.processing.workspacePayment(workspaceId, paymentId);
    return this.verifyPayment(payment, actor!.userId);
  }

  async adminVerify(actor: Actor, paymentId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.payments.manage');
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException('Payment not found');
    return this.verifyPayment(payment, actor!.userId);
  }

  /**
   * Platform-scoped payment detail. Unlike `details()` it is not tied to one workspace;
   * access comes from `admin.payments.view`. Gateway references are read from stored rows
   * and, with `?refresh=true`, re-read from the provider without changing state.
   */
  async adminDetails(actor: Actor, paymentId: string, query: PaymentDetailsQueryDto) {
    await this.access.requireAdminPermission(actor!, 'admin.payments.view');
    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
      include: { workspace: { select: { id: true, name: true, slug: true } }, subscription: { include: { plan: true } } },
    });
    if (!payment) throw new NotFoundException('Payment not found');
    const [events, refunds, subscriptionEvents] = await Promise.all([
      this.prisma.paymentEvent.findMany({ where: { paymentId: payment.id }, orderBy: { receivedAt: 'desc' }, take: 25 }),
      this.prisma.paymentRefund.findMany({ where: { paymentId: payment.id }, orderBy: { createdAt: 'desc' } }),
      this.prisma.subscriptionEvent.findMany({ where: { subscriptionId: payment.subscriptionId }, orderBy: { occurredAt: 'desc' }, take: 25 }),
    ]);
    const provider = query.refresh && payment.provider !== MANUAL_PROVIDER ? await this.providerSnapshot(payment) : null;
    const metadata = payment.metadata as Prisma.JsonObject | null;
    return {
      payment: {
        ...serializePayment(payment),
        workspaceName: payment.workspace.name,
        workspaceSlug: payment.workspace.slug,
        planKey: payment.subscription.plan.key,
        planName: payment.subscription.plan.name,
        subscriptionStatus: effectiveStatus(payment.subscription),
        customerEmail: payment.customerEmail,
        checkoutUrl: payment.checkoutUrl,
        metadata: payment.metadata,
      },
      gateway: {
        provider: payment.provider,
        reference: payment.reference,
        providerReference: payment.providerReference,
        providerTransactionId: typeof metadata?.providerTransactionId === 'string' ? metadata.providerTransactionId : null,
        channel: payment.channel,
        verifiedAt: payment.verifiedAt,
        verificationSource: payment.verificationSource,
      },
      events: events.map((event) => ({
        id: event.id,
        provider: event.provider,
        type: event.type,
        status: event.status,
        outcome: event.outcome,
        summary: event.summary,
        signatureValid: event.signatureValid,
        receivedAt: event.receivedAt,
        processedAt: event.processedAt,
      })),
      refunds: refunds.map((refund) => ({
        id: refund.id,
        provider: refund.provider,
        providerReference: refund.providerReference,
        amount: Number(refund.amount),
        currency: refund.currency,
        status: refund.status,
        reason: refund.reason,
        failureReason: refund.failureReason,
        createdAt: refund.createdAt,
        completedAt: refund.completedAt,
      })),
      subscriptionEvents: subscriptionEvents.map((se) => ({
        id: se.id,
        type: se.type,
        source: se.source,
        description: se.description,
        occurredAt: se.occurredAt,
        metadata: se.metadata,
      })),
      provider,
    };
  }

  async cancel(actor: Actor, workspaceId: string, paymentId: string) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    const payment = await this.processing.workspacePayment(workspaceId, paymentId);
    if (payment.status !== 'PENDING') throw new ConflictException({ code: 'PAYMENT_NOT_PENDING', message: 'Only pending payments can be canceled', details: [] });
    // A cancellation can never grant entitlement, so a tenant-declared intent is safe.
    const result = await this.processing.apply(
      payment,
      { source: 'workspace', outcome: 'CANCELED', reference: null, amount: null, currency: null },
      { actorId: actor!.userId },
    );
    return { payment: serializePayment(result.payment), transition: result.transition };
  }

  // ---- Refunds -------------------------------------------------------------------

  async refund(actor: Actor, paymentId: string, input: RefundPaymentDto) {
    await this.access.requireAdminPermission(actor!, 'admin.payments.refund');
    const payment = await this.prisma.payment.findUnique({ where: { id: paymentId } });
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== 'SUCCEEDED' && payment.status !== 'PARTIALLY_REFUNDED') {
      throw new ConflictException({ code: 'PAYMENT_NOT_REFUNDABLE', message: 'Only successful payments can be refunded', details: [] });
    }
    const alreadyRefunded = Number(payment.refundedAmount);
    const remaining = Number(payment.amount) - alreadyRefunded;
    const amount = input.amount ?? remaining;
    if (amount <= 0 || amount > remaining + 1e-9) {
      throw new ConflictException({ code: 'INVALID_REFUND_AMOUNT', message: 'Refund amount must be between 0 and the unrefunded balance', details: [] });
    }

    if (payment.provider === MANUAL_PROVIDER) {
      // Offline money has no provider to call: the record itself is the evidence.
      const result = await this.processing.recordRefund(payment, {
        provider: MANUAL_PROVIDER,
        providerReference: null,
        amount,
        status: 'SUCCEEDED',
        reason: input.reason ?? 'Offline refund',
        requestedById: actor!.userId,
        source: 'admin',
        actorId: actor!.userId,
      });
      return this.refundResponse(result);
    }

    const gateway = await this.gateways.resolveConfigured(payment.provider);
    if (!gateway.adapter.supportsRefunds) throw new ConflictException({ code: 'REFUNDS_UNSUPPORTED', message: 'That gateway does not support refunds', details: [] });
    const providerPaymentId = this.storedProviderTransactionId(payment);
    try {
      const outcome = await gateway.adapter.refund(
        { reference: payment.reference, providerReference: payment.providerReference, providerPaymentId, amount, currency: payment.currency, reason: input.reason ?? null },
        gateway.credentials,
        gateway.config,
      );
      const result = await this.processing.recordRefund(payment, {
        provider: payment.provider,
        providerReference: outcome.providerReference,
        amount,
        status: outcome.status,
        reason: input.reason ?? null,
        failureReason: outcome.failureReason,
        requestedById: actor!.userId,
        source: 'admin',
        actorId: actor!.userId,
      });
      if (outcome.status === 'FAILED') {
        throw new BadGatewayException({ code: 'GATEWAY_ERROR', message: outcome.failureReason ?? 'The gateway rejected the refund', details: [] });
      }
      return this.refundResponse(result);
    } catch (error) {
      if (error instanceof BadGatewayException || error instanceof ConflictException) throw error;
      const message = (error instanceof GatewayError ? error.message : 'The gateway could not process this refund').slice(0, 300);
      await this.audit.record({
        workspaceId: payment.workspaceId,
        actorId: actor!.userId,
        action: 'payment.refund.rejected',
        targetType: 'payment',
        targetId: payment.id,
        metadata: { provider: payment.provider, amount, message },
      });
      throw new BadGatewayException({ code: 'GATEWAY_ERROR', message, details: [] });
    }
  }

  // ---- Admin manual activation ---------------------------------------------------

  /**
   * The only path that activates a subscription without a gateway webhook. It requires
   * an administrator, a reason, an explicit confirmation, and either a payment
   * reference that survives provider verification or documented manual-payment
   * evidence whose amount and currency match the plan charge.
   */
  async activateSubscription(actor: Actor, subscriptionId: string, input: ActivateSubscriptionDto) {
    await this.access.requireAdminPermission(actor!, 'admin.subscriptions.activate');
    const subscription = await this.prisma.subscription.findUnique({
      where: { id: subscriptionId },
      include: { plan: { include: { features: true } }, workspace: { select: { id: true, name: true } } },
    });
    if (!subscription) throw new NotFoundException('Subscription not found');
    if (subscription.status !== 'PENDING') {
      throw new ConflictException({ code: 'SUBSCRIPTION_NOT_PENDING', message: 'Only pending subscriptions can be activated manually', details: [] });
    }
    const hasEvidence = Boolean(input.evidence);
    const hasReference = Boolean(input.paymentReference && input.paymentReference.trim().length > 0);
    if (input.confirm !== true) {
      throw new ConflictException({ code: 'CONFIRMATION_REQUIRED', message: 'Manual activation requires explicit confirmation', details: [] });
    }
    const reason = (input.reason ?? '').trim();
    if (reason.length < 10) {
      throw new ConflictException({ code: 'REASON_REQUIRED', message: 'Manual activation requires a reason of at least 10 characters', details: [] });
    }
    if (hasEvidence === hasReference) {
      throw new ConflictException({
        code: 'ACTIVATION_EVIDENCE_REQUIRED',
        message: 'Provide either a payment reference or manual payment evidence (exactly one)',
        details: [],
      });
    }

    const expectedAmount = expectedChargeAmount(subscription.plan, subscription.interval);
    const expectedCurrency = normalizeCurrency(subscription.plan.currency)!;
    let payment: Payment | null = null;

    if (hasReference) {
      payment = await this.prisma.payment.findUnique({ where: { reference: input.paymentReference!.trim() } });
      if (!payment) {
        throw new NotFoundException({ code: 'PAYMENT_REFERENCE_NOT_FOUND', message: 'No payment with that reference exists; use manual evidence instead', details: [] });
      }
      if (payment.subscriptionId !== subscription.id || payment.workspaceId !== subscription.workspaceId) {
        throw new ConflictException({ code: 'PAYMENT_REFERENCE_MISMATCH', message: 'That reference belongs to a different subscription', details: [] });
      }
      payment = await this.settleEvidencePayment(payment, actor);
    } else {
      const evidence = input.evidence!;
      const currency = normalizeCurrency(evidence.currency)!;
      if (currency !== expectedCurrency) {
        throw new ConflictException({ code: 'CURRENCY_MISMATCH', message: `Evidence currency must be ${expectedCurrency}`, details: [] });
      }
      if (!sameMoney(expectedAmount, evidence.amount, expectedCurrency)) {
        throw new ConflictException({ code: 'AMOUNT_MISMATCH', message: `Evidence amount must match the ${expectedCurrency} charge for this plan`, details: [] });
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      let evidencePayment: Payment;
      if (payment) {
        evidencePayment = await tx.payment.update({
          where: { id: payment.id },
          data: { verifiedAt: payment.verifiedAt ?? new Date(), verificationSource: payment.verificationSource ?? 'manual_evidence' },
        });
      } else {
        const evidence = input.evidence!;
        evidencePayment = await tx.payment.create({
          data: {
            workspaceId: subscription.workspaceId,
            subscriptionId: subscription.id,
            reference: newPaymentReference(),
            provider: MANUAL_PROVIDER,
            providerReference: evidence.reference?.trim() || null,
            amount: evidence.amount,
            currency: normalizeCurrency(evidence.currency)!,
            status: 'SUCCEEDED',
            paidAt: new Date(),
            verifiedAt: new Date(),
            verificationSource: 'manual_evidence',
            metadata: { evidence: { method: evidence.method, notes: evidence.notes ?? null, reference: evidence.reference ?? null }, reason, recordedBy: actor!.userId },
          },
        });
        await this.audit.record(
          {
            workspaceId: subscription.workspaceId,
            actorId: actor!.userId,
            action: 'payment.recorded',
            targetType: 'payment',
            targetId: evidencePayment.id,
            metadata: { reference: evidencePayment.reference, amount: evidence.amount, currency: evidence.currency, method: evidence.method, reason },
          },
          tx,
        );
      }

      const activated = await this.subscriptions.activateFromPayment(tx, subscription.id, {
        source: 'admin-manual',
        actorId: actor!.userId,
        paymentId: evidencePayment.id,
        metadata: {
          reason,
          evidence: payment ? { kind: 'payment_reference', reference: payment.reference, verificationSource: evidencePayment.verificationSource } : { kind: 'manual_evidence', method: input.evidence!.method, reference: input.evidence!.reference ?? null },
        },
      });
      if (activated.changed) {
        await this.notifications.emit({
          event: 'subscription.activated',
          workspaceId: subscription.workspaceId,
          variables: {
            plan_name: activated.subscription.plan.name,
            expiry_date: activated.subscription.currentPeriodEnd?.toISOString().slice(0, 10) ?? '',
          },
          actionUrl: '/billing',
          dedupeKey: `subscription.activated:${activated.subscription.id}:${activated.subscription.currentPeriodEnd?.toISOString() ?? 'start'}`,
          payload: { subscriptionId: activated.subscription.id, paymentId: evidencePayment.id },
          tx,
        });
      }
      await this.audit.record(
        {
          workspaceId: subscription.workspaceId,
          actorId: actor!.userId,
          action: 'subscription.manual_activation',
          targetType: 'subscription',
          targetId: subscription.id,
          metadata: {
            reason,
            confirmed: true,
            paymentId: evidencePayment.id,
            paymentReference: evidencePayment.reference,
            provider: evidencePayment.provider,
            amount: Number(evidencePayment.amount),
            currency: evidencePayment.currency,
            evidence: payment ? 'payment_reference' : 'manual_evidence',
          },
        },
        tx,
      );
      return { subscription: activated.subscription, payment: evidencePayment, changed: activated.changed };
    });

    if (!payment) {
      logPaymentOperation('payment.recorded', {
        userId: actor!.userId,
        workspaceId: result.payment.workspaceId,
        paymentId: result.payment.id,
        subscriptionId: result.payment.subscriptionId,
        transactionReference: result.payment.reference,
        provider: result.payment.provider,
        processingResult: result.payment.status,
      });
    }
    if (result.changed) {
      logPaymentOperation('subscription.activated', {
        userId: actor!.userId,
        workspaceId: result.subscription.workspaceId,
        paymentId: result.payment.id,
        subscriptionId: result.subscription.id,
        transactionReference: result.payment.reference,
        provider: result.payment.provider,
        processingResult: result.subscription.status,
      });
    }

    return {
      subscription: serializeSubscription(result.subscription),
      payment: serializePayment(result.payment),
      activated: result.changed,
    };
  }

  // ---- Internals -----------------------------------------------------------------

  /**
   * Accepts a payment reference as activation evidence only after the payment is
   * settled: a gateway payment that is still pending gets one trusted-endpoint
   * verification round trip, a failed/canceled payment is refused outright, and an
   * offline payment must already have been recorded as SUCCEEDED.
   */
  private async settleEvidencePayment(payment: Payment, actor: Actor): Promise<Payment> {
    if (payment.status === 'SUCCEEDED') return payment;
    if (payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') {
      throw new ConflictException({ code: 'PAYMENT_REFUNDED', message: 'That payment was refunded and cannot be used as evidence', details: [] });
    }
    if (payment.status === 'FAILED' || payment.status === 'CANCELED') {
      throw new ConflictException({ code: 'PAYMENT_NOT_SETTLED', message: 'That payment is recorded as failed or canceled and cannot activate a subscription', details: [] });
    }
    if (payment.provider === MANUAL_PROVIDER) {
      throw new ConflictException({ code: 'PAYMENT_NOT_SETTLED', message: 'That manual payment is not recorded as successful; record it as evidence first', details: [] });
    }
    // Still PENDING at the provider: one trusted verification round trip decides.
    const outcome = await this.runVerify(payment, actor!.userId);
    if (outcome.state === 'PENDING') {
      throw new ConflictException({ code: 'PAYMENT_NOT_VERIFIED', message: 'The provider has not confirmed that payment yet', details: [] });
    }
    if (outcome.state === 'REJECTED') {
      throw new ConflictException({ code: 'PAYMENT_VERIFICATION_REJECTED', message: outcome.message, details: [] });
    }
    return outcome.payment;
  }

  /** Public verification response: rejections surface as conflicts, never as success. */
  private async verifyPayment(payment: Payment, actorId: string) {
    const fields = {
      userId: actorId,
      workspaceId: payment.workspaceId,
      paymentId: payment.id,
      subscriptionId: payment.subscriptionId,
      transactionReference: payment.reference,
      provider: payment.provider,
    };
    logPaymentOperation('payment.verification_started', { ...fields, processingResult: 'STARTED' });
    if (SETTLED_STATUSES.includes(payment.status)) {
      logPaymentOperation(
        payment.status === 'SUCCEEDED' ? 'payment.verification_succeeded' : 'payment.verification_failed',
        { ...fields, processingResult: payment.status, diagnosticCode: 'ALREADY_SETTLED' },
      );
      return { state: 'SETTLED' as const, alreadyVerified: true, payment: serializePayment(payment) };
    }
    let verificationFailureLogged = false;
    try {
      const outcome = await this.runVerify(payment, actorId);
      if (outcome.state === 'REJECTED') {
        logPaymentOperation('payment.verification_failed', {
          ...fields,
          processingResult: 'REJECTED',
          diagnosticCode: 'PAYMENT_VERIFICATION_REJECTED',
        });
        verificationFailureLogged = true;
        throw new ConflictException({ code: 'PAYMENT_VERIFICATION_REJECTED', message: outcome.message, details: [] });
      }
      if (outcome.state === 'PENDING') {
        logPaymentOperation('payment.verification_pending', { ...fields, processingResult: 'PENDING' });
        return { state: 'PENDING' as const, payment: serializePayment(outcome.payment), message: outcome.message };
      }
      logPaymentOperation(
        outcome.payment.status === 'SUCCEEDED' ? 'payment.verification_succeeded' : 'payment.verification_failed',
        { ...fields, processingResult: outcome.payment.status },
      );
      return { state: 'SETTLED' as const, alreadyVerified: false, payment: serializePayment(outcome.payment), transition: outcome.transition ?? 'RECORDED' };
    } catch (error) {
      if (!verificationFailureLogged) {
        logPaymentOperation('payment.verification_failed', {
          ...fields,
          processingResult: 'UNAVAILABLE',
          diagnosticCode: error instanceof GatewayError ? error.code : 'VERIFICATION_ERROR',
        });
      }
      throw error;
    }
  }

  /**
   * Trusted-endpoint round trip: fetch, compare, then apply inside one transaction.
   * Returns raw rows — serialization happens at the public boundary.
   */
  private async runVerify(payment: Payment, actorId: string): Promise<VerifyOutcome> {
    if (payment.provider === MANUAL_PROVIDER) {
      throw new ConflictException({ code: 'GATEWAY_NOT_CONFIGURED', message: 'Manual payments are confirmed through their recorded evidence', details: [] });
    }
    const gateway = await this.gateways.resolveConfigured(payment.provider);
    let transaction: GatewayTransaction;
    try {
      transaction = await gateway.adapter.retrieve(payment.providerReference ?? payment.reference, gateway.credentials, gateway.config, {
        providerPaymentId: this.storedProviderTransactionId(payment),
      });
    } catch (error) {
      const message = (error instanceof GatewayError ? error.message : 'The gateway could not be reached').slice(0, 300);
      await this.audit.record({
        workspaceId: payment.workspaceId,
        actorId,
        action: 'payment.verification_unavailable',
        targetType: 'payment',
        targetId: payment.id,
        metadata: { provider: payment.provider, reference: payment.reference, message },
      });
      throw new BadGatewayException({ code: 'GATEWAY_ERROR', message, details: [] });
    }
    if (transaction.outcome === 'PENDING') {
      return { state: 'PENDING', payment, message: 'The gateway has not settled this transaction yet' };
    }
    try {
      const result = await this.processing.apply(payment, this.evidenceFromTransaction('verify_endpoint', transaction), { actorId });
      return { state: 'SETTLED', payment: result.payment, alreadyVerified: false, transition: result.transition };
    } catch (error) {
      if (error instanceof PaymentVerificationError) {
        await this.audit.record({
          workspaceId: payment.workspaceId,
          actorId,
          action: 'payment.verification_rejected',
          targetType: 'payment',
          targetId: payment.id,
          metadata: { code: error.code, message: error.message, reference: payment.reference, provider: payment.provider },
        });
        return { state: 'REJECTED', payment, message: error.message };
      }
      throw error;
    }
  }

  private evidenceFromTransaction(source: ProviderEvidence['source'], transaction: GatewayTransaction): ProviderEvidence {
    if (transaction.outcome === 'PENDING') {
      // Callers filter this first; belt-and-braces so a pending state can never be
      // turned into evidence by accident.
      throw new PaymentVerificationError('AMOUNT_UNREPORTED', 'A pending gateway state is not evidence of a settled payment');
    }
    return {
      source,
      outcome: transaction.outcome,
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

  private async providerSnapshot(payment: Payment) {
    try {
      const gateway = await this.gateways.resolveConfigured(payment.provider);
      const transaction = await gateway.adapter.retrieve(payment.providerReference ?? payment.reference, gateway.credentials, gateway.config, {
        providerPaymentId: this.storedProviderTransactionId(payment),
      });
      return {
        provider: gateway.adapter.key,
        outcome: transaction.outcome,
        amount: transaction.amount,
        currency: transaction.currency,
        paidAt: transaction.paidAt,
        channel: transaction.channel,
        providerReference: transaction.providerReference,
        providerPaymentId: transaction.providerPaymentId,
        fetchedAt: new Date(),
      };
    } catch (error) {
      const message = error instanceof GatewayError ? error.message : 'The gateway could not be reached';
      return { provider: payment.provider, error: message.slice(0, 300), fetchedAt: new Date() };
    }
  }

  private async buildCheckoutPreview(
    actor: Actor,
    workspaceId: string,
    planId: string,
    requestedInterval?: BillingInterval,
    couponCode?: string,
  ) {
    await this.access.requireWorkspacePermission(actor!, workspaceId, 'workspace.billing');
    const plan = await this.prisma.subscriptionPlan.findUnique({
      where: { id: planId },
      include: { features: true },
    });
    if (!plan || !plan.isActive) throw new NotFoundException('Plan is not available for purchase');
    const interval = requestedInterval ?? plan.interval;
    const baseAmount = expectedChargeAmount(plan, interval);

    let coupon: { id: string; code: string } | null = null;
    let discountAmount = 0;
    if (couponCode?.trim()) {
      const code = couponCode.trim().toUpperCase();
      const found = await this.prisma.coupon.findUnique({ where: { code } });
      const now = new Date();
      if (
        !found ||
        !found.isActive ||
        (found.startsAt !== null && found.startsAt > now) ||
        (found.expiresAt !== null && found.expiresAt <= now) ||
        (found.maxRedemptions !== null && found.redemptionCount >= found.maxRedemptions)
      ) {
        throw new ConflictException({ code: 'COUPON_INVALID', message: 'This coupon is invalid or no longer available', details: [] });
      }
      const redeemed = await this.prisma.couponRedemption.findUnique({
        where: { couponId_workspaceId: { couponId: found.id, workspaceId } },
        select: { id: true },
      });
      if (redeemed) throw new ConflictException({ code: 'COUPON_ALREADY_REDEEMED', message: 'This workspace has already used that coupon', details: [] });
      if (found.type === CouponType.FIXED_AMOUNT && found.currency?.toUpperCase() !== plan.currency.toUpperCase()) {
        throw new ConflictException({ code: 'COUPON_CURRENCY_MISMATCH', message: 'This coupon is not valid for the plan currency', details: [] });
      }
      discountAmount = found.type === CouponType.PERCENTAGE
        ? fromMinorUnits(Math.round(toMinorUnits(baseAmount * Number(found.percentOff) / 100, plan.currency)), plan.currency)
        : Math.min(baseAmount, Number(found.amountOff));
      discountAmount = fromMinorUnits(toMinorUnits(discountAmount, plan.currency), plan.currency);
      coupon = { id: found.id, code: found.code };
    }

    const current = await this.prisma.subscription.findFirst({
      where: { workspaceId },
      include: { plan: { include: { features: true } } },
      orderBy: { createdAt: 'desc' },
    });
    const status = current ? effectiveStatus(current) : null;
    const samePendingPlan = Boolean(
      current &&
      status === 'PENDING' &&
      current.planId === plan.id &&
      current.interval === interval,
    );
    const eligible = !status
      || !PAYABLE_STATUSES.includes(status)
      || samePendingPlan
      || ['TRIALING', 'ACTIVE', 'PAST_DUE'].includes(status);
    const methods = await this.gateways.checkoutMethods(plan.currency);

    return {
      plan: serializePlan(plan),
      interval,
      baseAmount,
      discountAmount,
      totalAmount: Math.max(0, fromMinorUnits(toMinorUnits(baseAmount - discountAmount, plan.currency), plan.currency)),
      currency: plan.currency,
      coupon,
      methods,
      eligible,
      eligibilityMessage: eligible ? null : 'This workspace already has an active or pending subscription.',
      currentSubscription: current && status && PAYABLE_STATUSES.includes(status)
        ? {
            provider: current.paymentProvider ?? current.provider ?? null,
            autoRenew: current.autoRenew,
            status,
            currentPeriodEnd: current.currentPeriodEnd,
          }
        : null,
    };
  }

  private async getOrCreateCheckoutSubscription(
    actor: NonNullable<Actor>,
    workspaceId: string,
    planId: string,
    interval: BillingInterval,
    provider: string,
    autoRenew: boolean,
  ): Promise<SubscriptionWithPlan> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const plan = await tx.subscriptionPlan.findFirst({
          where: { id: planId, isActive: true },
          include: { features: true },
        });
        if (!plan) throw new NotFoundException('Plan is not available for purchase');

        const current = await tx.subscription.findFirst({
          where: { workspaceId },
          include: { plan: { include: { features: true } } },
          orderBy: { createdAt: 'desc' },
        });
        const status = current ? effectiveStatus(current) : null;
        if (current && status && PAYABLE_STATUSES.includes(status)) {
          if (status === 'PENDING' && current.planId === planId && current.interval === interval) {
            const pendingPayment = await tx.payment.findFirst({
              where: { workspaceId, subscriptionId: current.id, status: 'PENDING' },
              select: { provider: true },
            });
            if (pendingPayment && pendingPayment.provider !== provider) {
              throw new ConflictException('A payment attempt is already pending with another provider');
            }
            return current;
          }
            if (['TRIALING', 'ACTIVE', 'PAST_DUE'].includes(status)) return current;
            throw new ConflictException('This workspace already has an active or pending subscription');
        }

        const subscription = await tx.subscription.create({
          data: {
            workspaceId,
            planId,
            status: 'PENDING',
            interval,
            provider,
            paymentProvider: provider,
            autoRenew,
            renewalStatus: autoRenew ? 'PENDING_AUTHORIZATION' : 'DISABLED',
          },
          include: { plan: { include: { features: true } } },
        });
        await tx.subscriptionEvent.create({
          data: {
            workspaceId,
            subscriptionId: subscription.id,
            type: 'CREATED',
            source: 'workspace',
            description: `Checkout started for ${plan.name}`,
            metadata: { interval, provider, autoRenew },
          },
        });
        await this.audit.record({
          workspaceId,
          actorId: actor.userId,
          action: 'subscription.checkout_started',
          targetType: 'subscription',
          targetId: subscription.id,
          metadata: { plan: plan.key, interval, provider, autoRenew },
        }, tx);
        return subscription;
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') {
        throw new ConflictException('A subscription checkout is already being created for this workspace');
      }
      throw error;
    }
  }

  private async resolvePayableSubscription(workspaceId: string, subscriptionId?: string) {
    const subscription = subscriptionId
      ? await this.prisma.subscription.findFirst({ where: { id: subscriptionId, workspaceId }, include: { plan: { include: { features: true } } } })
      : await this.prisma.subscription.findFirst({ where: { workspaceId }, include: { plan: { include: { features: true } } }, orderBy: { createdAt: 'desc' } });
    if (!subscription) throw new NotFoundException('No subscription found for this workspace');
    const status = effectiveStatus(subscription);
    if (!PAYABLE_STATUSES.includes(status)) {
      throw new ConflictException({ code: 'SUBSCRIPTION_NOT_PAYABLE', message: `A subscription in status ${status.toLowerCase()} cannot be paid`, details: [] });
    }
    return subscription;
  }

  private assertGatewayCurrency(config: Record<string, string>, currency: string): void {
    const configured = config.currencies ?? config.currency;
    if (!configured) return;
    const accepted = configured.split(',').map((entry) => entry.trim().toUpperCase()).filter(Boolean);
    if (accepted.length > 0 && !accepted.includes(currency.toUpperCase())) {
      throw new ConflictException({ code: 'CURRENCY_NOT_SUPPORTED', message: `That gateway does not accept ${currency.toUpperCase()}`, details: [] });
    }
  }

  private async createPayment(input: {
    workspaceId: string;
    subscriptionId: string;
    reference: string;
    provider: string;
    amount: number;
    currency: string;
    customerEmail: string;
    idempotencyKey: string | null;
    metadata: Prisma.InputJsonValue;
  }): Promise<{ payment: Payment; reused: boolean }> {
    const data: Prisma.PaymentUncheckedCreateInput = {
      workspaceId: input.workspaceId,
      subscriptionId: input.subscriptionId,
      reference: input.reference,
      provider: input.provider,
      amount: input.amount,
      currency: input.currency.toUpperCase(),
      status: 'PENDING',
      customerEmail: input.customerEmail,
      idempotencyKey: input.idempotencyKey,
      metadata: input.metadata,
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.workspaceId} || ':' || ${input.subscriptionId}, 0))`;
        if (input.idempotencyKey) {
          const existing = await tx.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
          if (existing && existing.workspaceId === input.workspaceId) {
            this.assertSameCheckoutRequest(existing, input);
            return { payment: existing, reused: true };
          }
        }
        const pending = await tx.payment.findFirst({
          where: { workspaceId: input.workspaceId, subscriptionId: input.subscriptionId, status: 'PENDING' },
          orderBy: { createdAt: 'desc' },
        });
        if (pending) {
          this.assertSameCheckoutRequest(pending, input);
          if (pending.checkoutUrl) return { payment: pending, reused: true };
          throw new ConflictException({ code: 'PAYMENT_ALREADY_PENDING', message: 'A payment attempt is already pending for this subscription', details: [] });
        }
        return { payment: await tx.payment.create({ data }), reused: false };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // A concurrent request won the same idempotency key: replay its payment. Anything
      // else (a reference collision, ...) keeps the original error.
      if (isUniqueViolation(error) && input.idempotencyKey) {
        const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
        if (existing && existing.workspaceId === input.workspaceId) {
          this.assertSameCheckoutRequest(existing, input);
          return { payment: existing, reused: true };
        }
      }
      if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') {
        throw new ConflictException('A payment attempt is already being created for this subscription');
      }
      throw error;
    }
  }

  private assertSameCheckoutRequest(
    payment: Payment,
    request: { subscriptionId: string; provider: string; amount: number; currency: string; metadata: Prisma.InputJsonValue },
  ): void {
    const storedMetadata = (payment.metadata ?? {}) as Prisma.JsonObject;
    const requestedMetadata = request.metadata as Prisma.JsonObject;
    const checkoutKeys = ['checkoutPurchase', 'gateway', 'planId', 'planKey', 'interval', 'autoRenew', 'couponId'];
    const metadataMatches = checkoutKeys.every((key) => JSON.stringify(storedMetadata[key] ?? null) === JSON.stringify(requestedMetadata[key] ?? null));
    if (
      payment.subscriptionId !== request.subscriptionId
      || payment.provider !== request.provider
      || payment.currency.toUpperCase() !== request.currency.toUpperCase()
      || !sameMoney(Number(payment.amount), request.amount, request.currency)
      || !metadataMatches
    ) {
      throw new ConflictException('The idempotency key or pending payment belongs to a different checkout request');
    }
  }

  private checkoutResponse(payment: Payment, idempotent: boolean) {
    return {
      payment: serializePayment(payment),
      checkoutUrl: payment.checkoutUrl,
      gateway: payment.provider,
      idempotent,
      // Explicit contract for the frontend: the redirect is a pointer, not proof.
      nextStep: `After the checkout redirect, call POST /workspaces/${payment.workspaceId}/payments/${payment.id}/verify to settle this payment server-side.`,
    };
  }

  private callbackUrl(workspaceId: string, paymentId: string): string {
    const callback = new URL('/checkout/complete', this.config.getOrThrow<string>('APP_BASE_URL'));
    callback.searchParams.set('workspaceId', workspaceId);
    callback.searchParams.set('paymentId', paymentId);
    return callback.toString();
  }

  private storedProviderTransactionId(payment: Payment): string | null {
    const metadata = payment.metadata as Prisma.JsonObject | null;
    const value = metadata?.providerTransactionId;
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  private refundResponse(result: { refundId: string; payment: Payment; subscription: SubscriptionWithPlanAndFeatures | null; suspended: boolean }) {
    return {
      refundId: result.refundId,
      payment: serializePayment(result.payment),
      subscription: result.subscription ? serializeSubscription(result.subscription) : null,
      suspended: result.suspended,
    };
  }
}
