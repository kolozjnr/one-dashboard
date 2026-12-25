import { Injectable, Optional } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { RequestContextService, normalizeIpAddress } from '../../common/request-context.service';
import { sanitizeAuditMetadata } from './audit-metadata';

export interface AuditEntry {
  action: string;
  targetType: string;
  targetId?: string | null;
  workspaceId?: string | null;
  actorId?: string | null;
  metadata?: Prisma.InputJsonValue;
  /** Optional overrides for non-HTTP jobs; HTTP calls inherit the request context. */
  requestId?: string | null;
  ipAddress?: string | null;
}

// Central audit log writer. All important permission, role, subscription and platform
// changes must go through record() so they land in AuditLog with consistent naming.
@Injectable()
export class AuditService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly requestContext?: RequestContextService,
  ) {}

  // Pass the surrounding transaction client to keep the audit row atomic with the
  // change it describes; otherwise it is written immediately.
  async record(entry: AuditEntry, client?: Prisma.TransactionClient): Promise<void> {
    const db = client ?? this.prisma;
    const context = this.requestContext?.get();
    const requestId = normalizeRequestId(entry.requestId ?? context?.requestId);
    const ipAddress = normalizeIpAddress(entry.ipAddress ?? context?.ipAddress);
    const metadata = sanitizeAuditMetadata(entry.metadata);
    await db.auditLog.create({
      data: {
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId ?? null,
        workspaceId: entry.workspaceId ?? null,
        actorId: entry.actorId ?? null,
        requestId,
        ipAddress,
        ...(metadata !== undefined ? { metadata } : {}),
      },
    });
  }
}

function normalizeRequestId(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 64);
}
