import type { NextRequest } from "next/server";

/**
 * Snapchat landing route, shared by the Public Profile (`snapchat_public_profile`)
 * and Marketing/Ads (`snapchat_ads`) products. Register exactly this path
 * (absolute, on APP_BASE_URL) as the redirect URI on the Snapchat OAuth app:
 *
 *   {APP_BASE_URL}/auth/snapchat/callback
 *
 * Snapchat redirects the person's browser here with `code`/`state` (or `error`
 * when they cancel). This handler forwards those parameters server-side to the
 * backend's signed-state callback
 * (`GET /api/v1/integrations/snapchat/callback`); the signed state carries
 * which product was started, so one callback serves both permission sets and
 * the backend never treats Marketing API access as organic profile access.
 * The browser itself never sees a token.
 */

const backendApiBase = (process.env.BACKEND_API_URL ?? "http://127.0.0.1:4100/api/v1").replace(/\/+$/, "");
const FORWARDED_PARAMS = ["code", "state", "error", "error_reason", "error_description"] as const;

export async function GET(request: NextRequest): Promise<Response> {
  const incoming = request.nextUrl.searchParams;
  const forwarded = new URLSearchParams();
  for (const key of FORWARDED_PARAMS) {
    const value = incoming.get(key);
    if (value) forwarded.set(key, value);
  }

  let redirectPath = "/connection?socialOAuth=error&code=UPSTREAM_ERROR";
  try {
    const response = await fetch(`${backendApiBase}/integrations/snapchat/callback?${forwarded.toString()}`, {
      headers: { accept: "application/json" },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      data?: { redirectUrl?: string };
    } | null;
    if (response.ok && body?.success && typeof body.data?.redirectUrl === "string") {
      redirectPath = body.data.redirectUrl;
    }
  } catch {
    // Network failure talking to the backend — keep the error landing page.
  }

  let target: URL;
  try {
    target = new URL(redirectPath, request.url);
  } catch {
    target = new URL("/connection?socialOAuth=error&code=UPSTREAM_ERROR", request.url);
  }
  // Never leave the app's own origin, whatever the backend returned.
  if (target.origin !== request.nextUrl.origin) {
    target = new URL("/connection?socialOAuth=error&code=UPSTREAM_ERROR", request.url);
  }
  return Response.redirect(target, 302);
}
