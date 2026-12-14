import type { NextRequest } from "next/server";

const FORWARDED_PARAMS = ["code", "state", "error", "error_reason", "error_description"] as const;
const LANDING_PARAMS = ["socialOAuth", "product", "code", "selection"] as const;

/** Forward a provider callback from the frontend service to the backend service. */
export async function handleSocialOAuthCallback(
  request: NextRequest,
  provider: string,
): Promise<Response> {
  const publicOrigin = getPublicOrigin(request);
  if (!publicOrigin) {
    console.error(`[oauth:${provider}] Could not resolve the public frontend origin`);
    return Response.json({ error: "OAuth callback host is not configured" }, { status: 503 });
  }
  const backendApiBase = (
    process.env.BACKEND_API_URL ??
    (process.env.NODE_ENV === "development" ? "http://127.0.0.1:4100/api/v1" : "")
  ).replace(/\/+$/, "");

  if (!backendApiBase) {
    console.error(`[oauth:${provider}] BACKEND_API_URL is missing in this deployment`);
    return redirectToLanding(publicOrigin, { socialOAuth: "error", code: "BACKEND_UNAVAILABLE" });
  }

  const forwarded = new URLSearchParams();
  for (const key of FORWARDED_PARAMS) {
    const value = request.nextUrl.searchParams.get(key);
    if (value) forwarded.set(key, value);
  }

  let response: Response;
  try {
    response = await fetch(`${backendApiBase}/integrations/${provider}/callback?${forwarded}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    console.error(`[oauth:${provider}] Could not reach the configured backend service`);
    return redirectToLanding(publicOrigin, { socialOAuth: "error", code: "BACKEND_UNAVAILABLE" });
  }

  const body = (await response.json().catch(() => null)) as {
    success?: boolean;
    data?: { redirectUrl?: string };
  } | null;

  if (!response.ok || !body?.success || typeof body.data?.redirectUrl !== "string") {
    console.error(`[oauth:${provider}] Backend callback returned an invalid response (HTTP ${response.status})`);
    return redirectToLanding(publicOrigin, { socialOAuth: "error", code: "UPSTREAM_ERROR" });
  }

  try {
    const backendTarget = new URL(body.data.redirectUrl, publicOrigin);
    if (backendTarget.pathname !== "/connection") {
      throw new Error("Unexpected OAuth callback destination");
    }

    // Keep the return on the frontend service's current public origin. The
    // backend's configured host must never send the browser to localhost.
    if (backendTarget.origin !== request.nextUrl.origin) {
      console.error(`[oauth:${provider}] Backend APP_BASE_URL does not match the frontend callback host`);
    }
    const params: Record<string, string> = {};
    for (const key of LANDING_PARAMS) {
      const value = backendTarget.searchParams.get(key);
      if (value) params[key] = value;
    }
    return redirectToLanding(publicOrigin, params);
  } catch {
    console.error(`[oauth:${provider}] Backend callback returned an invalid destination`);
    return redirectToLanding(publicOrigin, { socialOAuth: "error", code: "UPSTREAM_ERROR" });
  }
}

function getPublicOrigin(request: NextRequest): string {
  const configured = [
    process.env.NEXT_PUBLIC_APP_URL,
    process.env.APP_BASE_URL,
    process.env.RENDER_EXTERNAL_URL,
  ];
  for (const candidate of configured) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (process.env.NODE_ENV === "production" && (url.protocol !== "https:" || isLoopback(url.hostname))) {
        continue;
      }
      return url.origin;
    } catch {
      console.error("[oauth] Ignoring an invalid configured public frontend URL");
    }
  }

  const renderHostname = process.env.RENDER_EXTERNAL_HOSTNAME;
  if (renderHostname) return `https://${renderHostname}`;

  const requestOrigin = request.nextUrl.origin;
  if (process.env.NODE_ENV !== "production" || !isLoopback(new URL(requestOrigin).hostname)) {
    return requestOrigin;
  }
  return "";
}

function isLoopback(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (
    normalized === "localhost" ||
    normalized.endsWith(".localhost") ||
    normalized === "::1" ||
    /^127(?:\.\d{1,3}){3}$/.test(normalized)
  );
}

function redirectToLanding(origin: string, params: Record<string, string>): Response {
  const target = new URL("/connection", origin);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return Response.redirect(target, 302);
}
