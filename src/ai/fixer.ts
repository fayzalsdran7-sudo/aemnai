import { callAI } from './router';
import { FIXER_SYSTEM } from './prompts';
import { cleanFiles, isCorePath } from '../flutter/template';
import type { AppPlan, ProjectFile } from './types';

/** Returns ONLY the changed files. */
export async function fixFiles(plan: AppPlan, files: ProjectFile[], buildLog: string): Promise<ProjectFile[]> {
  const mentioned = new Set([...buildLog.matchAll(/(lib\/[\w/.\-]+\.dart)/g)].map((m) => m[1]));
  const editable = files.filter((f) => f.path.startsWith('lib/') && !isCorePath(f.path));
  let targets = editable.filter((f) => mentioned.has(f.path));
  if (!targets.length) targets = editable.slice(0, 4);

  let budget = 26000;
  const sources = targets
    .filter((f) => (budget -= f.content.length) > 0)
    .map((f) => `=== FILE: ${f.path} ===\n${f.content}\n=== END ===`)
    .join('\n\n');
  const contract = plan.files.map((f) => `- ${f.path}: ${f.api}`).join('\n');

  const res = await callAI({
    system: FIXER_SYSTEM,
    messages: [
      {
        role: 'user',
        content: `Dependencies in pubspec: ${['shared_preferences', ...plan.dependencies].join(', ')}\n\nCONTRACT:\n${contract}\n\nBUILD LOG (tail):\n${buildLog}\n\nFILES TO FIX:\n${sources}`,
      },
    ],
    temperature: 0.2,
    maxTokens: 7000,
    deadline: Date.now() + 200_000,
  });

  const blocks = [...res.text.matchAll(/=== FILE: (lib\/[^\n=]+?) ===\n([\s\S]*?)\n=== END ===/g)].map((m) => ({
    path: m[1].trim(),
    content: m[2].replace(/^```[a-zA-Z]*\n/, '').replace(/\n```$/, ''),
  }));
  const fixed = cleanFiles(blocks);
  if (!fixed.length) throw new Error('Fixer returned no files');
  return fixed;
}
