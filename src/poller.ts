/**
 * Runs the bot WITHOUT a web server: it asks Telegram for new messages (long polling).
 * Meant to run inside .github/workflows/bot.yml, which restarts itself every ~5.5 hours.
 * Progress of every request is saved in Redis, so a restart never loses work.
 */
import { env } from './config/env';
import { redis } from './redis/client';
import { tg } from './bot/keyboards';
import { handleUpdate } from './bot/handlers';
import { drainQueue, pollBuilds } from './bot/pipeline';
import { queueLength } from './redis/queue';

const RUN_MS = Number(process.env.RUN_MINUTES ?? 330) * 60_000; // how long this run lives
const GRACE_MS = 6 * 60_000; // time given to unfinished tasks before exiting
const started = Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

const inflight = new Set<Promise<unknown>>();
function track(p: Promise<unknown>) {
  const t: Promise<unknown> = p.catch((e) => console.error('[task]', e)).finally(() => inflight.delete(t));
  inflight.add(t);
}

let draining = false;
let checkingBuilds = false;
function kickQueue() {
  if (draining) return;
  draining = true;
  track(drainQueue(30 * 60_000).finally(() => (draining = false)));
}
function kickBuilds() {
  if (checkingBuilds) return;
  checkingBuilds = true;
  track(pollBuilds().finally(() => (checkingBuilds = false)));
}

const redact = (m: string) => m.replace(/[A-Za-z0-9_\-:.]{24,}/g, '***');

async function startupFail(msg: string): Promise<never> {
  console.error('STARTUP ERROR:', msg);
  for (const id of env.adminIds) await tg('sendMessage', { chat_id: id, text: '⚠️ فشل تشغيل البوت على GitHub:\n' + redact(msg) }).catch(() => null);
  process.exit(1);
}

async function main() {
  if (!env.botToken) await startupFail('السر TELEGRAM_BOT_TOKEN غير موجود في GitHub Secrets');
  const me = await tg<{ username: string }>('getMe', {});
  if (!me) await startupFail('توكن تيليجرام غير صالح (TELEGRAM_BOT_TOKEN): انسخه من BotFather من جديد');
  try {
    await redis.ping();
  } catch (e) {
    await startupFail('تعذّر الاتصال بـRedis: تحقق من UPSTASH_REDIS_REST_URL و UPSTASH_REDIS_REST_TOKEN. ' + (e as Error).message.slice(0, 160));
  }
  // getUpdates only works while no webhook is registered
  await tg('deleteWebhook', { drop_pending_updates: false });
  let offset = Number((await redis.get<number>('tg:offset')) ?? 0);
  for (const id of env.adminIds) await tg('sendMessage', { chat_id: id, text: '✅ البوت يعمل الآن من GitHub.' }).catch(() => null);
  log('bot started; offset', offset, '; this run lasts', Math.round(RUN_MS / 60_000), 'min');

  // continue whatever the previous run left behind
  kickQueue();
  kickBuilds();

  let lastCheck = Date.now();
  let watchUntil = Date.now() + 30 * 60_000; // check builds often while something is in progress
  let errors = 0;

  while (Date.now() - started < RUN_MS) {
    try {
      const updates = await tg<any[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] });
      if (!updates) {
        await sleep(Math.min(30_000, 2000 * ++errors));
        continue;
      }
      errors = 0;
      for (const u of updates) {
        offset = u.update_id + 1;
        await redis.set('tg:offset', offset);
        try {
          if (await handleUpdate(u)) {
            watchUntil = Date.now() + 90 * 60_000;
            kickQueue();
          }
        } catch (e) {
          console.error('[update]', u.update_id, e);
        }
      }
      // idle: look every 5 minutes (saves Redis commands); busy: every 20 seconds
      const every = Date.now() < watchUntil ? 20_000 : 300_000;
      if (Date.now() - lastCheck > every) {
        lastCheck = Date.now();
        if ((await queueLength()) > 0) kickQueue();
        kickBuilds();
      }
    } catch (e) {
      console.error('[loop]', e);
      await sleep(5000);
    }
  }

  log('time is up: waiting for running tasks');
  await Promise.race([Promise.allSettled([...inflight]), sleep(GRACE_MS)]);
  log('bye (the next run continues from the saved state)');
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
