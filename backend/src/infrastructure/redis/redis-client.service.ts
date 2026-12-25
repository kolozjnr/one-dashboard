import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisClientService implements OnModuleDestroy {
  private readonly client: Redis;

  constructor(config: ConfigService) {
    this.client = new Redis(config.getOrThrow<string>('REDIS_URL'), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      commandTimeout: 2500,
      retryStrategy: (attempt) => (attempt > 3 ? null : Math.min(attempt * 250, 1000)),
      enableOfflineQueue: false,
    });
  }

  async ping(): Promise<void> {
    await this.client.ping();
  }

  async getJson<T>(key: string): Promise<T | null> {
    const value = await this.client.get(key);
    if (!value) return null;
    try { return JSON.parse(value) as T; } catch { return null; }
  }

  async setJson(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    await this.client.set(key, JSON.stringify(value), 'EX', Math.max(1, ttlSeconds));
  }

  async evalNumberArray(script: string, keys: string[], args: number[]): Promise<number[]> {
    const result = await this.client.eval(script, keys.length, ...keys, ...args.map(String));
    if (!Array.isArray(result)) throw new Error('Unexpected Redis script result');
    return result.map(Number);
  }

  async consumeRateLimit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
    const count = await this.client.eval(
      "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]); end; return n",
      1,
      key,
      String(windowSeconds),
    ) as number;
    return count <= limit;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status === 'wait') {
      this.client.disconnect();
      return;
    }
    if (this.client.status !== 'end') await this.client.quit();
  }
}
