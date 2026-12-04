import { callAI } from './router';
import { CORE_API_DOC, GENERATOR_FILE_SYSTEM } from './prompts';
import { cleanFiles } from '../flutter/template';
import { SliceTimeoutError } from './types';
import type { AppPlan, PlannedFile, ProjectFile } from './types';

const stripFences = (t: string) =>
  t.replace(/^\s*```[a-zA-Z]*\s*\n/, '').replace(/\n```\s*$/, '').trim();

function buildPrompt(plan: AppPlan, desc: string, target: PlannedFile): string {
  const contract = plan.files.map((f) => `- ${f.path}\n  purpose: ${f.purpose}\n  api: ${f.api}`).join('\n');
  return `APP NAME: ${plan.appName}
USER DESCRIPTION: ${desc}
LANGUAGE: ${plan.language} (rtl: ${plan.rtl})
COLOR SEED: ${plan.colorSeed}
DEPENDENCIES: ${plan.dependencies.join(', ') || 'none besides shared_preferences'}
FEATURES: ${plan.features.join(' | ')}
DETAILS: ${plan.details}

${CORE_API_DOC}

ARCHITECTURE CONTRACT (all files of the app):
${contract}

YOUR FILE: ${target.path}
PURPOSE: ${target.purpose}
Write the complete source of ${target.path} now.`;
}

async function generateOne(plan: AppPlan, desc: string, target: PlannedFile, deadline: number): Promise<ProjectFile> {
  let lastErr = 'empty output';
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await callAI({
      system: GENERATOR_FILE_SYSTEM,
      messages: [{ role: 'user', content: buildPrompt(plan, desc, target) }],
      temperature: 0.3,
      maxTokens: 4500,
      deadline,
    });
    const content = stripFences(res.text);
    if (content.length > 60 && /\b(import|class|void main)\b/.test(content)) return { path: target.path, content };
    lastErr = `bad output for ${target.path}`;
  }
  throw new Error(lastErr);
}

/**
 * Writes the planned files (4 in parallel). Files already written (`existing`) are skipped, every new
 * file is reported through `onFile` (so progress survives a timeout) and no NEW file is started after
 * `softDeadline`: the caller continues in a fresh invocation when `complete` is false.
 */
export async function generateFiles(
  plan: AppPlan,
  desc: string,
  softDeadline: number,
  existing: ProjectFile[] = [],
  onFile?: (f: ProjectFile) => Promise<void>,
): Promise<{ files: ProjectFile[]; complete: boolean }> {
  const done = new Map(existing.map((f) => [f.path, f]));
  const queue = plan.files.filter((f) => !done.has(f.path));
  let produced = 0;
  const hardDeadline = softDeadline + 95_000; // never start a model request that could outlive the 300 s function limit
  const worker = async () => {
    for (;;) {
      if (produced > 0 && Date.now() > softDeadline) return; // always make progress in every slice
      const f = queue.shift();
      if (!f) return;
      let out: ProjectFile;
      try {
        out = await generateOne(plan, desc, f, hardDeadline);
      } catch (e) {
        if (e instanceof SliceTimeoutError) {
          queue.unshift(f); // not finished: the next invocation writes it
          return;
        }
        throw e;
      }
      done.set(out.path, out);
      produced++;
      if (onFile) await onFile(out);
    }
  };
  const results = await Promise.allSettled([worker(), worker(), worker(), worker()]);
  const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  if (failed) throw failed.reason; // other workers already finished and saved their files

  const complete = queue.length === 0;
  const files = cleanFiles([...done.values()]);
  if (complete && !files.some((f) => f.path === 'lib/main.dart')) throw new Error('Generator did not produce lib/main.dart');
  return { files, complete };
}
