"use client";

import { useAuthUser } from "@/components/auth/auth-user-provider";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export function AccountEmailSummary() {
  const { user, loading, error, refresh } = useAuthUser();

  if (!user) {
    return (
      <div className="text-sm text-faint flex items-center" aria-busy={loading}>
        {loading ? (
          <>
            <Skeleton className="h-4 w-40" />
            <span className="sr-only">Loading account email</span>
          </>
        ) : (
          <>
            <span>{error ? "Email unavailable" : "No email available"}</span>
            {error && (
              <button
                type="button"
                onClick={refresh}
                className="ml-2 text-xs font-medium text-brand underline"
              >
                Retry
              </button>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className="text-sm text-faint flex items-center">
      <span className="truncate">{user.email}</span>
      <span
        className={cn(
          "ml-2 px-2 py-0.5 text-xs rounded-sm",
          user.emailVerified
            ? "bg-green-100 dark:bg-green-500/15 text-green-800 dark:text-green-400"
            : "bg-amber-100 dark:bg-amber-500/15 text-amber-800 dark:text-amber-400",
        )}
      >
        {user.emailVerified ? "Verified" : "Unverified"}
      </span>
    </div>
  );
}
