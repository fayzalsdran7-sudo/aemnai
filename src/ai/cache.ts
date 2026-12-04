import { createHash } from 'crypto';
import { redis } from '../redis/client';

export const hashKey = (...parts: string[]) =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);

// values are wrapped in an object so Upstash auto-JSON never mangles raw text
export async function getCache(key: string): Promise<string | null> {
  const v = await redis.get<{ v: string }>(`cache:${key}`);
  return v?.v ?? null;
}

export async function setCache(key: string, text: string, ttl = 6 * 3600) {
  await redis.set(`cache:${key}`, { v: text }, { ex: ttl });
}
