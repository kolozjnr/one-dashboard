import { socialGet } from './social-http.client';

/**
 * Thin LinkedIn REST helpers shared by the member and Page adapters/insights.
 *
 * Every `/rest/` call must carry:
 *   Authorization: Bearer <member token>
 *   Linkedin-Version: YYYYMM        (a version lives ~1 year)
 *   X-Restli-Protocol-Version: 2.0.0
 *
 * The version is pinned (default `202611`) instead of floating so a LinkedIn
 * release can never silently change a response shape under a running sync.
 */
export const DEFAULT_LINKEDIN_VERSION = '202611';
export const LINKEDIN_API = 'https://api.linkedin.com';
export const LINKEDIN_AUTHORIZE_URL = 'https://www.linkedin.com/oauth/v2/authorization';
export const LINKEDIN_TOKEN_URL = 'https://www.linkedin.com/oauth/v2/accessToken';

export function resolveLinkedInVersion(value?: string): string {
  const trimmed = value?.trim();
  return /^\d{6}$/.test(trimmed ?? '') ? trimmed! : DEFAULT_LINKEDIN_VERSION;
}

export function linkedInHeaders(token: string, version: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'linkedin-version': version,
    'x-restli-protocol-version': '2.0.0',
  };
}

export async function linkedInGet<T>(
  path: string,
  params: Record<string, string | number | undefined | null>,
  token: string,
  version: string,
): Promise<T> {
  return socialGet<T>(`${LINKEDIN_API}${path}`, params, linkedInHeaders(token, version));
}

export interface LinkedInPaged<T> {
  elements?: T[];
  paging?: { count?: number; start?: number; total?: number };
  metadata?: { nextPageToken?: string };
}

/** Follows `paging.start` through a LinkedIn collection, bounded. */
export async function collectLinkedInPages<T>(
  path: string,
  params: Record<string, string | number | undefined | null>,
  token: string,
  version: string,
  maxPages = 10,
  count = 100,
): Promise<T[]> {
  const items: T[] = [];
  let start = 0;
  for (let page = 0; page < maxPages; page += 1) {
    const body = await linkedInGet<LinkedInPaged<T>>(path, { ...params, count, start }, token, version);
    const elements = body.elements ?? [];
    items.push(...elements);
    start += elements.length;
    const total = body.paging?.total;
    if (!elements.length || elements.length < count || (typeof total === 'number' && start >= total)) break;
  }
  return items;
}

export function organizationUrn(id: string): string {
  return `urn:li:organization:${id}`;
}

export function organizationIdFromUrn(urn: string | undefined): string | null {
  if (!urn) return null;
  const match = /^urn:li:organization:(\d+)$/.exec(urn.trim());
  return match ? match[1] : null;
}

/**
 * Rest.li `timeIntervals` for the time-bound statistics endpoints. LinkedIn
 * treats the end as exclusive, so the range end is advanced one day.
 */
export function restliTimeIntervals(since: Date, until: Date): string {
  const end = new Date(until.getTime() + 86_400_000);
  return `(timeRange:(start:${since.getTime()},end:${end.getTime()}),timeGranularityType:DAY)`;
}

/**
 * Rest.li `dateRange` for `memberCreatorPostAnalytics`; end is exclusive, so
 * it is advanced one day to include the requested last day.
 */
export function restliDateRange(since: Date, until: Date): string {
  const end = new Date(until.getTime() + 86_400_000);
  return `(start:${datePart(since)},end:${datePart(end)})`;
}

function datePart(date: Date): string {
  return `(day:${date.getUTCDate()},month:${date.getUTCMonth() + 1},year:${date.getUTCFullYear()})`;
}
