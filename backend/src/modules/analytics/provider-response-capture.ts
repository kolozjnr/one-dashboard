import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Selective, sanitized capture of provider responses.
 *
 * Raw responses are useful for debugging a bad normalization and for
 * reprocessing a period without calling the provider again. They are also a
 * liability: every token, authorization header and cookie must be removed
 * before the payload reaches storage. This module is deliberately pure (no
 * Nest, no Prisma) so the HTTP clients can call it without creating a cycle.
 *
 * Capture is opt-in per operation (the insights sync wraps its provider calls
 * in `captureProviderResponses`). The policy decides *which* calls are stored:
 *
 *  - `errors`  (default) — only failed calls, where debugging matters most;
 *  - `sampled` — errors plus a deterministic sample of successful calls;
 *  - `all`     — every call in the capture window (never enable in production
 *                for long periods: payload volume grows quickly);
 *  - `off`     — nothing.
 *
 * Set `ANALYTICS_RAW_CAPTURE` to `errors` | `sampled` | `all` | `off` to
 * change the deployment default. A capture context can override it per sync.
 */

export type ProviderCaptureMode = 'off' | 'errors' | 'sampled' | 'all';

export interface ProviderCaptureContext {
  workspaceId: string;
  accountId?: string | null;
  providerKey: string;
  product?: string | null;
  /** Defaults to ANALYTICS_RAW_CAPTURE or `errors`. */
  mode?: ProviderCaptureMode;
  /** Used for `sampled`; 0..1, defaults to 0.1 (10%). */
  sampleRate?: number;
  /** Hard cap per capture window, defaults to 25. */
  maxEntries?: number;
  /** Original observation/retrieval time. Defaults to the capture time. */
  retrievedAt?: Date;
}

export interface ProviderResponseInput {
  method: string;
  url: string;
  status?: number | null;
  durationMs?: number | null;
  body?: unknown;
  errorKind?: string | null;
}

export interface CapturedProviderResponse {
  workspaceId: string;
  accountId: string | null;
  providerKey: string;
  product: string | null;
  method: string;
  endpoint: string;
  httpStatus: number | null;
  durationMs: number | null;
  errorKind: string | null;
  payload: unknown;
  payloadSize: number;
  truncated: boolean;
  collectedAt: Date;
}

interface CaptureBuffer {
  context: ProviderCaptureContext;
  entries: CapturedProviderResponse[];
}

const storage = new AsyncLocalStorage<CaptureBuffer>();

const MAX_PAYLOAD_BYTES = 64_000;
const MAX_DEPTH = 8;
const MAX_ARRAY_ITEMS = 50;
const MAX_STRING_LENGTH = 4_000;

const SENSITIVE_KEY = /^(?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|client[_-]?key|app[_-]?secret|authorization|cookie|set[_-]?cookie|password|passwd|secret|token|credentials?|api[_-]?key|apikey|code[_-]?verifier|auth[_-]?code|session|signature)$/i;

/** Redacts secret-looking material from free text before it is stored/logged. */
export function redactSensitiveText(text: string): string {
  return text
    .replace(
      /([?&](?:access_token|refresh_token|id_token|client_secret|client_key|app_secret|code|code_verifier|auth_code|state|sig|signature)=)[^&\s]+/gi,
      '$1[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(?:EAA|EAAC|IGQV|AAA)[A-Za-z0-9._-]{8,}\b/g, '[redacted]')
    .slice(0, 8_000);
}

function isSensitiveKey(key: string): boolean {
  if (SENSITIVE_KEY.test(key)) return true;
  // Prefix forms such as x-access-token, app_secret_key, bearer_token.
  return /(?:^|[_-])(?:token|secret|password|credential|authorization|cookie)(?:$|[_-])/i.test(key);
}

export interface SanitizeResult {
  payload: unknown;
  truncated: boolean;
  size: number;
}

/**
 * Removes credential material recursively and caps the stored payload size.
 * The result is always JSON-serializable.
 */
export function sanitizeProviderPayload(
  value: unknown,
  limits: { maxBytes?: number; maxDepth?: number; maxArrayItems?: number; maxStringLength?: number } = {},
): SanitizeResult {
  const maxDepth = limits.maxDepth ?? MAX_DEPTH;
  const maxArrayItems = limits.maxArrayItems ?? MAX_ARRAY_ITEMS;
  const maxStringLength = limits.maxStringLength ?? MAX_STRING_LENGTH;
  const seen = new WeakSet<object>();
  let truncated = false;

  const walk = (input: unknown, depth: number): unknown => {
    if (depth > maxDepth) {
      truncated = true;
      return '[max-depth]';
    }
    if (input === null || input === undefined) return null;
    if (typeof input === 'string') {
      const redacted = redactSensitiveText(input);
      if (redacted.length > maxStringLength) {
        truncated = true;
        return `${redacted.slice(0, maxStringLength)}…[truncated]`;
      }
      return redacted;
    }
    if (typeof input === 'number' || typeof input === 'boolean') return input;
    if (typeof input === 'bigint') return input.toString();
    if (input instanceof Date) return input.toISOString();
    if (Array.isArray(input)) {
      const items = input.slice(0, maxArrayItems).map((item) => walk(item, depth + 1));
      if (input.length > maxArrayItems) {
        truncated = true;
        return [...items, `[+${input.length - maxArrayItems} more]`];
      }
      return items;
    }
    if (typeof input === 'object') {
      if (seen.has(input as object)) return '[circular]';
      seen.add(input as object);
      const output: Record<string, unknown> = {};
      for (const [key, child] of Object.entries(input as Record<string, unknown>)) {
        if (isSensitiveKey(key)) {
          output[key] = '[redacted]';
          continue;
        }
        output[key] = walk(child, depth + 1);
      }
      return output;
    }
    return String(input);
  };

  const sanitized = walk(value, 0);
  let serialized: string;
  try {
    serialized = JSON.stringify(sanitized) ?? 'null';
  } catch {
    serialized = '"[unserializable]"';
    truncated = true;
  }

  const maxBytes = limits.maxBytes ?? MAX_PAYLOAD_BYTES;
  const size = Buffer.byteLength(serialized, 'utf8');
  if (size > maxBytes) {
    return {
      payload: {
        __truncated: true,
        originalBytes: size,
        preview: serialized.slice(0, Math.max(0, maxBytes - 128)),
      },
      truncated: true,
      size: maxBytes,
    };
  }
  return { payload: sanitized, truncated, size };
}

/** Strips sensitive query values from an endpoint before it is stored. */
export function sanitizeEndpoint(rawUrl: string): string {
  try {
    const url = new URL(rawUrl, 'http://localhost');
    const safe = new URLSearchParams();
    for (const [key, value] of url.searchParams) {
      safe.set(key, isSensitiveKey(key) ? '[redacted]' : redactSensitiveText(value));
    }
    const query = safe.toString();
    return `${url.origin === 'http://localhost' ? '' : url.origin}${url.pathname}${query ? `?${query}` : ''}`.slice(0, 600);
  } catch {
    return redactSensitiveText(rawUrl).slice(0, 600);
  }
}

export function captureModeFromEnv(env: NodeJS.ProcessEnv = process.env): ProviderCaptureMode {
  const configured = (env.ANALYTICS_RAW_CAPTURE ?? '').trim().toLowerCase();
  if (configured === 'all' || configured === 'sampled' || configured === 'errors' || configured === 'off') {
    return configured;
  }
  return 'errors';
}

function hash(value: string): number {
  let result = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    result ^= value.charCodeAt(index);
    result = Math.imul(result, 16777619);
  }
  return result >>> 0;
}

function shouldCapture(context: ProviderCaptureContext, input: ProviderResponseInput): boolean {
  const mode = context.mode ?? captureModeFromEnv();
  if (mode === 'off') return false;
  const failed = (input.status ?? 0) >= 400 || Boolean(input.errorKind);
  if (mode === 'errors') return failed;
  if (mode === 'all') return true;
  if (failed) return true;
  const rate = Math.min(Math.max(context.sampleRate ?? 0.1, 0), 1);
  const bucket = hash(`${context.workspaceId}|${context.accountId ?? ''}|${input.method}|${sanitizeEndpoint(input.url)}`) % 10_000;
  return bucket < Math.round(rate * 10_000);
}

/**
 * Records one provider exchange into the active capture window, if any. Safe to
 * call unconditionally: calls outside a capture window are no-ops.
 */
export function recordProviderResponse(input: ProviderResponseInput): void {
  const buffer = storage.getStore();
  if (!buffer) return;
  const maxEntries = buffer.context.maxEntries ?? 25;
  if (buffer.entries.length >= maxEntries) return;
  if (!shouldCapture(buffer.context, input)) return;

  const sanitized = sanitizeProviderPayload(input.body);
  buffer.entries.push({
    workspaceId: buffer.context.workspaceId,
    accountId: buffer.context.accountId ?? null,
    providerKey: buffer.context.providerKey,
    product: buffer.context.product ?? null,
    method: input.method.toUpperCase().slice(0, 10),
    endpoint: sanitizeEndpoint(input.url),
    httpStatus: input.status ?? null,
    durationMs: input.durationMs ?? null,
    errorKind: input.errorKind ?? null,
    payload: sanitized.payload,
    payloadSize: sanitized.size,
    truncated: sanitized.truncated,
    collectedAt: buffer.context.retrievedAt ?? new Date(),
  });
}

export interface CaptureOutcome<T> {
  result?: T;
  error?: unknown;
  entries: CapturedProviderResponse[];
}

/**
 * Runs `fn` inside a capture window. Errors are returned (not swallowed) so the
 * caller can persist failed-response diagnostics, then rethrow the original
 * error. Persistence failures must never fail the sync.
 */
export async function captureProviderResponses<T>(
  context: ProviderCaptureContext,
  fn: () => Promise<T>,
): Promise<CaptureOutcome<T>> {
  const buffer: CaptureBuffer = { context, entries: [] };
  try {
    const result = await storage.run(buffer, fn);
    return { result, entries: buffer.entries };
  } catch (error) {
    return { error, entries: buffer.entries };
  }
}
