import { Logger } from '@nestjs/common';
import { sanitizeAuditMetadata } from '../audit/audit-metadata';

export interface PaymentOperationFields {
  userId?: string | null;
  workspaceId?: string | null;
  paymentId?: string | null;
  subscriptionId?: string | null;
  transactionReference?: string | null;
  provider?: string | null;
  processingResult: string;
  diagnosticCode?: string | null;
}

const logger = new Logger('PAYMENT_OPERATIONS');

export function createPaymentOperationLogEntry(
  eventType: string,
  fields: PaymentOperationFields,
  timestamp: Date = new Date(),
) {
  return sanitizeAuditMetadata({
    userId: fields.userId ?? null,
    workspaceId: fields.workspaceId ?? null,
    paymentId: fields.paymentId ?? null,
    subscriptionId: fields.subscriptionId ?? null,
    transactionReference: fields.transactionReference ?? null,
    provider: fields.provider ?? null,
    eventType,
    timestamp: timestamp.toISOString(),
    processingResult: fields.processingResult,
    diagnosticCode: fields.diagnosticCode && /^[A-Z0-9_]{1,80}$/.test(fields.diagnosticCode)
      ? fields.diagnosticCode
      : null,
  });
}

export function logPaymentOperation(eventType: string, fields: PaymentOperationFields): void {
  logger.log(JSON.stringify(createPaymentOperationLogEntry(eventType, fields)));
}
