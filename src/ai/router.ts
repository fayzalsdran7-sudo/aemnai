import { env } from '../config/env';
import { redis } from '../redis/client';
import { cooldownKey, hasKeys, pickKey } from './keyPool';
import { isOpen, recordFailure, recordSuccess } from './circuitBreaker';
import { getCache, hashKey, setCache } from './cache';
import { AIResult, CallOptions, HttpError, Provider, SliceTimeoutError } from './types';

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs = 90_000): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!r.ok) throw new HttpError(r.status, (await r.text()).slice(0, 300));
    return (await r.json()) as any;
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url: string, headers: Record<string, string>): Promise<any> {
  const r = await fetch(url, { headers });
  if (!r.ok) throw new HttpError(r.status, (await r.text()).slice(0, 300));
  return (await r.json()) as any;
}

// ---------------------------------------------------------------- model discovery + ranking
// Free-tier model names change often, so unless GEMINI_MODEL / GROQ_MODEL / ... is set we ask each
// provider which models the key can use and rank ALL of them (every provider together) from the
// strongest to the weakest. A request goes to the strongest model first and falls back down the list.
const FIXED_MODEL: Record<Provider, string> = {
  gemini: env.geminiModel,
  groq: env.groqModel,
  sambanova: env.sambanovaModel,
  huggingface: env.huggingfaceModel,
  cohere: env.cohereModel,
  cerebras: env.cerebrasModel,
  openrouter: env.openrouterModel,
  mistral: env.mistralModel,
};

const COMPAT: Record<Exclude<Provider, 'gemini'>, { url: string; modelsUrl: string }> = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', modelsUrl: 'https://api.groq.com/openai/v1/models' },
  sambanova: { url: 'https://api.sambanova.ai/v1/chat/completions', modelsUrl: 'https://api.sambanova.ai/v1/models' },
  huggingface: { url: 'https://router.huggingface.co/v1/chat/completions', modelsUrl: 'https://router.huggingface.co/v1/models' },
  cohere: { url: 'https://api.cohere.ai/compatibility/v1/chat/completions', modelsUrl: 'https://api.cohere.ai/compatibility/v1/models' },
  cerebras: { url: 'https://api.cerebras.ai/v1/chat/completions', modelsUrl: 'https://api.cerebras.ai/v1/models' },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', modelsUrl: 'https://openrouter.ai/api/v1/models' },
  mistral: { url: 'https://api.mistral.ai/v1/chat/completions', modelsUrl: 'https://api.mistral.ai/v1/models' },
};

/** Strength tiers for CODE generation (first match wins). Higher = stronger. */
const TIERS: [RegExp, number][] = [
  [/gemini-[\d.]+-pro/i, 98],
  [/gemini-[\d.]+-flash(?!-lite)/i, 94],
  [/deepseek.*(v3\.[1-9]|v[4-9]|r1(?!.*distill))/i, 93],
  [/qwen.*coder/i, 92],
  [/gpt-oss-120b/i, 90],
  [/deepseek/i, 88],
  [/kimi/i, 87],
  [/qwen3?.*(235|480|max)/i, 86],
  [/llama-?4.*maverick|llama-?3\.1-?405b/i, 85],
  [/minimax/i, 84],
  [/glm/i, 82],
  [/command-a/i, 80],
  [/llama-?3\.3-?70b/i, 76],
  [/mistral-(large|medium)|codestral|devstral/i, 74],
  [/qwen/i, 70],
  [/gpt-oss-20b/i, 66],
  [/llama-?4/i, 64],
  [/command-r/i, 60],
  [/mistral-small/i, 58],
  [/gemini.*lite/i, 56],
];
const NOT_CHAT = /whisper|guard|tts|embed|moderation|playai|orpheus|ocr|image|rerank|transcri|speech|audio|safeguard|translate|classif|live|robotics|computer-use|veo|imagen/i;

export function scoreModel(id: string): number {
  let base = 30;
  for (const [re, s] of TIERS) {
    if (re.test(id)) {
      base = s;
      break;
    }
  }
  const gv = id.match(/gemini-([\d.]+)/);
  if (gv) base += parseFloat(gv[1]) * 0.5 - (/preview|exp/.test(id) ? 0.2 : 0); // newer Gemini first, stable before preview
  return base;
}

type Slot = { p: Provider; model: string; score: number };

async function banModel(p: Provider, model: string) {
  await redis.sadd(`badmodels:${p}`, model);
  await redis.expire(`badmodels:${p}`, 86400);
  await redis.del(`models:${p}`);
}

/** Usable models of one provider, strongest first (cached for an hour). */
async function modelList(p: Provider, key: string): Promise<string[]> {
  if (FIXED_MODEL[p]) return [FIXED_MODEL[p]];
  const cached = await redis.get<{ ids: string[] }>(`models:${p}`);
  if (cached?.ids?.length) return cached.ids;

  const bad = new Set(((await redis.smembers(`badmodels:${p}`)) ?? []) as string[]);
  let ids: string[];
  if (p === 'gemini') {
    const d = await getJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { 'x-goog-api-key': key });
    ids = (d.models ?? [])
      .filter((m: any) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m: any) => String(m.name).replace(/^models\//, ''))
      .filter((id: string) => id.startsWith('gemini'));
  } else {
    const d = await getJson(COMPAT[p].modelsUrl, { Authorization: `Bearer ${key}` });
    ids = (d.data ?? []).map((m: any) => String(m.id));
    if (p === 'openrouter') ids = ids.filter((id) => id.endsWith(':free'));
  }
  ids = ids
    .filter((id) => !NOT_CHAT.test(id) && !bad.has(id))
    .map((id) => ({ id, s: scoreModel(id) }))
    .sort((a, b) => b.s - a.s)
    .map((x) => x.id)
    .slice(0, 6);
  if (!ids.length) throw new HttpError(502, `no usable model found for ${p}`);
  await redis.set(`models:${p}`, { ids }, { ex: 3600 });
  return ids;
}

/** Every (provider, model) we can try, ordered from the strongest to the weakest. */
async function buildSlots(): Promise<Slot[]> {
  const perProvider = await Promise.all(
    PROVIDERS.map(async (p): Promise<Slot[]> => {
      if (!hasKeys(p) || (await isOpen(p))) return [];
      try {
        const key = (await pickKey(p)) ?? ALL_KEYS[p][0];
        const ids = await modelList(p, key);
        return ids.slice(0, 3).map((model) => ({ p, model, score: scoreModel(model) }));
      } catch (e) {
        console.error(`[ai] cannot list models of ${p}:`, (e as Error).message);
        return [];
      }
    }),
  );
  return perProvider.flat().sort((a, b) => b.score - a.score);
}

export async function ranking(): Promise<string[]> {
  return (await buildSlots()).map((s) => `${s.p}/${s.model} (${s.score.toFixed(1)})`);
}

// ---------------------------------------------------------------- provider calls
async function callGemini(key: string, model: string, o: CallOptions): Promise<string> {
  const data = await postJson(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    { 'x-goog-api-key': key },
    {
      systemInstruction: { parts: [{ text: o.system }] },
      contents: o.messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
      generationConfig: {
        temperature: o.temperature ?? 0.4,
        maxOutputTokens: o.maxTokens ?? 8000,
        ...(o.json ? { responseMimeType: 'application/json' } : {}),
      },
    },
    o.timeoutMs,
  );
  const text = (data?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? '').join('');
  if (!text) throw new HttpError(502, 'empty gemini response');
  return text;
}

// Groq, SambaNova, Hugging Face, Cohere, Cerebras, OpenRouter and Mistral all speak the OpenAI chat format.
async function callCompat(p: Exclude<Provider, 'gemini'>, key: string, model: string, o: CallOptions): Promise<string> {
  const cfg = COMPAT[p];
  const base = { model, messages: [{ role: 'system', content: o.system }, ...o.messages], temperature: o.temperature ?? 0.4 };
  const attempts = [
    { ...base, max_tokens: o.maxTokens ?? 8000, ...(o.json ? { response_format: { type: 'json_object' } } : {}) },
    { ...base, max_tokens: Math.min(o.maxTokens ?? 8000, 8000) }, // relaxed retry if the model rejects JSON mode / the token limit
  ];
  let data: any;
  for (let i = 0; i < attempts.length; i++) {
    try {
      data = await postJson(cfg.url, { Authorization: `Bearer ${key}` }, attempts[i], o.timeoutMs);
      break;
    } catch (e) {
      if (!(e instanceof HttpError) || e.status !== 400 || i === attempts.length - 1) throw e;
    }
  }
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new HttpError(502, `empty ${p} response`);
  return text as string;
}

const PROVIDERS: Provider[] = ['gemini', 'groq', 'sambanova', 'huggingface', 'cohere', 'cerebras', 'mistral', 'openrouter'];

export async function callAI(o: CallOptions): Promise<AIResult> {
  const ck = o.cacheTtl ? hashKey(o.system, JSON.stringify(o.messages), String(!!o.json)) : null;
  if (ck) {
    const hit = await getCache(ck);
    if (hit) return { text: hit, provider: 'cache', cached: true };
  }

  const slots = await buildSlots();
  if (!slots.length) throw new Error('No AI model available (no keys, or every provider is temporarily disabled)');

  let lastErr: unknown = new Error('no AI provider configured');
  for (const s of slots) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const key = await pickKey(s.p, s.model);
      if (!key) break;
      const left = o.deadline ? o.deadline - Date.now() : Infinity;
      if (left < 20_000) throw new SliceTimeoutError('AI time budget of this invocation is used up');
      const opts: CallOptions = { ...o, timeoutMs: Math.min(90_000, left - 5_000) };
      try {
        const text = s.p === 'gemini' ? await callGemini(key, s.model, opts) : await callCompat(s.p, key, s.model, opts);
        await recordSuccess(s.p);
        if (ck) await setCache(ck, text, o.cacheTtl);
        return { text, provider: s.p, model: s.model };
      } catch (e) {
        lastErr = e;
        const status = e instanceof HttpError ? e.status : 0;
        const msg = (e as Error).message;
        console.error(`[ai] ${s.p}/${s.model} failed (${status}):`, msg.slice(0, 200));
        if (status === 404 || /model.{0,40}(not found|does not exist|decommission|no longer|not supported)|model_not_found/i.test(msg)) {
          await banModel(s.p, s.model); // unusable with this key: skip it for a day
          break;
        }
        if (status === 429) {
          await cooldownKey(s.p, key, 60, s.model); // rate limit of this model only; try another key, then the next model
          continue;
        }
        if (status === 401 || status === 403) {
          await cooldownKey(s.p, key, 3600);
          continue;
        }
        if (status === 400 || status === 413) break; // request not accepted by this model: try the next one
        await recordFailure(s.p);
        break;
      }
    }
  }
  throw new Error(`All AI models failed: ${(lastErr as Error).message}`);
}

const ALL_KEYS: Record<Provider, string[]> = {
  gemini: env.geminiKeys,
  groq: env.groqKeys,
  sambanova: env.sambanovaKeys,
  huggingface: env.huggingfaceKeys,
  cohere: env.cohereKeys,
  cerebras: env.cerebrasKeys,
  openrouter: env.openrouterKeys,
  mistral: env.mistralKeys,
};

/** Diagnostics: one tiny real call with the strongest model of a provider. */
export async function probe(p: Provider): Promise<string> {
  const keys = ALL_KEYS[p];
  if (!keys.length) return 'no key configured';
  const o: CallOptions = { system: 'Reply with a JSON object {"ok":true}', messages: [{ role: 'user', content: 'ping' }], json: true, maxTokens: 50 };
  try {
    const model = (await modelList(p, keys[0]))[0];
    const t = p === 'gemini' ? await callGemini(keys[0], model, o) : await callCompat(p as Exclude<Provider, 'gemini'>, keys[0], model, o);
    return `OK (${model}): ` + t.slice(0, 60);
  } catch (e) {
    return 'FAIL: ' + (e as Error).message.slice(0, 250);
  }
}

/** Extracts the first JSON object from a model response (handles ``` fences). */
export function extractJson<T = any>(text: string): T {
  const clean = text.replace(/```(?:json)?/gi, '').trim();
  const start = clean.indexOf('{');
  const end = clean.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('AI did not return JSON');
  return JSON.parse(clean.slice(start, end + 1)) as T;
}
