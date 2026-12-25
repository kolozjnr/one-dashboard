import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Whole-card chart placeholder when the chart shell itself is loading. */
export function ChartSkeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("rounded-lg border border-line bg-surface p-5", className)}
    >
      <div className="mb-4 flex items-center justify-between gap-3">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-8 w-56" />
      </div>
      <Skeleton className="h-72 w-full" />
    </div>
  );
}

/** Chart-shaped placeholders keep the panel geometry stable while data loads. */
export function AreaChartSkeleton({
  height = "h-72",
  className,
}: {
  height?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("relative overflow-hidden rounded-md bg-sunken", height, className)}
    >
      <div className="absolute inset-x-4 bottom-4 top-4 flex flex-col justify-between">
        {[0, 1, 2, 3].map((line) => (
          <div key={line} className="border-t border-line" />
        ))}
      </div>
      <svg
        viewBox="0 0 600 220"
        preserveAspectRatio="none"
        className="absolute inset-0 h-full w-full"
      >
        <path
          d="M0 180 C70 165 85 125 145 145 S235 178 290 115 S370 125 420 92 S520 120 600 45 L600 220 L0 220Z"
          fill="currentColor"
          className="text-line/50"
        />
        <path
          d="M0 180 C70 165 85 125 145 145 S235 178 290 115 S370 125 420 92 S520 120 600 45"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="text-ghost/60"
        />
      </svg>
    </div>
  );
}

export function LineChartSkeleton({
  height = "h-72",
  className,
}: {
  height?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn("relative overflow-hidden rounded-md bg-sunken", height, className)}
    >
      <AreaChartSkeleton height="h-full" />
    </div>
  );
}

export function BarChartSkeleton({
  height = "h-72",
  className,
}: {
  height?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "flex items-end justify-around gap-3 rounded-md bg-sunken px-6 pb-5 pt-8",
        height,
        className,
      )}
    >
      {[42, 68, 52, 82, 60, 74, 48, 90, 64].map((value, index) => (
        <div
          key={index}
          className="w-full max-w-10 rounded-t bg-line"
          style={{ height: `${value}%` }}
        />
      ))}
    </div>
  );
}

export function DonutChartSkeleton({
  size = "h-44 w-44",
  className,
}: {
  size?: string;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "mx-auto rounded-full border-[18px] border-line border-t-ghost/60",
        size,
        className,
      )}
    />
  );
}
