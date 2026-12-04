import { callAI, extractJson } from './router';
import { PLANNER_SYSTEM } from './prompts';
import { ALLOWED_DEPS, isCorePath, sanitizePackageName } from '../flutter/template';
import type { AppPlan, PlannedFile } from './types';

const strs = (v: unknown, max: number): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x: string) => x.slice(0, 160)).slice(0, max) : [];

function cleanPlannedFiles(raw: unknown): PlannedFile[] {
  const out = new Map<string, PlannedFile>();
  if (Array.isArray(raw)) {
    for (const f of raw) {
      const path = typeof f?.path === 'string' ? f.path.replace(/\\/g, '/').replace(/^\.?\//, '') : '';
      if (!path.startsWith('lib/') || !path.endsWith('.dart') || path.includes('..') || isCorePath(path)) continue;
      out.set(path, {
        path,
        purpose: String(f.purpose ?? '').slice(0, 300),
        api: String(f.api ?? '').slice(0, 1500),
      });
    }
  }
  const files = [...out.values()].slice(0, 9);
  if (!files.some((f) => f.path === 'lib/main.dart')) {
    files.unshift({ path: 'lib/main.dart', purpose: 'App entry point: runApp(AppRoot(...)) opening the first screen', api: 'void main()' });
  }
  return files;
}

export function normalizePlan(raw: any, name: string, desc: string): AppPlan {
  const deps = Array.isArray(raw?.dependencies)
    ? raw.dependencies.filter((d: unknown) => typeof d === 'string' && d in ALLOWED_DEPS)
    : [];
  const seed = typeof raw?.colorSeed === 'string' && /^#?[0-9a-f]{6}$/i.test(raw.colorSeed.trim()) ? raw.colorSeed.trim().replace('#', '') : '6750A4';
  const files = cleanPlannedFiles(raw?.files);
  if (files.length < 3) throw new Error('The plan has too few files');
  return {
    appName: name.trim().slice(0, 40),
    packageName: sanitizePackageName(String(raw?.packageName || 'app')),
    description: String(raw?.description ?? desc).slice(0, 200),
    language: String(raw?.language ?? 'ar').slice(0, 5),
    rtl: Boolean(raw?.rtl),
    colorSeed: '#' + seed.toUpperCase(),
    details: String(raw?.details ?? desc).slice(0, 2500),
    features: strs(raw?.features, 12),
    screens: strs(raw?.screens, 8),
    dependencies: [...new Set<string>(deps)],
    files,
  };
}

export async function planApp(name: string, desc: string, deadline?: number): Promise<AppPlan> {
  const res = await callAI({
    system: PLANNER_SYSTEM,
    messages: [{ role: 'user', content: `App name: ${name}\n\nUser's description of the app:\n${desc}` }],
    json: true,
    temperature: 0.4,
    maxTokens: 5000,
    deadline,
  });
  return normalizePlan(extractJson(res.text), name, desc);
}
