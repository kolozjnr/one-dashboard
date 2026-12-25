"use client";

import { useState } from "react";
import { accountInitials } from "@/lib/auth-user";
import { cn } from "@/lib/utils";

const sizes = {
  sm: "h-7 w-7 text-[10px]",
  md: "h-8 w-8 text-[11px]",
  lg: "h-9 w-9 text-xs",
  xl: "h-16 w-16 text-xl",
} as const;

export function UserAvatar({
  name,
  email,
  src,
  size = "md",
  className,
  decorative = false,
}: {
  name: string;
  email?: string | null;
  src?: string | null;
  size?: keyof typeof sizes;
  className?: string;
  decorative?: boolean;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const imageSrc = src?.trim() || null;
  const usableSrc = imageSrc && imageSrc !== failedSrc ? imageSrc : null;
  const label = name ? `${name} profile photo` : "Profile photo";

  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      className={cn(
        "relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-brand/10 font-semibold text-brand",
        sizes[size],
        className,
      )}
    >
      {usableSrc ? (
        // eslint-disable-next-line @next/next/no-img-element -- account avatars may be remote or data URLs.
        <img
          src={usableSrc}
          alt=""
          onError={() => setFailedSrc(usableSrc)}
          className="h-full w-full object-cover"
        />
      ) : (
        <span aria-hidden="true">{accountInitials(name, email)}</span>
      )}
    </span>
  );
}
