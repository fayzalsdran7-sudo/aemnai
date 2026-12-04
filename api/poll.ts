import type { VercelRequest, VercelResponse } from '@vercel/node';
import { pollBuilds } from '../src/bot/pipeline';

// Called by the GitHub workflow when a build finishes. Public on purpose: it only re-checks build
// status on GitHub (idempotent), it cannot change anything or read any data.
export default async function handler(_req: VercelRequest, res: VercelResponse) {
  await new Promise((r) => setTimeout(r, 12_000)); // let GitHub mark the run as completed
  try {
    await pollBuilds();
  } catch (e) {
    console.error('[poll]', e);
  }
  return res.status(200).json({ ok: true });
}
