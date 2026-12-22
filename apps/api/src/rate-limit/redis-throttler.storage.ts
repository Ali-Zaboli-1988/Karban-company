import { Inject, Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { RATE_LIMIT_REDIS } from './redis.constants.js';

type ThrottlerStorageRecord = {
  totalHits: number;
  timeToExpire: number;
  isBlocked: boolean;
  timeToBlockExpire: number;
};

const INCREMENT_SCRIPT = `
local serverTime = redis.call('TIME')
local now = tonumber(serverTime[1]) * 1000 + math.floor(tonumber(serverTime[2]) / 1000)
local window = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDuration = tonumber(ARGV[3])
local member = ARGV[4]

local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl == -1 then
  local count = redis.call('ZCARD', KEYS[1])
  return { count, window, 1, window }
end
if blockTtl > 0 then
  local count = redis.call('ZCARD', KEYS[1])
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local expiresIn = window
  if #oldest >= 2 then
    expiresIn = math.max(0, tonumber(oldest[2]) + window - now)
  end
  return { count, expiresIn, 1, blockTtl }
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - window)
local count = redis.call('ZCARD', KEYS[1])
if blockDuration <= 0 and count >= limit then
  local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
  local expiresIn = window
  if #oldest >= 2 then
    expiresIn = math.max(0, tonumber(oldest[2]) + window - now)
  end
  return { count + 1, expiresIn, 1, expiresIn }
end

redis.call('ZADD', KEYS[1], now, member)
redis.call('PEXPIRE', KEYS[1], window)
count = count + 1
local oldest = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
local expiresIn = window
if #oldest >= 2 then
  expiresIn = math.max(0, tonumber(oldest[2]) + window - now)
end

if blockDuration > 0 and count > limit then
  redis.call('SET', KEYS[2], '1', 'PX', blockDuration)
  redis.call('PEXPIRE', KEYS[1], blockDuration)
  return { count, expiresIn, 1, blockDuration }
end

return { count, expiresIn, 0, 0 }
`;

@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleInit {
  private readonly logger = new Logger(RedisThrottlerStorage.name);

  constructor(@Inject(RATE_LIMIT_REDIS) private readonly redis?: Redis) {}

  isConfigured(): boolean {
    return Boolean(this.redis);
  }

  async checkConnection(): Promise<void> {
    if (!this.redis || this.redis.status !== 'ready') {
      throw new Error('Redis rate-limit storage is unavailable.');
    }
    await this.redis.ping();
  }

  async onModuleInit(): Promise<void> {
    if (!this.redis) return;
    try {
      if (this.redis.status === 'wait') await this.redis.connect();
      await this.redis.ping();
    } catch {
      this.logger.error('Redis is required for distributed rate limiting but is unavailable.');
      throw new Error('Redis rate-limit storage could not establish a connection.');
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    if (!this.redis || this.redis.status !== 'ready') {
      throw new ServiceUnavailableException('سامانهٔ محدودیت درخواست موقتاً در دسترس نیست.');
    }

    const baseKey = `karban:throttle:{${encodeURIComponent(throttlerName)}:${key}}`;
    try {
      const result = await this.redis.eval(
        INCREMENT_SCRIPT,
        2,
        `${baseKey}:hits`,
        `${baseKey}:blocked`,
        String(ttl),
        String(limit),
        String(blockDuration),
        randomUUID(),
      ) as Array<number | string>;
      if (!Array.isArray(result) || result.length !== 4) {
        throw new Error('Redis returned an invalid rate-limit response.');
      }
      const [totalHits, timeToExpire, isBlocked, timeToBlockExpire] = result.map(Number);
      if (![totalHits, timeToExpire, isBlocked, timeToBlockExpire].every(Number.isFinite)) {
        throw new Error('Redis returned non-numeric rate-limit values.');
      }
      return {
        totalHits,
        timeToExpire: Math.max(0, Math.ceil(timeToExpire / 1000)),
        isBlocked: isBlocked === 1,
        timeToBlockExpire: Math.max(0, Math.ceil(timeToBlockExpire / 1000)),
      };
    } catch {
      this.logger.error('Redis rate-limit operation failed; request rejected.');
      throw new ServiceUnavailableException('سامانهٔ محدودیت درخواست موقتاً در دسترس نیست.');
    }
  }
}
