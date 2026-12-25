import type { Prisma } from '@prisma/client';

const MAX_DEPTH = 8;
const MAX_STRING_LENGTH = 2000;
const MAX_ARRAY_ITEMS = 100;
const MAX_OBJECT_KEYS = 100;
const REDACTED = '[REDACTED]';

// These names describe field lists, not their values; the arrays themselves are safe
// when they only contain short identifier-shaped names.
const SAFE_METADATA_KEYS = new Set([
  'tokenrotated',
  'tokenexpiresat',
  'credentialkeys',
  'configkeys',
]);

function isKeyNameArray(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  return normalized === 'credentialkeys' || normalized === 'configkeys';
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase();
  if (!normalized) return false;
  if (SAFE_METADATA_KEYS.has(normalized)) return false;
  if (isKeyNameArray(key)) return false;
  if (
    normalized.includes('password') ||
    normalized.includes('passwd') ||
    normalized.includes('passphrase') ||
    normalized.includes('secret') ||
    normalized.includes('token') ||
    normalized.includes('apikey') ||
    normalized.includes('privatekey') ||
    normalized.includes('signingkey') ||
    normalized.includes('encryptionkey') ||
    normalized.includes('authorization') ||
    normalized.includes('cookie') ||
    normalized.includes('credential') ||
    normalized.includes('accesskey') ||
    normalized.includes('connectionstring') ||
    normalized.includes('databaseurl') ||
    normalized.includes('redisurl') ||
    normalized.includes('ciphertext') ||
    normalized.includes('encrypted') ||
    normalized.includes('sessionid') ||
    normalized.includes('creditcard') ||
    normalized.includes('bankaccount') ||
    normalized.includes('securitycode') ||
    normalized === 'dsn' ||
    normalized === 'cvv' ||
    normalized === 'cvc' ||
    normalized === 'pin' ||
    normalized === 'pan' ||
    normalized === 'iban' ||
    normalized === 'cardnumber'
  ) {
    return true;
  }
  return false;
}

function sanitizeString(value: string): string {
  let output = value
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
    .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, `Basic ${REDACTED}`)
    .replace(/\b(sk|rk)_(live|test)_[A-Za-z0-9]+/gi, REDACTED)
    .replace(/\bwhsec_[A-Za-z0-9]+/gi, REDACTED)
    .replace(/\bFLWSECK[-_][A-Za-z0-9_-]+/gi, REDACTED)
    .replace(/\b(xox[baprs])-[A-Za-z0-9-]+/gi, REDACTED)
    .replace(/\bgh[pousr]_[A-Za-z0-9]+/gi, REDACTED)
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, REDACTED)
    .replace(/("?(?:password|passwd|passphrase|secret|token|apiKey|privateKey|authorization|cookie|credential|credentials|ciphertext)"?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi, `$1${REDACTED}`)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, `$1${REDACTED}@`);
  if (output.length > MAX_STRING_LENGTH) output = `${output.slice(0, MAX_STRING_LENGTH)}…`;
  return output;
}

function sanitizeValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return sanitizeString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= MAX_DEPTH) return REDACTED;
  if (value instanceof Date) return value.toISOString();

  if (Array.isArray(value)) {
    if (seen.has(value)) return REDACTED;
    seen.add(value);
    const output = value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeValue(item, depth + 1, seen))
      .filter((item): item is Exclude<typeof item, undefined> => item !== undefined);
    seen.delete(value);
    return output;
  }

  if (typeof value === 'object') {
    const object = value as Record<string, unknown>;
    if (seen.has(object)) return REDACTED;
    seen.add(object);
    const output: Record<string, unknown> = {};
    let count = 0;
    for (const [key, raw] of Object.entries(object)) {
      if (count >= MAX_OBJECT_KEYS) break;
      if (raw === undefined) continue;
      if (isSensitiveKey(key)) {
        output[key] = REDACTED;
        count += 1;
        continue;
      }
      if (isKeyNameArray(key) && Array.isArray(raw)) {
        output[key] = raw
          .slice(0, 100)
          .filter((item): item is string => typeof item === 'string')
          .map((item) => sanitizeString(item).slice(0, 120));
        count += 1;
        continue;
      }
      const sanitized = sanitizeValue(raw, depth + 1, seen);
      if (sanitized !== undefined) {
        output[key] = sanitized;
        count += 1;
      }
    }
    seen.delete(object);
    return output;
  }

  return undefined;
}

/**
 * Produces a bounded, JSON-safe metadata object for AuditLog. Secret-looking keys and
 * common credential patterns are redacted before the value can be persisted.
 */
export function sanitizeAuditMetadata(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined || value === null) return undefined;
  const sanitized = sanitizeValue(value, 0, new WeakSet<object>());
  if (sanitized === undefined || sanitized === null) return undefined;
  if (typeof sanitized !== 'object') return sanitized as Prisma.InputJsonValue;
  return sanitized as Prisma.InputJsonValue;
}
