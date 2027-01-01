import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

function authCookieNames() {
  const prefix = process.env.NODE_ENV === "production" ? "__Host-" : "";
  return {
    access: `${prefix}metrispot_access`,
    refresh: `${prefix}metrispot_refresh`,
  };
}

async function apiIsAuthenticated(request: NextRequest): Promise<boolean> {
  const cookie = request.headers.get("cookie");
  if (!cookie) return false;

  try {
    const response = await fetch(new URL("/api/backend/auth/me", request.url), {
      headers: {
        cookie,
        accept: "application/json",
      },
      cache: "no-store",
      redirect: "manual",
    });
    return response.ok;
  } catch {
    // An unavailable backend must not lock users out of the login/register pages.
    return false;
  }
}

/**
 * Redirect unauthenticated users to the login page, preserving the
 * original destination as a `returnTo` query parameter so we can
 * take the user back there after a successful sign-in.
 * 
 * The matcher runs on all routes. The proxy function itself decides
 * whether to redirect based on whether the current path is an auth page.
 */
export async function proxy(request: NextRequest) {
  const { access, refresh } = authCookieNames();

  const pathname = request.nextUrl.pathname;

  // Don't redirect if the user is already on an auth page (login, register, etc.).
  if (pathname.startsWith("/auth/")) {
    return NextResponse.next();
  }

  // If the user already has auth cookies and is authenticated, allow access.
  if (request.cookies.has(access) && await apiIsAuthenticated(request)) {
    return NextResponse.next();
  }

  // If the user does NOT have auth cookies (or is not authenticated),
  // redirect to the login page while preserving the intended destination.
  const returnTo = request.nextUrl.pathname + request.nextUrl.search;
  return NextResponse.redirect(new URL(`/auth/login?returnTo=${encodeURIComponent(returnTo)}`, request.url));
}

/**
 * Run the middleware on all routes so the auth check applies everywhere.
 * Exclude only static assets so they aren't intercepted.
 */
export const config = {
  matcher: ["/((?!.*\\.(?:png|jpg|jpeg|gif|svg|ico|css|js|webm|mp4|pdf|json|webp)$).*)"],
};
