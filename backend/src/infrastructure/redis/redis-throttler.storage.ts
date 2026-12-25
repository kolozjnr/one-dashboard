import type { ThrottlerStorage } from '@nestjs/throttler';
import { RedisClientService } from './redis-client.service';

const INCREMENT_SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  return { tonumber(redis.call('GET', KEYS[1]) or '0'), redis.call('PTTL', KEYS[1]), 1, blocked }
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local expires = redis.call('PTTL', KEYS[1])
local isBlocked = 0
local blockExpires = 0
if hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  isBlocked = 1
  blockExpires = tonumber(ARGV[3])
end
return { hits, expires, isBlocked, blockExpires }
`;

interface ThrottlerStorageRecord {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
}

/** Shared Redis throttler state, with bounded process-local fallback on Redis outage. */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly fallback = new Map<string, { hits: number; expiresAt: number; blockedUntil: number }>();

  constructor(private readonly redis: RedisClientService) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, throttlerName: string): Promise<ThrottlerStorageRecord> {
    const redisKey = `rate-limit:${throttlerName}:${key}`;
    try {
      const [totalHits, timeToExpire, isBlocked, timeToBlockExpire] = await this.redis.evalNumberArray(
        INCREMENT_SCRIPT,
        [`${redisKey}:hits`, `${redisKey}:blocked`],
        [ttl, limit, blockDuration],
      );
      return { totalHits, timeToExpire: Math.max(0, timeToExpire), isBlocked: isBlocked === 1, timeToBlockExpire: Math.max(0, timeToBlockExpire) };
    } catch {
      return this.incrementFallback(redisKey, ttl, limit, blockDuration);
    }
  }

  private incrementFallback(key: string, ttl: number, limit: number, blockDuration: number): ThrottlerStorageRecord {
    const now = Date.now();
    let row = this.fallback.get(key);
    if (!row || row.expiresAt <= now) row = { hits: 0, expiresAt: now + ttl, blockedUntil: 0 };
    row.hits += 1;
    if (row.hits > limit && row.blockedUntil <= now) row.blockedUntil = now + blockDuration;
    this.fallback.set(key, row);
    if (this.fallback.size > 10_000) {
      for (const [candidate, value] of this.fallback) if (value.expiresAt <= now && value.blockedUntil <= now) this.fallback.delete(candidate);
    }
    return { totalHits: row.hits, timeToExpire: Math.max(0, row.expiresAt - now), isBlocked: row.blockedUntil > now, timeToBlockExpire: Math.max(0, row.blockedUntil - now) };
  }
}
