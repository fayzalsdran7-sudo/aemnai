import { env, isAdmin } from '../config/env';
import { ADMIN_COMMANDS, handleAdminCallback, handleAdminCommand } from './adminHandlers';
import { IDEAS, findIdea, randomIdea } from './ideas';
import {
  answerCb, busyKeyboard, confirmCancelKeyboard, descDoneKeyboard, esc, ideasKeyboard, isMember, joinKeyboard, mainMenu, pendingKeyboard, restartKeyboard, send, skipKeyboard,
} from './keyboards';
import { MAX_IDEA, checkIdea, checkName } from '../safety/moderation';
import { Job, cancelActive, enqueue, hasActive, newId, queueLength, setActive } from '../redis/queue';
import { Flow, clearFlow, clearMemory, getFlow, setFlow } from '../redis/memory';
import { incrStat, isMaintenance } from '../redis/admin';
import { User, refundQuota, touchUser, usedToday, useQuota } from '../redis/users';
import { redis } from '../redis/client';

const HELP = `❓ <b>كيف أستخدم البوت؟</b>

1️⃣ أرسل /new وأخبرني باسم التطبيق
2️⃣ ثم وصفه بالتفصيل (يمكنك إرسال أكثر من رسالة ثم الضغط على «التالي»)
3️⃣ ثم صورة التطبيق (تصبح أيقونته) أو تخطَّ هذه الخطوة
4️⃣ أكتب الكود وأبني التطبيق، ويصلك ملف الـAPK هنا في المحادثة

<b>الأوامر</b>
/new — تطبيق جديد
/ideas — أفكار جاهزة
/cancel — إلغاء الطلب الحالي
/status — حالتي وحدّي اليومي
/clear — مسح الذاكرة`;

const ASK_NAME = '✨ ما <b>اسم التطبيق</b>؟ (اسم قصير، حتى 30 حرفًا، في سطر واحد)';
const ASK_DESC = `📝 اكتب <b>وصف التطبيق</b> بالتفصيل: ماذا يفعل؟ ما شاشاته ومميزاته؟\nيمكنك إرسال أكثر من رسالة (حتى ${MAX_IDEA} حرف)، وعند الانتهاء اضغط «التالي».`;
const ASK_ICON = '🖼 أرسل <b>صورة التطبيق</b> (تصبح أيقونته)، أو اضغط تخطي.';
const BUSY_Q = '⏳ لديك طلب قيد الإنشاء الآن.\n\nهل تريد <b>متابعة الإنشاء الحالي</b> أم <b>إلغاءه وبدء تطبيق جديد</b>؟';
const askBusy = (chatId: number) => send(chatId, BUSY_Q, busyKeyboard());

/** Largest photo, or an image sent as a file (max 5 MB). */
function imageFileId(m: any): string | undefined {
  if (Array.isArray(m.photo) && m.photo.length) return m.photo[m.photo.length - 1].file_id;
  const d = m.document;
  if (d && String(d.mime_type ?? '').startsWith('image/') && (d.file_size ?? 0) <= 5 * 1024 * 1024) return d.file_id;
  return undefined;
}

const cleanName = (t: string) => t.replace(/[^\p{L}\p{N} _.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 30);

/** Returns true when a job was queued (caller then starts the worker). */
export async function handleUpdate(update: any): Promise<boolean> {
  if (update.callback_query) return onCallback(update.callback_query);
  const m = update.message;
  if (!m || m.chat?.type !== 'private') return false;
  const imageId = imageFileId(m);
  if (!m.text && !imageId) return false;

  const from = m.from;
  const user = await touchUser(from.id, [from.first_name, from.last_name].filter(Boolean).join(' '), from.username);
  if (user.banned) {
    await send(m.chat.id, '🚫 تم حظر حسابك من استخدام البوت.');
    return false;
  }
  if (!(await passesSub(m.chat.id, user.id))) return false;

  const text: string = (m.text ?? '').trim();
  if (text.startsWith('/')) return onCommand(m.chat.id, user, text);
  return onFlow(m.chat.id, user, text, imageId);
}

/** Forced channel subscription (admins are exempt). */
async function passesSub(chatId: number, userId: number): Promise<boolean> {
  if (isAdmin(userId) || !env.forceSubChannel) return true;
  const st = await isMember(userId);
  if (st === 'yes') return true;
  if (st === 'error') {
    await send(chatId, '⚠️ تعذّر التحقق من الاشتراك حاليًا، حاول بعد قليل.');
    // warn the admins once per hour: the bot must be an admin of the channel to check subscriptions
    if ((await redis.set('warn:sub', 1, { nx: true, ex: 3600 })) === 'OK') {
      for (const id of env.adminIds) {
        await send(id, `⚠️ البوت لا يستطيع فحص الاشتراك في ${esc(env.forceSubChannel)}. أضفه كـ«أدمن» في القناة.`);
      }
    }
    return false;
  }
  await send(chatId, `📢 للاستخدام يجب الاشتراك في قناتنا ${esc(env.forceSubChannel)} أولًا، ثم اضغط «تحققت».`, joinKeyboard());
  return false;
}

async function onCommand(chatId: number, user: User, text: string): Promise<boolean> {
  const [raw, ...rest] = text.split(/\s+/);
  const cmd = raw.split('@')[0].toLowerCase();
  const args = rest.join(' ');

  if (ADMIN_COMMANDS.includes(cmd)) {
    if (isAdmin(user.id)) await handleAdminCommand(chatId, cmd, args);
    return false;
  }

  switch (cmd) {
    case '/start':
      await send(
        chatId,
        `👋 أهلًا <b>${esc(user.name)}</b>!\n\nأحوّل فكرتك إلى تطبيق Android حقيقي (APK) ويصلك الملف هنا في المحادثة.\n📢 قناتنا: ${esc(env.forceSubChannel || '')}\n\nاضغط «تطبيق جديد» للبدء 👇`,
        mainMenu(),
      );
      return false;
    case '/help':
      await send(chatId, HELP, mainMenu());
      return false;
    case '/new':
      return startFlow(chatId, user);
    case '/cancel': {
      const hadFlow = !!(await getFlow(user.id));
      await clearFlow(user.id);
      await redis.del(`pending:${user.id}`);
      if (await hasActive(user.id)) {
        await send(chatId, '⚠️ لديك طلب قيد الإنشاء. هل تريد إلغاءه؟ سيضيع ما عملتُه.', confirmCancelKeyboard());
      } else {
        await send(chatId, hadFlow ? '✅ تم إلغاء الطلب الحالي.' : 'لا يوجد طلب مفتوح.');
      }
      return false;
    }
    case '/ideas':
      await send(chatId, '💡 اختر فكرة جاهزة:', ideasKeyboard(IDEAS));
      return false;
    case '/status':
      await sendStatus(chatId, user);
      return false;
    case '/clear':
      await clearMemory(user.id);
      await clearFlow(user.id);
      await send(chatId, '🧹 تم مسح الذاكرة.');
      return false;
    default:
      await send(chatId, 'أمر غير معروف. جرّب /help');
      return false;
  }
}

async function sendStatus(chatId: number, user: User) {
  const [used, q, active] = await Promise.all([usedToday(user.id), queueLength(), hasActive(user.id)]);
  await send(
    chatId,
    `📊 <b>حالتك</b>\n• استخدمت اليوم: <b>${used}/${env.dailyLimit}</b>\n• إجمالي تطبيقاتك: <b>${user.total ?? 0}</b>\n• طلب قيد التنفيذ: <b>${active ? 'نعم' : 'لا'}</b>\n• الطابور حاليًا: <b>${q}</b>`,
  );
}

// ------------------------------------------------------------------ guided creation: name -> description -> image
/** Asks again for whatever the current step needs. */
async function askStep(chatId: number, flow: Flow) {
  if (flow.step === 'name') return send(chatId, ASK_NAME);
  if (flow.step === 'desc') {
    return flow.desc
      ? send(chatId, `📝 الوصف الحالي: ${flow.desc.length} حرف. أرسل المزيد لإضافته، أو اضغط «التالي».`, descDoneKeyboard())
      : send(chatId, ASK_DESC);
  }
  return send(chatId, ASK_ICON, skipKeyboard());
}

async function startFlow(chatId: number, user: User, force = false): Promise<boolean> {
  if (await hasActive(user.id)) {
    await askBusy(chatId);
    return false;
  }
  const cur = await getFlow(user.id);
  if (cur && !force) {
    await send(
      chatId,
      `لديك تطبيق قيد الإعداد${cur.name ? ` (<b>${esc(cur.name)}</b>)` : ''}.\nهل تريد البدء بتطبيق جديد (سيُحذف ما أدخلتَه) أم إكمال الحالي؟`,
      restartKeyboard(),
    );
    return false;
  }
  await setFlow(user.id, { step: 'name' });
  await send(chatId, ASK_NAME);
  return false;
}

async function onFlow(chatId: number, user: User, text: string, imageId?: string): Promise<boolean> {
  const flow = await getFlow(user.id);

  if (!flow) {
    // a request is being built: a stray message must NOT become a new app name
    if (await hasActive(user.id)) {
      await askBusy(chatId);
      return false;
    }
    if (!text) {
      await send(chatId, 'أرسل /new لبدء إنشاء تطبيق جديد.');
      return false;
    }
    if (text.length < 15) {
      await send(chatId, 'لإنشاء تطبيق جديد اضغط /new');
      return false;
    }
    // longer free text: never guess, ask first
    await redis.set(`pending:${user.id}`, { t: text.slice(0, MAX_IDEA) }, { ex: 3600 });
    await send(chatId, 'هل تريد إنشاء <b>تطبيق جديد</b> وجعل رسالتك هذه وصفًا له؟', pendingKeyboard());
    return false;
  }

  if (flow.step === 'name') {
    const raw = text.trim();
    if (!raw || raw.length > 30 || raw.includes('\n') || raw.split(/\s+/).length > 4) {
      await send(chatId, `⚠️ الاسم يجب أن يكون قصيرًا (حتى 30 حرفًا) وفي سطر واحد. الوصف يأتي بعد الاسم.\n\n${ASK_NAME}`);
      return false;
    }
    const name = cleanName(raw);
    const v = checkName(name);
    if (!name || !v.ok) {
      await send(chatId, `⚠️ ${esc(v.reason ?? 'اكتب اسمًا قصيرًا للتطبيق.')}\n\n${ASK_NAME}`);
      return false;
    }
    if (flow.desc) {
      await setFlow(user.id, { step: 'icon', name, desc: flow.desc });
      await send(chatId, ASK_ICON, skipKeyboard());
    } else {
      await setFlow(user.id, { step: 'desc', name });
      await send(chatId, ASK_DESC);
    }
    return false;
  }

  if (flow.step === 'desc') {
    if (!text) {
      await send(chatId, ASK_DESC);
      return false;
    }
    // the description can arrive in several messages (Telegram limits one message to 4096 characters)
    const desc = flow.desc ? `${flow.desc}\n${text}` : text;
    if (desc.length > MAX_IDEA) {
      await send(chatId, `⚠️ الوصف طويل جدًا (الحد ${MAX_IDEA} حرف). اضغط «التالي» لاعتماد ما أُرسل، أو اختصر.`, descDoneKeyboard());
      return false;
    }
    await setFlow(user.id, { step: 'desc', name: flow.name, desc });
    await send(chatId, `✅ استلمت الوصف (${desc.length} حرف). أرسل المزيد لإضافته، أو اضغط «التالي».`, descDoneKeyboard());
    return false;
  }

  // step === 'icon'
  if (imageId) return startBuild(chatId, user, flow, imageId);
  if (/^(تخطي|تخطى|skip)$/i.test(text)) return startBuild(chatId, user, flow, undefined);
  await send(chatId, ASK_ICON, skipKeyboard());
  return false;
}

async function startBuild(chatId: number, user: User, flow: Flow, iconFileId?: string): Promise<boolean> {
  if (!flow.name || !flow.desc) {
    await clearFlow(user.id);
    await send(chatId, 'حدث خلل بسيط، ابدأ من جديد بـ /new');
    return false;
  }
  if ((await isMaintenance()) && !isAdmin(user.id)) {
    await send(chatId, '🛠 البوت في وضع الصيانة حاليًا، حاول لاحقًا.');
    return false;
  }
  if (await hasActive(user.id)) {
    await askBusy(chatId);
    return false;
  }
  if (!isAdmin(user.id)) {
    const quota = await useQuota(user.id, env.dailyLimit);
    if (!quota.ok) {
      await send(chatId, `🚦 وصلت لحدك اليومي (${env.dailyLimit} تطبيقات). عد غدًا!`);
      return false;
    }
  }

  const job: Job = { id: newId(), userId: user.id, chatId, idea: flow.desc, name: flow.name, iconFileId, createdAt: Date.now(), attempts: 0 };
  await clearFlow(user.id);
  await setActive(user.id, job.id);
  await enqueue(job);
  await incrStat('requests');
  await send(
    chatId,
    `✅ استلمت طلبك!\n\n📱 الاسم: <b>${esc(flow.name)}</b>\n🖼 الصورة: <b>${iconFileId ? 'تم استلامها' : 'بدون'}</b>\n📍 ترتيبك في الطابور: <b>${await queueLength()}</b>`,
  );
  return true;
}

// ------------------------------------------------------------------ callbacks
async function onCallback(cb: any): Promise<boolean> {
  const chatId: number | undefined = cb.message?.chat?.id;
  const data: string = cb.data ?? '';
  await answerCb(cb.id);
  if (!chatId) return false;

  const from = cb.from;
  const user = await touchUser(from.id, [from.first_name, from.last_name].filter(Boolean).join(' '), from.username);
  if (user.banned) return false;

  if (data === 'sub:check') {
    if (isAdmin(user.id) || (await isMember(user.id)) === 'yes') {
      await send(chatId, '✅ شكرًا لاشتراكك! اضغط «تطبيق جديد» للبدء 👇', mainMenu());
    } else {
      await send(chatId, '⚠️ لم أجدك مشتركًا بعد. اشترك ثم اضغط «تحققت».', joinKeyboard());
    }
    return false;
  }
  if (!(await passesSub(chatId, user.id))) return false;

  if (data.startsWith('admin:')) {
    if (isAdmin(user.id)) await handleAdminCallback(chatId, data);
    return false;
  }
  switch (data) {
    case 'menu:new':
      return startFlow(chatId, user);
    case 'menu:ideas':
      await send(chatId, '💡 اختر فكرة جاهزة:', ideasKeyboard(IDEAS));
      return false;
    case 'menu:status':
      await sendStatus(chatId, user);
      return false;
    case 'menu:help':
      await send(chatId, HELP);
      return false;
    case 'busy:keep':
      await send(chatId, '👍 تمام، أكمل الإنشاء الحالي وسيصلك الملف هنا عند اكتماله.');
      return false;
    case 'busy:cancel':
      await send(chatId, '⚠️ هل أنت متأكد من إلغاء الطلب الحالي؟ سيضيع ما عملتُه.', confirmCancelKeyboard());
      return false;
    case 'busy:cancel2': {
      const r = await cancelActive(user.id);
      if (r.cancelled && r.refund && !isAdmin(user.id)) await refundQuota(user.id);
      await send(chatId, r.cancelled ? '🛑 تم إلغاء الطلب الحالي.' : 'لا يوجد طلب قيد الإنشاء.');
      return startFlow(chatId, user, true);
    }
    case 'flow:restart':
      await clearFlow(user.id);
      return startFlow(chatId, user, true);
    case 'flow:resume': {
      const flow = await getFlow(user.id);
      if (flow) await askStep(chatId, flow);
      else await send(chatId, 'لا يوجد طلب مفتوح. اضغط /new لبدء تطبيق جديد.');
      return false;
    }
    case 'flow:descdone': {
      const flow = await getFlow(user.id);
      if (flow?.step !== 'desc' || !flow.desc) return false;
      const v = checkIdea(flow.desc);
      if (!v.ok) {
        await send(chatId, `⚠️ ${esc(v.reason ?? 'الوصف غير مقبول')}\n\nأرسل وصفًا أوضح.`);
        return false;
      }
      await setFlow(user.id, { step: 'icon', name: flow.name, desc: flow.desc });
      await send(chatId, ASK_ICON, skipKeyboard());
      return false;
    }
    case 'flow:skip': {
      const flow = await getFlow(user.id);
      if (flow?.step === 'icon') return startBuild(chatId, user, flow, undefined);
      return false;
    }
    case 'flow:usepending': {
      if (await hasActive(user.id)) {
        await askBusy(chatId);
        return false;
      }
      const p = await redis.get<{ t: string }>(`pending:${user.id}`);
      if (!p?.t) {
        await send(chatId, 'انتهت صلاحية الرسالة. اضغط /new للبدء.');
        return false;
      }
      const v = checkIdea(p.t);
      if (!v.ok) {
        await send(chatId, `⚠️ ${esc(v.reason ?? 'الوصف غير مقبول')}`);
        return false;
      }
      await redis.del(`pending:${user.id}`);
      await setFlow(user.id, { step: 'name', desc: p.t });
      await send(chatId, ASK_NAME);
      return false;
    }
    case 'flow:dismiss':
      await redis.del(`pending:${user.id}`);
      await send(chatId, 'تمام، تجاهلتُ الرسالة. اضغط /new متى أردت تطبيقًا جديدًا.');
      return false;
  }
  if (data.startsWith('idea:')) {
    if (await hasActive(user.id)) {
      await askBusy(chatId);
      return false;
    }
    const id = data.slice(5);
    const idea = id === 'random' ? randomIdea() : findIdea(id);
    if (!idea) return false;
    await setFlow(user.id, { step: 'name', desc: idea.prompt });
    await send(chatId, `💡 <b>${esc(idea.title)}</b>\n\n${ASK_NAME}`);
    return false;
  }
  return false;
}
