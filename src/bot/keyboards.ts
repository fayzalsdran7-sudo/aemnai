import { env } from '../config/env';

// ---- Telegram API helpers ----
export async function tg<T = any>(method: string, body: Record<string, unknown>): Promise<T | null> {
  const r = await fetch(`https://api.telegram.org/bot${env.botToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j: any = await r.json().catch(() => null);
  if (!j?.ok) console.error('[telegram]', method, j?.description);
  return (j?.result as T) ?? null;
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const send = (chatId: number, text: string, extra: Record<string, unknown> = {}) =>
  tg('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

export const answerCb = (id: string, text?: string) => tg('answerCallbackQuery', { callback_query_id: id, text });

// ---- Forced subscription ----
export type Membership = 'yes' | 'no' | 'error';
export async function isMember(userId: number): Promise<Membership> {
  if (!env.forceSubChannel) return 'yes';
  const m = await tg<{ status: string }>('getChatMember', { chat_id: env.forceSubChannel, user_id: userId });
  if (!m) return 'error'; // usually: the bot is not an ADMIN of the channel
  return ['member', 'administrator', 'creator'].includes(m.status) ? 'yes' : 'no';
}

// ---- files ----
export async function sendDocument(chatId: number, data: ArrayBuffer, filename: string, caption?: string): Promise<boolean> {
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) {
    form.append('caption', caption);
    form.append('parse_mode', 'HTML');
  }
  form.append('document', new Blob([data], { type: 'application/vnd.android.package-archive' }), filename);
  const r = await fetch(`https://api.telegram.org/bot${env.botToken}/sendDocument`, { method: 'POST', body: form });
  const j: any = await r.json().catch(() => null);
  if (!j?.ok) console.error('[telegram] sendDocument', j?.description);
  return !!j?.ok;
}

export async function downloadTgFile(fileId: string): Promise<ArrayBuffer | null> {
  const f = await tg<{ file_path?: string }>('getFile', { file_id: fileId });
  if (!f?.file_path) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${env.botToken}/${f.file_path}`);
  return r.ok ? await r.arrayBuffer() : null;
}

export const joinKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '📢 اشترك بالقناة', url: `https://t.me/${env.forceSubChannel.replace('@', '')}` }],
      [{ text: '✅ تحققت', callback_data: 'sub:check' }],
    ],
  },
});

// ---- Keyboards ----
export const mainMenu = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '✨ تطبيق جديد', callback_data: 'menu:new' }],
      [
        { text: '💡 أفكار جاهزة', callback_data: 'menu:ideas' },
        { text: '📊 حالتي', callback_data: 'menu:status' },
      ],
      [{ text: '❓ مساعدة', callback_data: 'menu:help' }],
    ],
  },
});

export const ideasKeyboard = (ideas: { id: string; title: string }[]) => ({
  reply_markup: {
    inline_keyboard: [
      ...ideas.map((i) => [{ text: i.title, callback_data: `idea:${i.id}` }]),
      [{ text: '🎲 فكرة عشوائية', callback_data: 'idea:random' }],
    ],
  },
});

export const adminKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [
        { text: '📈 الإحصائيات', callback_data: 'admin:stats' },
        { text: '🧾 السجلات', callback_data: 'admin:logs' },
      ],
    ],
  },
});

export const skipKeyboard = () => ({
  reply_markup: { inline_keyboard: [[{ text: '⏭ تخطي (بدون صورة)', callback_data: 'flow:skip' }]] },
});

export const descDoneKeyboard = () => ({
  reply_markup: { inline_keyboard: [[{ text: '✅ التالي', callback_data: 'flow:descdone' }]] },
});

export const pendingKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '✅ نعم، أنشئ تطبيقًا', callback_data: 'flow:usepending' }],
      [{ text: '❌ لا', callback_data: 'flow:dismiss' }],
    ],
  },
});

export const restartKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '🆕 تطبيق جديد', callback_data: 'flow:restart' }],
      [{ text: '▶️ أكمل الحالي', callback_data: 'flow:resume' }],
    ],
  },
});

export const busyKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '⏳ تابع الإنشاء الحالي', callback_data: 'busy:keep' }],
      [{ text: '🆕 ألغِ الحالي وابدأ تطبيقًا جديدًا', callback_data: 'busy:cancel' }],
    ],
  },
});

export const confirmCancelKeyboard = () => ({
  reply_markup: {
    inline_keyboard: [
      [{ text: '✅ نعم، ألغِ الطلب', callback_data: 'busy:cancel2' }],
      [{ text: '↩️ لا، تابع الإنشاء', callback_data: 'busy:keep' }],
    ],
  },
});
