import type { VercelRequest, VercelResponse } from '@vercel/node';
import { waitUntil } from '@vercel/functions';
import { env } from '../src/config/env';
import { handleUpdate } from '../src/bot/handlers';
import { drainQueue } from '../src/bot/pipeline';
import { tg } from '../src/bot/keyboards';
import { redis } from '../src/redis/client';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // One-time setup: GET /api/webhook?setup=<CRON_SECRET> registers the Telegram webhook.
  if (req.method === 'GET') {
    if (env.cronSecret && req.query.setup === env.cronSecret) {
      const host = req.headers['x-forwarded-host'] ?? req.headers.host;
      const result = await tg('setWebhook', {
        url: `https://${host}/api/webhook`,
        secret_token: env.webhookSecret || undefined,
        allowed_updates: ['message', 'callback_query'],
        drop_pending_updates: true,
      });
      return res.status(200).json({ ok: !!result, url: `https://${host}/api/webhook` });
    }
    return res.status(200).send('ok');
  }

  if (req.method !== 'POST') return res.status(405).send('method not allowed');
  if (env.webhookSecret && req.headers['x-telegram-bot-api-secret-token'] !== env.webhookSecret) {
    return res.status(401).send('unauthorized');
  }

  try {
    // Telegram re-sends an update when it does not get an answer in time: handle each update only once
    const uid = req.body?.update_id;
    if (uid && (await redis.set(`upd:${uid}`, 1, { nx: true, ex: 900 })) !== 'OK') return res.status(200).json({ ok: true, duplicate: true });
    const queued = await handleUpdate(req.body);
    if (queued) waitUntil(drainQueue(250_000).catch((e) => console.error('[drain]', e)));
  } catch (e) {
    console.error('[webhook]', e);
  }
  return res.status(200).json({ ok: true });
}
