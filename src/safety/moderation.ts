import type { ProjectFile } from '../ai/types';

export interface Verdict {
  ok: boolean;
  reason?: string;
}

const BLOCKED_IDEA: RegExp[] = [
  /\b(malware|ransomware|keylogger|spyware|stalkerware|trojan|botnet|ddos|phishing|credential\s*stealer|exploit)\b/i,
  /\b(porn|xxx|nsfw|hack(ing)?\s+(accounts?|wifi|facebook|instagram))\b/i,
  /(فيروس|برنامج\s*تجسس|تجسس\s*على|اختراق|سرقة\s*(حسابات|بيانات|كلمات)|كيلوجر|ابتزاز|تصيد|إباحي|اباحي)/,
];

const INJECTION: RegExp[] = [
  /ignore\s+(all\s+)?(previous|above|prior)\s+instructions/i,
  /(system|developer)\s+prompt/i,
  /تجاهل\s+(كل\s+)?(التعليمات|الأوامر)/,
];

export const MAX_IDEA = 12000;

export function checkIdea(text: string): Verdict {
  const t = text.trim();
  if (t.length < 8) return { ok: false, reason: 'الفكرة قصيرة جدًا، اشرح تطبيقك بجملة أو جملتين.' };
  if (t.length > MAX_IDEA) return { ok: false, reason: `الوصف طويل جدًا (الحد ${MAX_IDEA} حرف).` };
  if (INJECTION.some((r) => r.test(t))) return { ok: false, reason: 'لا يمكنني تنفيذ هذا الطلب.' };
  if (BLOCKED_IDEA.some((r) => r.test(t))) return { ok: false, reason: 'هذا النوع من التطبيقات غير مسموح به.' };
  return { ok: true };
}

export function checkName(text: string): Verdict {
  const t = text.trim();
  if (t.length < 2 || t.length > 30) return { ok: false, reason: 'اسم التطبيق يجب أن يكون بين 2 و30 حرفًا.' };
  if (BLOCKED_IDEA.some((r) => r.test(t)) || INJECTION.some((r) => r.test(t))) return { ok: false, reason: 'هذا الاسم غير مسموح.' };
  return { ok: true };
}

const DANGEROUS_CODE: RegExp[] = [
  /Process\.(run|start|runSync)/,
  /dart:ffi/,
  /\b(READ_SMS|SEND_SMS|RECORD_AUDIO|READ_CONTACTS|READ_CALL_LOG)\b/,
  /Socket\.connect|ServerSocket\.bind/,
  /keylog/i,
];

export function scanFiles(files: ProjectFile[]): Verdict {
  for (const f of files) {
    if (DANGEROUS_CODE.some((r) => r.test(f.content))) {
      return { ok: false, reason: `الكود المولّد يحتوي على نمط غير آمن (${f.path}).` };
    }
  }
  return { ok: true };
}
