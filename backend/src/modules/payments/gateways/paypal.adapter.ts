import { GatewayError, type GatewayConfig, type GatewayCredentials, type GatewayRefundRequest, type GatewayRefundResult, type GatewayTransaction, type GatewayWebhookEvent, type InitializePaymentRequest, type InitializePaymentResponse, type PaymentGatewayAdapter } from '../gateway.types';
import { asDate, asNumber, asRecord, asString, bodyDigest, dig, gatewayError, gatewayFetch, headerValue, minorUnitDigits, normalizeCurrency, toMinorUnits } from '../gateway.util';

type PayPalToken = { accessToken: string };

export class PayPalAdapter implements PaymentGatewayAdapter {
  readonly key = 'paypal' as const;
  readonly displayName = 'PayPal';
  readonly supportsRefunds = true;
  readonly supportsRecurringCharges = false;
  readonly requiredCredentials = ['clientId', 'clientSecret', 'webhookId'] as const;
  readonly requiredConfig = ['environment', 'currency'] as const;
  readonly defaultConfig: GatewayConfig = { environment: 'live', currency: 'USD' };

  async initialize(request: InitializePaymentRequest, credentials: GatewayCredentials, config: GatewayConfig): Promise<InitializePaymentResponse> {
    const token = await this.accessToken(credentials, config);
    const { status, json } = await gatewayFetch({
      method: 'POST',
      url: `${this.baseUrl(config)}/v2/checkout/orders`,
      headers: { Authorization: `Bearer ${token.accessToken}` },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          reference_id: request.reference,
          custom_id: request.reference,
          description: request.description.slice(0, 127),
          amount: {
            currency_code: request.currency.toUpperCase(),
            value: this.amountText(request.amount, request.currency),
          },
        }],
        application_context: {
          return_url: request.callbackUrl,
          cancel_url: this.withQuery(request.callbackUrl, 'payment_status', 'canceled'),
          user_action: 'PAY_NOW',
        },
      }),
    });
    if (status < 200 || status >= 300) throw gatewayError(status, json, 'PayPal rejected the payment initialization');

    const order = asRecord(json);
    const orderId = asString(order?.id);
    const links = Array.isArray(order?.links) ? order.links : [];
    const approval = links.map(asRecord).find((link) => asString(link?.rel) === 'payer-action' || asString(link?.rel) === 'approve');
    const checkoutUrl = asString(approval?.href);
    if (!orderId || !checkoutUrl) throw new GatewayError('BAD_RESPONSE', 'PayPal did not return an approval URL');
    return { checkoutUrl, providerReference: orderId };
  }

  async chargeRecurring(): Promise<never> {
    throw new GatewayError('UNSUPPORTED', 'This PayPal checkout does not establish a billing agreement; renew manually');
  }

  async retrieve(reference: string, credentials: GatewayCredentials, config: GatewayConfig): Promise<GatewayTransaction> {
    const token = await this.accessToken(credentials, config);
    const order = await this.order(reference, token.accessToken, config);
    const status = asString(order.status)?.toUpperCase() ?? '';
    let settledOrder = order;

    if (status === 'APPROVED') {
      const captured = await gatewayFetch({
        method: 'POST',
        url: `${this.baseUrl(config)}/v2/checkout/orders/${encodeURIComponent(reference)}/capture`,
        headers: { Authorization: `Bearer ${token.accessToken}` },
        body: '{}',
      });
      if (captured.status < 200 || captured.status >= 300) {
        throw gatewayError(captured.status, captured.json, 'PayPal could not capture the approved payment');
      }
      const captureOrder = asRecord(captured.json);
      if (captureOrder) settledOrder = captureOrder;
    }

    const purchaseUnits = Array.isArray(settledOrder.purchase_units) ? settledOrder.purchase_units : [];
    const unit = asRecord(purchaseUnits[0]);
    const captures = Array.isArray(dig(unit, 'payments', 'captures')) ? dig(unit, 'payments', 'captures') as unknown[] : [];
    const capture = asRecord(captures[0]);
    const amountRecord = asRecord(capture?.amount) ?? asRecord(unit?.amount);
    const currency = normalizeCurrency(asString(amountRecord?.currency_code));
    const amount = asNumber(amountRecord?.value);
    const captureStatus = asString(capture?.status)?.toUpperCase();
    const finalStatus = asString(settledOrder.status)?.toUpperCase() ?? status;

    return {
      outcome: captureStatus === 'COMPLETED' || finalStatus === 'COMPLETED'
        ? 'SUCCEEDED'
        : finalStatus === 'VOIDED'
          ? 'CANCELED'
          : finalStatus === 'CREATED' || finalStatus === 'APPROVED' || finalStatus === 'PAYER_ACTION_REQUIRED'
            ? 'PENDING'
            : 'FAILED',
      providerPaymentId: asString(capture?.id) ?? asString(settledOrder.id),
      providerReference: asString(settledOrder.id),
      reference: asString(unit?.custom_id) ?? asString(unit?.reference_id),
      amount,
      currency,
      paidAt: asDate(capture?.create_time) ?? asDate(settledOrder.create_time),
      channel: 'paypal',
      customerEmail: asString(dig(settledOrder, 'payer', 'email_address')),
      providerCustomerReference: null,
      providerAuthorizationReference: null,
      authorizationReusable: false,
      failureReason: finalStatus === 'VOIDED' ? 'PayPal order was voided' : null,
      raw: settledOrder,
    };
  }

  async refund(request: GatewayRefundRequest, credentials: GatewayCredentials, config: GatewayConfig): Promise<GatewayRefundResult> {
    if (!request.providerPaymentId) throw new GatewayError('UNSUPPORTED', 'PayPal refunds require the captured payment id');
    const token = await this.accessToken(credentials, config);
    const { status, json } = await gatewayFetch({
      method: 'POST',
      url: `${this.baseUrl(config)}/v2/payments/captures/${encodeURIComponent(request.providerPaymentId)}/refund`,
      headers: { Authorization: `Bearer ${token.accessToken}` },
      body: JSON.stringify({
        amount: {
          currency_code: request.currency.toUpperCase(),
          value: this.amountText(request.amount, request.currency),
        },
        ...(request.reason ? { note_to_payer: request.reason.slice(0, 255) } : {}),
      }),
    });
    if (status < 200 || status >= 300) throw gatewayError(status, json, 'PayPal rejected the refund');
    const refund = asRecord(json);
    const refundStatus = asString(refund?.status)?.toUpperCase();
    const refundAmount = asRecord(refund?.amount);
    return {
      providerReference: asString(refund?.id),
      amount: asNumber(refundAmount?.value) ?? request.amount,
      status: refundStatus === 'COMPLETED' ? 'SUCCEEDED' : refundStatus === 'FAILED' || refundStatus === 'CANCELLED' ? 'FAILED' : 'PENDING',
      failureReason: refundStatus === 'FAILED' || refundStatus === 'CANCELLED' ? asString(refund?.status_details) ?? 'PayPal refund failed' : null,
      raw: json,
    };
  }

  async verifyWebhookSignature(
    rawBody: Buffer,
    headers: Record<string, string | string[] | undefined>,
    credentials: GatewayCredentials,
    config: GatewayConfig,
  ): Promise<boolean> {
    if (!credentials.webhookId) return false;
    const requiredHeaders = {
      auth_algo: headerValue(headers, 'paypal-auth-algo'),
      cert_url: headerValue(headers, 'paypal-cert-url'),
      transmission_id: headerValue(headers, 'paypal-transmission-id'),
      transmission_sig: headerValue(headers, 'paypal-transmission-sig'),
      transmission_time: headerValue(headers, 'paypal-transmission-time'),
    };
    if (Object.values(requiredHeaders).some((value) => !value)) return false;
    const token = await this.accessToken(credentials, config);
    let webhookEvent: unknown;
    try {
      webhookEvent = JSON.parse(rawBody.toString('utf8'));
    } catch {
      return false;
    }
    const { status, json } = await gatewayFetch({
      method: 'POST',
      url: `${this.baseUrl(config)}/v1/notifications/verify-webhook-signature`,
      headers: { Authorization: `Bearer ${token.accessToken}` },
      body: JSON.stringify({ ...requiredHeaders, webhook_id: credentials.webhookId, webhook_event: webhookEvent }),
    });
    if (status < 200 || status >= 300) throw gatewayError(status, json, 'PayPal could not verify the webhook signature');
    return asString(dig(json, 'verification_status')) === 'SUCCESS';
  }

  parseWebhook(rawBody: Buffer): GatewayWebhookEvent {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new GatewayError('BAD_RESPONSE', 'PayPal webhook body is not valid JSON');
    }
    const envelope = asRecord(parsed);
    const resource = asRecord(envelope?.resource);
    const type = asString(envelope?.event_type) ?? 'unknown';
    const related = asRecord(dig(resource, 'supplementary_data', 'related_ids'));
    const eventId = asString(envelope?.id) ?? bodyDigest(rawBody);
    const amount = asRecord(resource?.amount);
    const currency = normalizeCurrency(asString(amount?.currency_code));
    const kind: GatewayWebhookEvent['kind'] = type.startsWith('PAYMENT.CAPTURE.REFUNDED')
      ? 'REFUND'
      : type.startsWith('PAYMENT.CAPTURE.') || type === 'CHECKOUT.ORDER.APPROVED'
        ? 'PAYMENT'
        : 'OTHER';
    const outcome: GatewayWebhookEvent['outcome'] = type === 'PAYMENT.CAPTURE.COMPLETED'
      ? 'SUCCEEDED'
      : type === 'PAYMENT.CAPTURE.DENIED'
        ? 'FAILED'
        : type === 'CHECKOUT.ORDER.VOIDED'
          ? 'CANCELED'
          : null;
    return {
      eventId,
      type,
      kind,
      outcome,
      reference: asString(resource?.custom_id) ?? asString(resource?.reference_id),
      providerReference: asString(related?.order_id) ?? (type.startsWith('CHECKOUT.ORDER.') ? asString(resource?.id) : null),
      providerPaymentId: asString(resource?.id),
      amount: asNumber(amount?.value),
      currency,
      customerEmail: asString(dig(resource, 'payer', 'email_address')),
      providerCustomerReference: null,
      providerAuthorizationReference: null,
      authorizationReusable: false,
      metadata: {},
      raw: parsed,
    };
  }

  async ping(credentials: GatewayCredentials, config: GatewayConfig): Promise<void> {
    await this.accessToken(credentials, config);
  }

  private async accessToken(credentials: GatewayCredentials, config: GatewayConfig): Promise<PayPalToken> {
    const clientId = credentials.clientId;
    const clientSecret = credentials.clientSecret;
    if (!clientId || !clientSecret) throw new GatewayError('NOT_CONFIGURED', 'PayPal client credentials are missing');
    const { status, json } = await gatewayFetch({
      method: 'POST',
      url: `${this.baseUrl(config)}/v1/oauth2/token`,
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    if (status < 200 || status >= 300) throw gatewayError(status, json, 'PayPal authentication failed');
    const accessToken = asString(dig(json, 'access_token'));
    if (!accessToken) throw new GatewayError('BAD_RESPONSE', 'PayPal did not return an access token');
    return { accessToken };
  }

  private async order(orderId: string, accessToken: string, config: GatewayConfig): Promise<Record<string, unknown>> {
    const { status, json } = await gatewayFetch({
      url: `${this.baseUrl(config)}/v2/checkout/orders/${encodeURIComponent(orderId)}`,
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (status === 404) throw new GatewayError('NOT_FOUND', 'PayPal has no order with that reference', 404);
    if (status < 200 || status >= 300) throw gatewayError(status, json, 'PayPal could not verify the order');
    const record = asRecord(json);
    if (!record) throw new GatewayError('BAD_RESPONSE', 'PayPal returned an empty order response');
    return record;
  }

  private baseUrl(config: GatewayConfig): string {
    return config.environment === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com';
  }

  private amountText(amount: number, currency: string): string {
    const digits = minorUnitDigits(currency);
    const rounded = toMinorUnits(amount, currency) / 10 ** digits;
    return digits === 0 ? String(rounded) : rounded.toFixed(digits);
  }

  private withQuery(url: string, key: string, value: string): string {
    const result = new URL(url);
    result.searchParams.set(key, value);
    return result.toString();
  }
}
