import type { NextRequest } from "next/server";
import { handleSocialOAuthCallback } from "@/lib/integrations/oauth-callback";

export function GET(request: NextRequest): Promise<Response> {
  return handleSocialOAuthCallback(request, "pinterest");
}
