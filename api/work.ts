import type { VercelRequest, VercelResponse } from '@vercel/node';
import { waitUntil } from '@vercel/functions';
import { env } from '../src/config/env';
import { drainQueue } from '../src/bot/pipeline';

// Continues the queue in a fresh invocation (called by the bot itself when a big app needs more than
// one 300 s slice). Answers immediately and keeps working in the background.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!env.cronSecret || req.headers['x-work-key'] !== env.cronSecret) return res.status(401).send('unauthorized');
  waitUntil(drainQueue(255_000).catch((e) => console.error('[work]', e)));
  return res.status(200).json({ ok: true });
}
