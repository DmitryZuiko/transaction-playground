import { Injectable, Inject, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT, USER_BALANCE_CACHE_PREFIX } from './redis.constants';

@Injectable()
export class RedisService implements OnModuleDestroy {
  constructor(@Inject(REDIS_CLIENT) private readonly client: Redis) {}

  async get<T = any>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);

    if (!raw) return null;

    try {
      return JSON.parse(raw) as T;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (err) {
      // value was stored as plain string
      return raw as unknown as T;
    }
  }

  async set<T = any>(
    key: string,
    value: T,
    ttlSeconds?: number,
  ): Promise<void> {
    const payload =
      typeof value === 'string'
        ? (value as unknown as string)
        : JSON.stringify(value);

    if (ttlSeconds && ttlSeconds > 0) {
      await this.client.set(key, payload, 'EX', ttlSeconds);
    } else {
      await this.client.set(key, payload);
    }
  }

  async del(key: string | string[]): Promise<number> {
    return this.client.del(...(Array.isArray(key) ? key : [key]));
  }

  /**
   * Инвалидирует кеш баланса пользователя.
   * Ключ по соглашению: `user:{id}:balance`
   */
  async invalidateUserBalance(userId: number): Promise<void> {
    const key = `${USER_BALANCE_CACHE_PREFIX}${userId}:balance`;
    await this.del(key);
  }

  getClient(): Redis {
    return this.client;
  }

  async quit(): Promise<void> {
    try {
      await this.client.quit();
    } catch (err) {
      console.warn('Error while quitting Redis client', err);
      try {
        this.client.disconnect();
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
      } catch (err) {
        // ignore
      }
    }
  }

  onModuleDestroy(): Promise<void> | void {
    return this.quit();
  }
}
