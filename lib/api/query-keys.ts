/** Stable keys for request state and cache invalidation across feature modules. */
export const queryKeys = {
  auth: {
    all: ["auth"] as const,
    me: () => ["auth", "me"] as const,
  },
  workspaces: {
    all: ["workspaces"] as const,
    list: () => ["workspaces", "list"] as const,
    overview: (workspaceId: string) => ["workspaces", workspaceId, "overview"] as const,
    members: (workspaceId: string) => ["workspaces", workspaceId, "members"] as const,
    invitations: (workspaceId: string) => ["workspaces", workspaceId, "invitations"] as const,
    activity: (workspaceId: string) => ["workspaces", workspaceId, "activity"] as const,
  },
  admin: {
    all: ["admin"] as const,
    users: ["admin", "users"] as const,
    subscriptions: ["admin", "subscriptions"] as const,
    payments: ["admin", "payments"] as const,
  },
} as const;

export type QueryKey = readonly (string | number | boolean | null | undefined)[];
