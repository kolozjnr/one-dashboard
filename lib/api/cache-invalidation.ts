import type { QueryKey } from "./query-keys";

const revisions = new Map<string, number>();
const keyOf = (key: QueryKey) => JSON.stringify(key);

/**
 * The project has no query-cache dependency. Mutations still publish stable
 * invalidation events so feature state stores can refresh matching resources.
 */
export function invalidateApiQueries(...keys: QueryKey[]) {
  if (typeof window === "undefined") return;
  const invalidated = keys.map((key) => {
    const id = keyOf(key);
    const revision = (revisions.get(id) ?? 0) + 1;
    revisions.set(id, revision);
    return { key, revision };
  });
  window.dispatchEvent(new CustomEvent("metrispot:api-invalidate", { detail: { invalidated } }));
}

export function apiQueryRevision(key: QueryKey): number {
  return revisions.get(keyOf(key)) ?? 0;
}
