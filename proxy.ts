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

export async function proxy(request: NextRequest) {
  const { access, refresh } = authCookieNames();
  if (!request.cookies.has(access) && !request.cookies.has(refresh)) {
    return NextResponse.next();
  }

  if (await apiIsAuthenticated(request)) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/login", "/register"],
};
