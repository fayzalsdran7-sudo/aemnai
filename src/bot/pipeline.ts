import { env, isAdmin } from '../config/env';
import { planApp } from '../ai/planner';
import { generateFiles } from '../ai/generator';
import { fixFiles } from '../ai/fixer';
import { assembleProject, mergeFiles, repoFiles } from '../flutter/template';
import type { AppPlan, ProjectFile } from '../ai/types';
import { scanFiles } from '../safety/moderation';
import { commitFiles, createBranch, dispatchWorkflow, downloadReleaseApk, failedLogs, listRuns, releaseUrl, Run } from '../github/client';
import { Build, Job, clearActive, dequeue, isCancelled, listBuilds, loadProject, removeBuild, requeue, saveBuild, saveProject } from '../redis/queue';
import { pushTurn, saveLastApp } from '../redis/memory';
import { bumpTotal, refundQuota } from '../redis/users';
import { incrStat, logEvent } from '../redis/admin';
import { downloadTgFile, esc, send, sendDocument } from './keyboards';
import { redis } from '../redis/client';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class SafetyError extends Error {}
class TimeLimitError extends Error {}
class CancelledError extends Error {}

async function assertAlive(job: Job) {
  if (await isCancelled(job.id)) throw new CancelledError('cancelled by the user');
}

const PROGRESS_TTL = 6 * 3600;
const planKey = (id: string) => `jobplan:${id}`;
const filesKey = (id: string) => `jobfiles:${id}`;

const BUILD_TIMEOUT_MS = 45 * 60_000;
const NO_RUN_TIMEOUT_MS = 5 * 60_000;

// ---------------------------------------------------------------- jobs
export async function processNextJob(): Promise<boolean> {
  const job = await dequeue();
  if (!job) return false;
  if (await isCancelled(job.id)) {
    await redis.del(planKey(job.id), filesKey(job.id));
    return true; // the user cancelled while it was waiting in the queue
  }
  const startedAt = Date.now();
  // marker so a job killed by the platform time limit can be recovered (see recoverStuckJobs)
  await redis.hset('processing', { [job.id]: { job, startedAt } });
  try {
    await runJob(job, startedAt + env.sliceMs);
  } catch (e) {
    if (e instanceof CancelledError) {
      await redis.del(planKey(job.id), filesKey(job.id));
      return true;
    }
    const err = e as Error;
    console.error('[job]', job.id, err);
    await logEvent(`job ${job.id} failed: ${err.message}`);
    if (isAdmin(job.userId)) await send(job.chatId, `🧪 <code>${esc(err.message.slice(0, 500))}</code>`);
    if (e instanceof TimeLimitError) {
      await failJob(job, 'لم يكتمل إنشاء التطبيق بعد عدة محاولات متتالية. حاول مرة أخرى بعد قليل.');
    } else if (!(e instanceof SafetyError) && job.attempts < 1) {
      await send(job.chatId, '⚠️ حدث خطأ مؤقت، أعيد المحاولة...');
      await requeue({ ...job, attempts: job.attempts + 1 });
    } else {
      await failJob(job, e instanceof SafetyError ? err.message : 'تعذّر إنشاء التطبيق الآن. حاول مرة أخرى لاحقًا أو غيّر الفكرة.');
    }
  } finally {
    await redis.hdel('processing', job.id);
  }
  return true;
}

/** Jobs whose function was killed (no result, no error) are retried once, then failed with a message. */
export async function recoverStuckJobs() {
  const all = await redis.hgetall<Record<string, { job: Job; startedAt: number }>>('processing');
  if (!all) return;
  for (const [id, entry] of Object.entries(all)) {
    if (!entry?.job || Date.now() - entry.startedAt < Math.max(7 * 60_000, env.sliceMs + 4 * 60_000)) continue;
    await redis.hdel('processing', id);
    if (entry.job.attempts < 1) {
      await send(entry.job.chatId, '⚠️ تعطّل الطلب، أعيد المحاولة تلقائيًا...');
      await requeue({ ...entry.job, attempts: entry.job.attempts + 1 });
    } else {
      await failJob(entry.job, 'تعطّل إنشاء التطبيق أكثر من مرة. حاول مرة أخرى بعد قليل.');
    }
  }
}

async function failJob(job: Job, text: string) {
  await incrStat('failures');
  if (!isAdmin(job.userId)) await refundQuota(job.userId);
  await clearActive(job.userId);
  await redis.del(planKey(job.id), filesKey(job.id));
  await send(job.chatId, `❌ ${esc(text)}`);
}

/** Starts a fresh invocation that continues the queue (a function call is limited to 300 s). */
async function triggerWorker() {
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
  if (!host || !env.cronSecret) return;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    await fetch(`https://${host}/api/work`, { method: 'POST', headers: { 'x-work-key': env.cronSecret }, signal: ctrl.signal });
  } catch {
    /* the cron / next webhook will pick the job up */
  } finally {
    clearTimeout(timer);
  }
}

async function runJob(job: Job, sliceDeadline: number) {
  await assertAlive(job);
  // 1) plan (once; kept so continuations and retries do not plan again)
  let plan = await redis.get<AppPlan>(planKey(job.id));
  if (!plan) {
    await send(job.chatId, '🧠 جاري تخطيط التطبيق...');
    plan = await planApp(job.name, job.idea, sliceDeadline + 90_000);
    await redis.set(planKey(job.id), plan, { ex: PROGRESS_TTL });
  }

  // 2) write the files; every finished file is saved so a timeout never loses work
  await assertAlive(job);
  const saved = (await redis.hgetall<Record<string, { c: string }>>(filesKey(job.id))) ?? {};
  const existing: ProjectFile[] = Object.entries(saved).map(([path, v]) => ({ path, content: v.c }));
  if (existing.length === 0 && !job.slices) {
    await send(job.chatId, `🛠 أكتب كود <b>${esc(plan.appName)}</b> (${plan.files.length} ملفات)، قد يستغرق عدة دقائق...`);
  }
  const { files: generated, complete } = await generateFiles(plan, job.idea, sliceDeadline, existing, async (f) => {
    await assertAlive(job);
    await redis.hset(filesKey(job.id), { [f.path]: { c: f.content } });
    await redis.expire(filesKey(job.id), PROGRESS_TTL);
  });
  if (!complete) {
    const slices = (job.slices ?? 0) + 1;
    if (slices > 8) throw new TimeLimitError('too many continuations');
    await send(job.chatId, `⏳ التطبيق كبير، أكمل كتابته (${generated.length}/${plan.files.length} ملفات)...`);
    await requeue({ ...job, slices });
    await triggerWorker();
    return;
  }

  await assertAlive(job);
  const verdict = scanFiles(generated);
  if (!verdict.ok) throw new SafetyError(verdict.reason ?? 'تم رفض الكود المولّد لأسباب أمنية.');

  // optional icon sent by the user
  let icon: ProjectFile | undefined;
  if (job.iconFileId) {
    const data = await downloadTgFile(job.iconFileId).catch(() => null);
    if (data && data.byteLength > 0 && data.byteLength <= 5 * 1024 * 1024) {
      icon = { path: 'assets/icon.jpg', content: Buffer.from(data).toString('base64'), base64: true };
    } else {
      await send(job.chatId, '⚠️ تعذّر تحميل الصورة، سأكمل بدون أيقونة مخصصة.');
    }
  }

  const files = assembleProject(plan, generated, icon);
  const buildId = job.id;
  const branch = `build/${buildId}`;

  // the (binary) icon lives only in the repo; Redis keeps just the text files used by the auto-fixer
  await saveProject(buildId, { plan, files: files.filter((f) => !f.base64) });
  await createBranch(branch);
  await commitFiles(branch, repoFiles(buildId, files), `Add ${plan.appName}`);
  await dispatchWorkflow(branch, buildId);
  await redis.del(planKey(job.id), filesKey(job.id));

  const now = Date.now();
  await saveBuild({ id: buildId, userId: job.userId, chatId: job.chatId, branch, appName: plan.appName, startedAt: now, dispatchedAt: now, fixes: 0 });
  if (await isCancelled(job.id)) {
    await removeBuild(job.id); // cancelled while the build was being started
    return;
  }
  await saveLastApp(job.userId, plan);
  await pushTurn(job.userId, { role: 'assistant', content: `Generated app "${plan.appName}" with features: ${plan.features.join(', ')}` });
  await bumpTotal(job.userId);
  await incrStat('generated');

  await send(
    job.chatId,
    `🚀 تم إنشاء الكود وبدأ بناء الـ APK.\n\n<b>${esc(plan.appName)}</b>\n${esc(plan.description)}\n\nسيصلك ملف التطبيق هنا في المحادثة عند الانتهاء (عادةً 4-8 دقائق).`,
  );
}

/** Process jobs until the time budget runs low. */
export async function drainQueue(budgetMs: number): Promise<number> {
  await recoverStuckJobs().catch((e) => console.error('[recover]', e));
  const start = Date.now();
  let n = 0;
  while (Date.now() - start < budgetMs - 90_000) {
    if (!(await processNextJob())) break;
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- builds
export async function pollBuilds() {
  await recoverStuckJobs().catch((e) => console.error('[recover]', e));
  // one poller at a time, otherwise the user could get duplicate messages
  let locked = false;
  for (let i = 0; i < 4 && !locked; i++) {
    locked = (await redis.set('lock:poll', 1, { nx: true, ex: 60 })) === 'OK';
    if (!locked) await sleep(5000);
  }
  if (!locked) return;
  try {
    for (const b of await listBuilds()) {
      try {
        await checkBuild(b);
      } catch (e) {
        console.error('[build]', b.id, e);
      }
    }
  } finally {
    await redis.del('lock:poll');
  }
}

async function finish(b: Build) {
  await removeBuild(b.id);
  await clearActive(b.userId);
}

async function checkBuild(b: Build) {
  if (Date.now() - b.startedAt > BUILD_TIMEOUT_MS) {
    await send(b.chatId, '⌛ استغرق البناء وقتًا طويلًا وتم إيقافه. جرّب فكرة أبسط.');
    await incrStat('failures');
    return finish(b);
  }

  const run = await findRun(b);
  if (!run) {
    if (Date.now() - b.dispatchedAt > NO_RUN_TIMEOUT_MS) {
      await send(b.chatId, '❌ لم يبدأ البناء. تأكد من إعدادات GitHub لدى المشرف.');
      await incrStat('failures');
      await finish(b);
    }
    return;
  }
  if (run.status !== 'completed') return;

  if (run.conclusion === 'success') {
    await deliverApk(b);
    await incrStat('builds_ok');
    return finish(b);
  }

  if (b.fixes < env.maxFixAttempts) return autoFix(b, run);

  await send(b.chatId, `❌ فشل بناء <b>${esc(b.appName)}</b> بعد ${b.fixes} محاولات إصلاح تلقائية.\n<a href="${run.html_url}">سجل البناء</a>`);
  await incrStat('builds_failed');
  await logEvent(`build ${b.id} failed: ${run.html_url}`);
  await finish(b);
}

/** Sends the APK file itself into the chat; falls back to a download link if that is not possible. */
async function deliverApk(b: Build) {
  const caption = `✅ <b>${esc(b.appName)}</b> جاهز!\n\nافتح الملف ثم اضغط «تثبيت». إذا ظهر تحذير أمان فاسمح بالتثبيت من هذا المصدر.\nلصنع تطبيق آخر أرسل /new`;
  const fileName = (b.appName.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 30) || 'app') + '.apk';
  try {
    const apk = await downloadReleaseApk(b.id);
    if (apk && (await sendDocument(b.chatId, apk.data, fileName, caption))) return;
  } catch (e) {
    console.error('[apk]', e);
  }
  const url = await releaseUrl(b.id);
  await send(b.chatId, `${caption}\n\n📥 <a href="${url}">تحميل APK</a>`);
}

async function findRun(b: Build): Promise<Run | undefined> {
  const runs = await listRuns(b.branch);
  return runs.find((r) => Date.parse(r.created_at) >= b.dispatchedAt - 15_000);
}

async function autoFix(b: Build, run: Run) {
  const stored = await loadProject(b.id);
  if (!stored) {
    await send(b.chatId, '❌ فشل البناء ولا يمكن الإصلاح تلقائيًا.');
    return finish(b);
  }
  await send(b.chatId, `🔧 فشل البناء، أحاول إصلاح الأخطاء تلقائيًا (محاولة ${b.fixes + 1}/${env.maxFixAttempts})...`);
  try {
    const logs = await failedLogs(run.id);
    const changed = await fixFiles(stored.plan, stored.files, logs);
    const merged = mergeFiles(stored.files, changed);
    const verdict = scanFiles(changed);
    if (!verdict.ok) throw new SafetyError(verdict.reason);

    await saveProject(b.id, { plan: stored.plan, files: merged });
    await commitFiles(b.branch, repoFiles(b.id, changed), `Fix attempt ${b.fixes + 1}`);
    await dispatchWorkflow(b.branch, b.id);
    await saveBuild({ ...b, fixes: b.fixes + 1, dispatchedAt: Date.now() });
    await incrStat('auto_fixes');
  } catch (e) {
    console.error('[fix]', e);
    await send(b.chatId, '❌ تعذّر إصلاح الأخطاء تلقائيًا.');
    await incrStat('builds_failed');
    await finish(b);
  }
}
