import type { VercelRequest, VercelResponse } from '@vercel/node';
import { env } from '../src/config/env';
import { redis } from '../src/redis/client';
import { probe, ranking } from '../src/ai/router';
import { resetPool } from '../src/ai/keyPool';
import { tg } from '../src/bot/keyboards';
import type { Provider } from '../src/ai/types';

const mask = (k: string) => `${k.slice(0, 3)}...(${k.length})`;

// GET /api/diag?key=<CRON_SECRET>  -> health report (no secrets). Also clears key cooldowns.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!env.cronSecret || req.query.key !== env.cronSecret) return res.status(401).send('unauthorized');
  const out: Record<string, unknown> = {};

  out.env = {
    botToken: !!env.botToken,
    redisUrl: !!env.redisUrl,
    redisToken: !!env.redisToken,
    geminiKeys: env.geminiKeys.map(mask),
    groqKeys: env.groqKeys.map(mask),
    sambanovaKeys: env.sambanovaKeys.map(mask),
    huggingfaceKeys: env.huggingfaceKeys.map(mask),
    cohereKeys: env.cohereKeys.map(mask),
    githubToken: env.githubToken ? mask(env.githubToken) : null,
    githubOwner: env.githubOwner,
    githubRepo: env.githubRepo,
  };

  try {
    out.redis = await redis.ping();
    await resetPool();
  } catch (e) {
    out.redis = 'FAIL: ' + (e as Error).message.slice(0, 200);
  }

  for (const p of ['gemini', 'groq', 'sambanova', 'huggingface', 'cohere', 'cerebras', 'openrouter', 'mistral'] as Provider[]) {
    out['ai_' + p] = await probe(p);
  }

  try {
    out.model_ranking = await ranking(); // strongest first: the order in which the bot tries models
  } catch (e) {
    out.model_ranking = 'FAIL: ' + (e as Error).message.slice(0, 150);
  }

  const gh = async (path: string) => {
    try {
      const r = await fetch(`https://api.github.com/repos/${env.githubOwner}/${env.githubRepo}${path}`, {
        headers: { Authorization: `Bearer ${env.githubToken}`, Accept: 'application/vnd.github+json' },
      });
      return r.status;
    } catch (e) {
      return 'FAIL: ' + (e as Error).message.slice(0, 100);
    }
  };
  out.github_repo_status = await gh('');
  out.github_workflow_file_status = await gh('/contents/.github/workflows/build-flutter.yml');

  const me = await tg<{ username: string }>('getMe', {});
  out.telegram_bot = me?.username ?? 'FAIL (bad token?)';

  return res.status(200).json(out);
}
