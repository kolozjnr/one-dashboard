export type AuthUserProfile = {
  displayName: string | null;
  avatarUrl: string | null;
  timezone?: string | null;
  locale?: string | null;
};

export type AuthUser = {
  id: string;
  email: string;
  emailVerified: boolean;
  createdAt?: string;
  profile: AuthUserProfile | null;
  platform?: {
    role: { key: string; name: string };
    permissions: string[];
  } | null;
};

export function authUserDisplayName(user: AuthUser | null): string {
  const name = user?.profile?.displayName?.trim();
  if (name) return name;
  const localPart = user?.email?.split("@")[0]?.trim();
  return localPart || "Account";
}

export function accountInitials(
  name: string | null | undefined,
  email?: string | null,
): string {
  const trimmed = name?.trim();
  if (trimmed) {
    const parts = trimmed.split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
  }
  const localPart = email?.trim().split("@")[0]?.trim();
  return localPart ? localPart.slice(0, 2).toUpperCase() : "?";
}

export function authUserInitials(user: AuthUser | null): string {
  return accountInitials(user?.profile?.displayName, user?.email);
}
