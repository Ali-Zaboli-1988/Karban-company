import { ServiceUnavailableException } from '@nestjs/common';
import { Redis } from 'ioredis';
import { randomUUID } from 'node:crypto';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

describe('RedisThrottlerStorage', () => {
  it('uses one atomic Redis script and converts the shared counter response', async () => {
    const evalScript = vi.fn().mockResolvedValue([6, 15_001, 1, 30_001]);
    const redis = { status: 'ready', eval: evalScript } as unknown as Redis;
    const storage = new RedisThrottlerStorage(redis);

    await expect(storage.increment('hashed-key', 60_000, 5, 30_000, 'default')).resolves.toEqual({
      totalHits: 6,
      timeToExpire: 16,
      isBlocked: true,
      timeToBlockExpire: 31,
    });

    expect(evalScript).toHaveBeenCalledOnce();
    const args = evalScript.mock.calls[0] as unknown[];
    expect(args[0]).toContain("redis.call('ZADD'");
    expect(args[1]).toBe(2);
    expect(args[2]).toBe('karban:throttle:{default:hashed-key}:hits');
    expect(args[3]).toBe('karban:throttle:{default:hashed-key}:blocked');
    expect(args[4]).toBe('60000');
    expect(args[5]).toBe('5');
    expect(args[6]).toBe('30000');
  });

  it('fails closed when Redis is not configured or not ready', async () => {
    const unconfigured = new RedisThrottlerStorage(undefined);
    await expect(unconfigured.increment('key', 60_000, 5, 60_000, 'default'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);

    const unavailable = new RedisThrottlerStorage({ status: 'end' } as Redis);
    await expect(unavailable.increment('key', 60_000, 5, 60_000, 'default'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rejects requests when the atomic Redis operation fails', async () => {
    const redis = {
      status: 'ready',
      eval: vi.fn().mockRejectedValue(new Error('connection dropped')),
    } as unknown as Redis;
    const storage = new RedisThrottlerStorage(redis);

    await expect(storage.increment('key', 60_000, 5, 60_000, 'default'))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fails application startup when the configured Redis connection cannot be established', async () => {
    const ping = vi.fn();
    const redis = {
      status: 'wait',
      connect: vi.fn().mockRejectedValue(new Error('connection refused')),
      ping,
    } as unknown as Redis;
    const storage = new RedisThrottlerStorage(redis);

    await expect(storage.onModuleInit()).rejects.toThrow('Redis rate-limit storage could not establish a connection.');
    expect(ping).not.toHaveBeenCalled();
  });
});

describe.skipIf(!process.env.REDIS_URL)('RedisThrottlerStorage Redis integration', () => {
  let redis: Redis | undefined;
  let secondRedis: Redis | undefined;
  let storage: RedisThrottlerStorage;
  let secondStorage: RedisThrottlerStorage;
  const keys: string[] = [];

  beforeAll(async () => {
    redis = new Redis(process.env.REDIS_URL!, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    await redis.connect();
    storage = new RedisThrottlerStorage(redis);
    await storage.onModuleInit();
    secondRedis = new Redis(process.env.REDIS_URL!, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
    });
    await secondRedis.connect();
    secondStorage = new RedisThrottlerStorage(secondRedis);
    await secondStorage.onModuleInit();
  });

  afterAll(async () => {
    if (redis && keys.length > 0) {
      const redisKeys = keys.flatMap((key) => [
        `karban:throttle:{integration:${key}}:hits`,
        `karban:throttle:{integration:${key}}:blocked`,
      ]);
      await redis.del(...redisKeys);
    }
    if (secondRedis) await secondRedis.quit();
    if (redis) await redis.quit();
  });

  it('atomically enforces a shared sliding window and expires a block', async () => {
    const key = `integration-${randomUUID()}`;
    keys.push(key);

    const concurrent = await Promise.all(
      Array.from({ length: 8 }, (_, index) => (index % 2 === 0 ? storage : secondStorage)
        .increment(key, 1_000, 3, 250, 'integration')),
    );
    expect(concurrent.filter((record) => !record.isBlocked)).toHaveLength(3);
    expect(concurrent.filter((record) => record.isBlocked)).toHaveLength(5);
    expect(concurrent.filter((record) => record.isBlocked).every((record) => record.totalHits === 4)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 300));
    await expect(storage.increment(key, 1_000, 3, 250, 'integration')).resolves.toMatchObject({
      totalHits: 1,
      isBlocked: false,
    });
  });
});
