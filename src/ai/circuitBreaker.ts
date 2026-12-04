import { redis } from '../redis/client';
import type { Provider } from './types';

const THRESHOLD = 3; // failures
const WINDOW_S = 120; // within this window
const OPEN_S = 180; // stay open for

export async function isOpen(p: Provider): Promise<boolean> {
  return (await redis.exists(`cb:open:${p}`)) === 1;
}

export async function recordFailure(p: Provider) {
  const k = `cb:fail:${p}`;
  const n = await redis.incr(k);
  if (n === 1) await redis.expire(k, WINDOW_S);
  if (n >= THRESHOLD) {
    await redis.set(`cb:open:${p}`, 1, { ex: OPEN_S });
    await redis.del(k);
  }
}

export async function recordSuccess(p: Provider) {
  await redis.del(`cb:fail:${p}`);
}
