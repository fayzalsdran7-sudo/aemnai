import { redis } from './client';
import type { AppPlan } from '../ai/types';

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
}

const MAX_TURNS = 10;
const k = (id: number) => `mem:${id}`;

export async function pushTurn(userId: number, turn: Turn) {
  await redis.rpush(k(userId), turn);
  await redis.ltrim(k(userId), -MAX_TURNS, -1);
  await redis.expire(k(userId), 7 * 86400);
}

export async function getTurns(userId: number): Promise<Turn[]> {
  return ((await redis.lrange(k(userId), 0, -1)) ?? []) as Turn[];
}

export async function clearMemory(userId: number) {
  await redis.del(k(userId), `lastapp:${userId}`);
}

export const saveLastApp = (userId: number, plan: AppPlan) => redis.set(`lastapp:${userId}`, plan, { ex: 7 * 86400 });
export const getLastApp = (userId: number) => redis.get<AppPlan>(`lastapp:${userId}`);

// guided "new app" conversation: name -> description -> icon
export interface Flow {
  step: 'name' | 'desc' | 'icon';
  name?: string;
  desc?: string;
}
export const getFlow = (id: number) => redis.get<Flow>(`flow:${id}`);
export const setFlow = (id: number, f: Flow) => redis.set(`flow:${id}`, f, { ex: 3600 });
export const clearFlow = (id: number) => redis.del(`flow:${id}`);
