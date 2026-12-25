import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';

export interface RequestContext {
  requestId: string;
  ipAddress: string | null;
}

/**
 * Carries request-scoped correlation data through async service calls so audit
 * entries written deep inside business logic inherit the same request id and
 * originating IP address as the HTTP response.
 */
@Injectable()
export class RequestContextService {
  private readonly storage = new AsyncLocalStorage<RequestContext>();

  run<T>(context: RequestContext, callback: () => T): T {
    return this.storage.run(context, callback);
  }

  get(): RequestContext | undefined {
    return this.storage.getStore();
  }
}

/** Normalizes an IP address to a compact, safe audit value. */
export function normalizeIpAddress(value: string | null | undefined): string | null {
  const raw = value?.split(',')[0]?.trim();
  if (!raw) return null;
  const normalized = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  if (normalized.length === 0 || normalized.length > 64) return null;
  return /^[0-9a-fA-F:.]+$/.test(normalized) ? normalized : null;
}
