import type { ReactNode } from "react";
import Image from "next/image";
import { cn } from "@/lib/utils";

export type LoaderSize = "sm" | "md" | "lg";
export type LoaderTheme = "auto" | "light" | "dark";

const sizes: Record<LoaderSize, string> = {
  sm: "size-4",
  md: "size-8",
  lg: "size-14",
};

const LOGO_SRC = {
  light: "/images/metrispot-icon-light.svg",
  dark: "/images/metrispot-icon-dark.svg",
} as const;

function LoaderImages({ theme }: { theme: LoaderTheme }) {
  if (theme === "light" || theme === "dark") {
    return (
      <Image
        src={LOGO_SRC[theme]}
        alt=""
        width={120}
        height={120}
        unoptimized
        draggable={false}
        className="h-full w-full select-none"
      />
    );
  }

  return (
    <>
      <Image
        src={LOGO_SRC.light}
        alt=""
        width={120}
        height={120}
        unoptimized
        draggable={false}
        className="h-full w-full select-none dark:hidden"
      />
      <Image
        src={LOGO_SRC.dark}
        alt=""
        width={120}
        height={120}
        unoptimized
        draggable={false}
        className="hidden h-full w-full select-none dark:block"
      />
    </>
  );
}

/**
 * Official Metrispot symbol loader. Uses the supplied light/dark brand assets
 * and a CSS-only opacity + scale pulse (disabled under reduced motion).
 *
 * Pass `decorative` when an adjacent visible label already names the loading
 * state (for example inside buttons) so assistive tech does not announce twice.
 */
export function MetrispotLoader({
  size = "md",
  fullScreen = false,
  label = "Loading",
  theme = "auto",
  decorative = false,
  className,
}: {
  size?: LoaderSize;
  fullScreen?: boolean;
  label?: string;
  theme?: LoaderTheme;
  decorative?: boolean;
  className?: string;
}) {
  const icon = (
    <span
      className={cn(
        "metrispot-loader inline-flex shrink-0 items-center justify-center",
        sizes[size],
      )}
    >
      <LoaderImages theme={theme} />
    </span>
  );

  if (fullScreen) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label={label}
        aria-busy="true"
        className={cn(
          "flex min-h-screen w-full flex-col items-center justify-center gap-4 bg-page px-4 text-center",
          className,
        )}
      >
        {icon}
        <span aria-hidden="true" className="text-sm font-medium text-muted">
          {label}
        </span>
      </div>
    );
  }

  if (decorative) {
    return <span aria-hidden="true" className={cn("inline-flex shrink-0", className)}>{icon}</span>;
  }

  return (
    <span
      role="status"
      aria-label={label}
      className={cn("inline-flex shrink-0 items-center justify-center", sizes[size], className)}
    >
      <LoaderImages theme={theme} />
    </span>
  );
}

/** Inline loader + visible label for buttons and action rows. */
export function LoadingLabel({
  children = "Loading",
  className,
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("inline-flex items-center justify-center gap-2", className)}>
      <MetrispotLoader size="sm" decorative />
      <span>{children}</span>
    </span>
  );
}

/**
 * Centered block loading state for cards, tables, modals and detail panels.
 * The caller controls surface/border styling through `className`.
 */
export function LoadingBlock({
  label = "Loading",
  size = "md",
  className,
  children,
}: {
  label?: string;
  size?: LoaderSize;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={cn(
        "flex w-full flex-col items-center justify-center gap-3 px-4 py-8 text-center",
        className,
      )}
    >
      <MetrispotLoader size={size} decorative />
      {children ?? <span className="text-sm text-faint">{label}</span>}
    </div>
  );
}
