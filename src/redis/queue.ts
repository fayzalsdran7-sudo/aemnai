import { redis } from './client';
import type { ProjectFile, AppPlan } from '../ai/types';

export interface Job {
  id: string;
  userId: number;
  chatId: number;
  idea: string;
  name: string;
  iconFileId?: string;
  createdAt: number;
  attempts: number;
  /** how many times the generation was continued in a fresh invocation */
  slices?: number;
}

export interface Build {
  id: string;
  userId: number;
  chatId: number;
  branch: string;
  appName: string;
  pkg?: string;
  startedAt: number;
  dispatchedAt: number;
  fixes: number;
}

const QUEUE = 'queue:jobs';
const BUILDS = 'builds';

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const enqueue = (job: Job) => redis.rpush(QUEUE, job);
export const requeue = (job: Job) => redis.lpush(QUEUE, job);
export const dequeue = () => redis.lpop<Job>(QUEUE);
export const queueLength = () => redis.llen(QUEUE);

// one active request per user
export const setActive = (userId: number, jobId: string) => redis.set(`active:${userId}`, { jobId }, { ex: 7200 });
export const clearActive = (userId: number) => redis.del(`active:${userId}`);
export async function hasActive(userId: number) {
  return (await redis.exists(`active:${userId}`)) === 1;
}

export const saveBuild = (b: Build) => redis.hset(BUILDS, { [b.id]: b });
export const removeBuild = (id: string) => redis.hdel(BUILDS, id);
export async function listBuilds(): Promise<Build[]> {
  const all = await redis.hgetall<Record<string, Build>>(BUILDS);
  return all ? Object.values(all) : [];
}

export interface StoredProject {
  plan: AppPlan;
  files: ProjectFile[];
}
export const saveProject = (id: string, p: StoredProject) => redis.set(`project:${id}`, p, { ex: 86400 });
export const loadProject = (id: string) => redis.get<StoredProject>(`project:${id}`);

// ---- cancelling a request that is being created
export async function activeJobId(userId: number): Promise<string | null> {
  const a = await redis.get<{ jobId: string }>(`active:${userId}`);
  return a?.jobId ?? null;
}
export const requestCancel = (jobId: string) => redis.set(`cancel:${jobId}`, 1, { ex: 86400 });
export async function isCancelled(jobId: string) {
  return (await redis.exists(`cancel:${jobId}`)) === 1;
}

/** Cancels the user's running request. `refund` is true when no build had started yet. */
export async function cancelActive(userId: number): Promise<{ cancelled: boolean; refund: boolean }> {
  const id = await activeJobId(userId);
  if (!id) return { cancelled: false, refund: false };
  await requestCancel(id);
  const hadBuild = (await listBuilds()).some((b) => b.id === id);
  if (hadBuild) await removeBuild(id);
  await clearActive(userId);
  return { cancelled: true, refund: !hadBuild };
}
