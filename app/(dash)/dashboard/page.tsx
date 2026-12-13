import type { Metadata } from "next";
import { LiveSocialDashboard } from "@/components/dashboard/live-social-dashboard";

export const metadata: Metadata = {
  title: "Dashboard | Metrispot",
};

export default function DashboardPage() {
  return (
    <div className="container mx-auto w-full px-4 py-8">
      <LiveSocialDashboard />
    </div>
  );
}
