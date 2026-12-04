import { adminKeyboard, esc, isMember, send } from './keyboards';
import { getStats, isMaintenance, logEvent, recentLogs, setMaintenance } from '../redis/admin';
import { allUserIds, countUsers, setBanned } from '../redis/users';
import { queueLength } from '../redis/queue';

export const ADMIN_COMMANDS = ['/admin', '/stats', '/ban', '/unban', '/broadcast', '/maintenance', '/logs', '/subcheck'];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function statsText(): Promise<string> {
  const [s, users, q, maint] = await Promise.all([getStats(), countUsers(), queueLength(), isMaintenance()]);
  const rows = Object.entries(s).map(([k, v]) => `• ${esc(k)}: <b>${v}</b>`).join('\n') || '• لا توجد بيانات بعد';
  return `📈 <b>الإحصائيات</b>\n👥 المستخدمون: <b>${users}</b>\n📥 في الطابور: <b>${q}</b>\n🛠 الصيانة: <b>${maint ? 'مفعّلة' : 'متوقفة'}</b>\n\n${rows}`;
}

async function logsText(): Promise<string> {
  const logs = await recentLogs(10);
  if (!logs.length) return '🧾 لا توجد سجلات.';
  return '🧾 <b>آخر السجلات</b>\n' + logs.map((l) => `• ${new Date(l.t).toISOString().slice(5, 16)} — ${esc(l.msg)}`).join('\n');
}

export async function handleAdminCommand(chatId: number, cmd: string, args: string) {
  switch (cmd) {
    case '/admin':
      return send(chatId, await statsText(), adminKeyboard());
    case '/stats':
      return send(chatId, await statsText());
    case '/logs':
      return send(chatId, await logsText());
    case '/subcheck': {
      const st = await isMember(chatId);
      const txt = st === 'yes' ? 'حسابك مشترك في القناة ✅' : st === 'no' ? 'حسابك غير مشترك ❌ (الفحص يعمل)' : '⚠️ البوت لا يستطيع فحص الاشتراك: أضفه كـ«أدمن» في القناة.';
      return send(chatId, txt);
    }
    case '/ban':
    case '/unban': {
      const id = Number(args.trim());
      if (!Number.isFinite(id) || !id) return send(chatId, `الاستخدام: ${cmd} &lt;user_id&gt;`);
      const ok = await setBanned(id, cmd === '/ban');
      await logEvent(`${cmd} ${id}`);
      return send(chatId, ok ? '✅ تم.' : '⚠️ المستخدم غير موجود.');
    }
    case '/maintenance': {
      const on = args.trim().toLowerCase() === 'on';
      await setMaintenance(on);
      return send(chatId, on ? '🛠 تم تفعيل وضع الصيانة.' : '✅ تم إيقاف وضع الصيانة.');
    }
    case '/broadcast': {
      const text = args.trim();
      if (!text) return send(chatId, 'الاستخدام: /broadcast &lt;الرسالة&gt;');
      const ids = await allUserIds();
      let sent = 0;
      for (let i = 0; i < ids.length; i += 20) {
        const batch = ids.slice(i, i + 20);
        const res = await Promise.all(batch.map((id) => send(id, esc(text))));
        sent += res.filter(Boolean).length;
        await sleep(1100);
      }
      await logEvent(`broadcast to ${sent}/${ids.length}`);
      return send(chatId, `📣 أُرسلت إلى ${sent} من ${ids.length}.`);
    }
  }
}

export async function handleAdminCallback(chatId: number, data: string) {
  if (data === 'admin:stats') return send(chatId, await statsText());
  if (data === 'admin:logs') return send(chatId, await logsText());
}
