import type { VercelRequest, VercelResponse } from '@vercel/node';
import { env } from '../src/config/env';
import { drainQueue, pollBuilds } from '../src/bot/pipeline';

// Called by Vercel Cron (sends "Authorization: Bearer $CRON_SECRET") or any external pinger.
export default async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = req.headers.authorization === `Bearer ${env.cronSecret}` || req.query.key === env.cronSecret;
  if (!env.cronSecret || !auth) return res.status(401).send('unauthorized');

  try {
    const processed = await drainQueue(240_000);
    await pollBuilds();
    return res.status(200).json({ ok: true, processed });
  } catch (e) {
    console.error('[cron]', e);
    return res.status(500).json({ ok: false });
  }
}
