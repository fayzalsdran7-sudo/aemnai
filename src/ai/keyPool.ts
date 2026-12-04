import { env } from '../config/env';
import { redis } from '../redis/client';
import type { Provider } from './types';

const KEYS: Record<Provider, string[]> = {
  gemini: env.geminiKeys,
  groq: env.groqKeys,
  sambanova: env.sambanovaKeys,
  huggingface: env.huggingfaceKeys,
  cohere: env.cohereKeys,
  cerebras: env.cerebrasKeys,
  openrouter: env.openrouterKeys,
  mistral: env.mistralKeys,
};
const keysFor = (p: Provider) => KEYS[p];
const tag = (k: string) => k.slice(-8);

export const hasKeys = (p: Provider) => keysFor(p).length > 0;

/** Picks a random key that is not cooling down. */
export async function pickKey(p: Provider, model?: string): Promise<string | null> {
  const keys = keysFor(p);
  if (!keys.length) return null;
  const start = Math.floor(Math.random() * keys.length);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[(start + i) % keys.length];
    const all = await redis.exists(`keycool:${p}:${tag(key)}`); // invalid key: every model is blocked
    const one = model ? await redis.exists(`keycool:${p}:${tag(key)}:${model}`) : 0; // rate limit of one model
    if (all === 0 && one === 0) return key;
  }
  return null;
}

export async function cooldownKey(p: Provider, key: string, seconds = 60, model?: string) {
  await redis.set(model ? `keycool:${p}:${tag(key)}:${model}` : `keycool:${p}:${tag(key)}`, 1, { ex: seconds });
}

/** Clears all key cooldowns and open circuits (used by /api/diag). */
export async function resetPool() {
  for (const p of Object.keys(KEYS) as Provider[]) {
    await redis.del(`cb:open:${p}`, `cb:fail:${p}`);
    for (const k of KEYS[p]) await redis.del(`keycool:${p}:${tag(k)}`);
  }
}
