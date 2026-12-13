import type { Metadata } from "next";

import { SocialConnections } from "@/components/connection/social-connections";

export const metadata: Metadata = {
  // Reference quirk kept: connection.blade.php sets @section('title', 'Dashboard'),
  // so the tab reads "Dashboard" in the original app too.
  title: "Dashboard | Metrispot",
};

/**
 * Shows social accounts returned by the authenticated integrations API.
 */
export default function ConnectionPage() {
  return (
    <div className="container mx-auto px-4 py-8">
      {/* Header Section */}
      <div className="flex items-center justify-between">
        <div className="flex items-center space-x-8">
          <h1 className="text-xl font-semibold text-ink mb-10">Connections</h1>
        </div>

      </div>

      {/* Connected social (Instagram / Facebook / TikTok / X) accounts — real OAuth */}
      <SocialConnections />

    </div>
  );
}
