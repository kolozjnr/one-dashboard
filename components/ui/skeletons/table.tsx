import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Table placeholder matching header height and row density. */
export function TableSkeleton({
  rows = 6,
  columns = 6,
  className,
}: {
  rows?: number;
  columns?: number;
  className?: string;
}) {
  return (
    <div aria-hidden="true" className={cn("space-y-2", className)}>
      <Skeleton className="h-8 w-full" />
      {Array.from({ length: rows }).map((_, rowIndex) => (
        <div key={rowIndex} className="flex items-center gap-3">
          <Skeleton className="h-10 w-10 shrink-0" />
          {Array.from({ length: columns }).map((_, cellIndex) => (
            <Skeleton
              key={cellIndex}
              className={cn("h-4", cellIndex === 0 ? "w-40" : "w-16")}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
