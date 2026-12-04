import { redis } from './client';

export const incrStat = (name: string) => redis.hincrby('stats', name, 1);

export async function getStats(): Promise<Record<string, number>> {
  return (await redis.hgetall<Record<string, number>>('stats')) ?? {};
}

export const setMaintenance = (on: boolean) => (on ? redis.set('flag:maintenance', 1) : redis.del('flag:maintenance'));
export async function isMaintenance() {
  return (await redis.exists('flag:maintenance')) === 1;
}

export async function logEvent(msg: string) {
  await redis.lpush('log', { t: Date.now(), msg: msg.slice(0, 300) });
  await redis.ltrim('log', 0, 49);
}

export async function recentLogs(n = 10): Promise<{ t: number; msg: string }[]> {
  return ((await redis.lrange('log', 0, n - 1)) ?? []) as { t: number; msg: string }[];
}
