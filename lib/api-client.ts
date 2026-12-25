import { invalidateApiQueries } from "@/lib/api/cache-invalidation";
import { queryKeys } from "@/lib/api/query-keys";

export class ApiClientError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
    readonly details: Array<{ field?: string; message: string }> = [],
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

export interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: {
    code?: string;
    message?: string;
    details?: Array<{ field?: string; message: string }>;
  };
}

export interface ApiErrorPayload {
  code?: string;
  message?: string;
  details?: Array<{ field?: string; message: string }>;
}

let csrfToken: string | null = null;
let refreshInFlight: Promise<void> | null = null;

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function invalidateForMutation(path: string) {
  const normalized = path.replace(/^\/+/, "");
  if (normalized.startsWith("workspaces/")) {
    const workspaceId = normalized.split("/")[1];
    invalidateApiQueries(queryKeys.workspaces.all, queryKeys.workspaces.overview(workspaceId));
    return;
  }
  if (normalized.startsWith("admin/users")) invalidateApiQueries(queryKeys.admin.users);
  else if (normalized.startsWith("admin/subscriptions")) invalidateApiQueries(queryKeys.admin.subscriptions);
  else if (normalized.startsWith("admin/payments")) invalidateApiQueries(queryKeys.admin.payments);
  else if (normalized.startsWith("auth/")) invalidateApiQueries(queryKeys.auth.all);
}

async function readCsrfToken(): Promise<string> {
  if (csrfToken) return csrfToken;
  let response: Response;
  try {
    response = await fetch("/api/backend/auth/csrf", {
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new ApiClientError(
      "Could not reach the API service. Check that it is running.",
      "BACKEND_UNAVAILABLE",
      0,
    );
  }
  const body = (await response.json().catch(() => null)) as ApiEnvelope<{ csrfToken: string }> | null;
  const token = body?.data?.csrfToken;
  if (!response.ok || !token) {
    // Surface the proxy's own reason when it has one — a stopped backend
    // answers 502 BACKEND_UNAVAILABLE, which is not a session problem and
    // must not be reported as one.
    const code = body?.error?.code ?? "CSRF_INIT_FAILED";
    const message =
      code === "BACKEND_UNAVAILABLE"
        ? "The API service is not running. Start it from the backend folder with npm run start:dev."
        : code === "BACKEND_URL_NOT_CONFIGURED"
          ? "The API service is not configured for this deployment. Set BACKEND_API_URL on the frontend service and redeploy."
        : "Could not start a secure session.";
    throw new ApiClientError(message, code, response.status);
  }
  csrfToken = token;
  return token;
}

async function sendRequest(path: string, init: RequestInit, retryCsrf = true): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  const headers = new Headers(init.headers);
  const isFormData = typeof FormData !== "undefined" && init.body instanceof FormData;
  if (init.body && !isFormData && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers.set("x-csrf-token", await readCsrfToken());
  }

  const response = await fetch(`/api/backend/${path.replace(/^\/+/, "")}`, {
    ...init,
    method,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 403 && retryCsrf) {
    const body = (await response.clone().json().catch(() => null)) as ApiEnvelope<unknown> | null;
    if (body?.error?.code === "CSRF_VALIDATION_FAILED") {
      csrfToken = null;
      await readCsrfToken();
      return sendRequest(path, init, false);
    }
  }
  return response;
}

async function readResponse<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;

  if (!response.ok || !body?.success) {
    throw new ApiClientError(
      body?.error?.message ?? "The request could not be completed.",
      body?.error?.code ?? "REQUEST_FAILED",
      response.status,
      body?.error?.details ?? [],
    );
  }
  return body.data as T;
}

export type ApiRequestInit = Omit<RequestInit, "body"> & { body?: RequestInit["body"] | Record<string, unknown> | unknown[] };

export async function apiRequest<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const value = init.body;
  const isNativeBody = typeof Blob !== "undefined" && value instanceof Blob || typeof FormData !== "undefined" && value instanceof FormData || typeof ArrayBuffer !== "undefined" && value instanceof ArrayBuffer || typeof URLSearchParams !== "undefined" && value instanceof URLSearchParams || typeof ReadableStream !== "undefined" && value instanceof ReadableStream || ArrayBuffer.isView(value);
  const requestInit: RequestInit = { ...init, body: value && typeof value === "object" && !isNativeBody ? JSON.stringify(value) : value as BodyInit | null | undefined };
  let response: Response;
  try {
    response = await sendRequest(path, requestInit);
  } catch (cause) {
    if (requestInit.signal?.aborted || isAbortError(cause)) throw cause;
    throw new ApiClientError("Could not reach the API service. Check your connection and try again.", "BACKEND_UNAVAILABLE", 0);
  }
  if (response.status === 401 && path !== "auth/refresh" && path !== "auth/login") {
    try {
      if (!refreshInFlight) {
        refreshInFlight = sendRequest("auth/refresh", { method: "POST" })
          .then(readResponse)
          .then(() => undefined)
          .finally(() => { refreshInFlight = null; });
      }
      await refreshInFlight;
      if (requestInit.signal?.aborted) throw new DOMException("Request was cancelled", "AbortError");
      response = await sendRequest(path, requestInit);
    } catch {
      // Let the original request report its auth error to the page.
    }
  }
  const result = await readResponse<T>(response);
  if (!["GET", "HEAD", "OPTIONS"].includes((requestInit.method ?? "GET").toUpperCase())) {
    invalidateForMutation(path);
  }
  return result;
}

export function clearApiCsrfToken(): void {
  csrfToken = null;
}
