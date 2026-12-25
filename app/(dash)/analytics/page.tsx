import { Suspense } from "react";
import type { Metadata } from "next";
import { Skeleton } from "@/components/ui/skeleton";
import { ChartSkeleton, MetricGridSkeleton, TableSkeleton } from "@/components/ui/skeletons";
import { AnalyticsBody } from "./analytics-body";

export const metadata: Metadata = {
  title: "Website Analytics | Metrispot",
};

/**
 * Website Analytics module — a dedicated dashboard route for monitoring
 * website traffic, visitor behaviour, page performance and user activities.
 * All data is mocked on the client; no tracking scripts or backend calls.
 *
 * The mock data is seeded from the current time at render, so the body is
 * wrapped in a Suspense boundary per Next.js cacheComponents guidance —
 * that defers the time reads to request time instead of failing prerender.
 */
export default function AnalyticsPage() {
  return (
    <div className="bg-gray-50 dark:bg-transparent">
      <div className="container mx-auto px-4 py-8 w-full">
        <Suspense
          fallback={
            <div
              role="status"
              aria-live="polite"
              aria-label="Loading website analytics"
              className="space-y-6"
            >
              <span className="sr-only">Loading website analytics</span>
              <Skeleton className="h-9 w-64" />
              <Skeleton className="h-10 w-full" />
              <MetricGridSkeleton count={8} className="grid-cols-1 sm:grid-cols-2 lg:grid-cols-4" />
              <ChartSkeleton />
              <TableSkeleton rows={5} columns={5} />
            </div>
          }
        >
          <AnalyticsBody />
        </Suspense>
      </div>
    </div>
  );
}
