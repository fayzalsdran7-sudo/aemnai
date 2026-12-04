import { redis } from './client';

export interface User {
  id: number;
  name: string;
  username?: string;
  createdAt: number;
  lastSeen: number;
  banned?: boolean;
  total: number;
}

const key = (id: number) => `user:${id}`;

export async function touchUser(id: number, name: string, username?: string): Promise<User> {
  const existing = await redis.get<User>(key(id));
  const user: User = existing
    ? { ...existing, name, username, lastSeen: Date.now() }
    : { id, name, username, createdAt: Date.now(), lastSeen: Date.now(), total: 0 };
  await redis.set(key(id), user);
  if (!existing) await redis.sadd('users', String(id));
  return user;
}

export const getUser = (id: number) => redis.get<User>(key(id));

export async function setBanned(id: number, banned: boolean): Promise<boolean> {
  const u = await getUser(id);
  if (!u) return false;
  await redis.set(key(id), { ...u, banned });
  return true;
}

export async function bumpTotal(id: number) {
  const u = await getUser(id);
  if (u) await redis.set(key(id), { ...u, total: (u.total ?? 0) + 1 });
}

const quotaKey = (id: number) => `quota:${id}:${new Date().toISOString().slice(0, 10)}`;

export async function useQuota(id: number, limit: number): Promise<{ ok: boolean; used: number }> {
  const k = quotaKey(id);
  const used = await redis.incr(k);
  if (used === 1) await redis.expire(k, 90000);
  if (used > limit) {
    await redis.decr(k);
    return { ok: false, used: limit };
  }
  return { ok: true, used };
}

export async function refundQuota(id: number) {
  const k = quotaKey(id);
  const v = Number((await redis.get<number>(k)) ?? 0);
  if (v > 0) await redis.decr(k);
}

export async function usedToday(id: number): Promise<number> {
  return Number((await redis.get<number>(quotaKey(id))) ?? 0);
}

export async function allUserIds(): Promise<number[]> {
  return ((await redis.smembers('users')) ?? []).map(Number);
}

export const countUsers = () => redis.scard('users');
