import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Single KPI card placeholder matching the metric card padding and text rhythm. */
export function KpiCardSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-lg border border-line bg-surface p-4", className)}
    >
      <Skeleton className="h-3 w-24" />
      <Skeleton className="mt-3 h-7 w-20" />
      <Skeleton className="mt-3 h-3 w-28" />
    </div>
  );
}

/** Grid of metric-card skeletons matching the dashboard KPI grid layout. */
export function MetricGridSkeleton({
  count = 7,
  className,
}: {
  count?: number;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4", className)}
    >
      {Array.from({ length: count }).map((_, index) => (
        <KpiCardSkeleton key={index} />
      ))}
    </div>
  );
}
