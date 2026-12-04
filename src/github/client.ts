import { env } from '../config/env';
import type { ProjectFile } from '../ai/types';

const WORKFLOW = 'build-flutter.yml';
const base = () => `https://api.github.com/repos/${env.githubOwner}/${env.githubRepo}`;
const headers = () => ({
  Authorization: `Bearer ${env.githubToken}`,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'content-type': 'application/json',
});

async function gh<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const r = await fetch(base() + path, { ...init, headers: headers() });
  if (!r.ok) throw new Error(`GitHub ${r.status} ${init.method ?? 'GET'} ${path}: ${(await r.text()).slice(0, 200)}`);
  if (r.status === 204) return undefined as T;
  return (await r.json()) as T;
}

export async function createBranch(branch: string) {
  const ref = await gh(`/git/ref/heads/${env.githubBaseBranch}`);
  try {
    await gh('/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: ref.object.sha }) });
  } catch (e) {
    // a retry of the same job: the branch already exists, so reset it to the base branch and go on
    if (!/already exists/i.test((e as Error).message)) throw e;
    await gh(`/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: ref.object.sha, force: true }) });
  }
}

/** Commits (adds/overwrites) the given files on top of the branch head in one commit. */
export async function commitFiles(branch: string, files: ProjectFile[], message: string) {
  const ref = await gh(`/git/ref/heads/${branch}`);
  const headSha: string = ref.object.sha;
  const head = await gh(`/git/commits/${headSha}`);
  const entries: any[] = [];
  for (const f of files) {
    if (f.base64) {
      const blob = await gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: f.content, encoding: 'base64' }) });
      entries.push({ path: f.path, mode: '100644', type: 'blob', sha: blob.sha });
    } else {
      entries.push({ path: f.path, mode: '100644', type: 'blob', content: f.content });
    }
  }
  const tree = await gh('/git/trees', {
    method: 'POST',
    body: JSON.stringify({ base_tree: head.tree.sha, tree: entries }),
  });
  const commit = await gh('/git/commits', {
    method: 'POST',
    body: JSON.stringify({ message, tree: tree.sha, parents: [headSha] }),
  });
  await gh(`/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });
}

export async function dispatchWorkflow(branch: string, buildId: string) {
  // the workflow pings this URL when it finishes, so the bot reports the result right away
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL || '';
  const callback = host ? `https://${host}/api/poll` : '';
  try {
    await gh(`/actions/workflows/${WORKFLOW}/dispatches`, {
      method: 'POST',
      body: JSON.stringify({ ref: branch, inputs: { build_id: buildId, callback_url: callback } }),
    });
  } catch (e) {
    if (/workflow_dispatch|Unexpected inputs/i.test((e as Error).message)) {
      throw new Error(
        `GitHub لا يقبل تشغيل ملف البناء: الملف .github/workflows/build-flutter.yml في المستودع غير صالح أو قديم. افتح https://github.com/${env.githubOwner}/${env.githubRepo}/actions وأرسل لقطة للخطأ الأحمر. (${(e as Error).message.slice(0, 120)})`,
      );
    }
    throw e;
  }
}

export interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

export async function listRuns(branch: string): Promise<Run[]> {
  const d = await gh(`/actions/workflows/${WORKFLOW}/runs?branch=${encodeURIComponent(branch)}&event=workflow_dispatch&per_page=5`);
  return d.workflow_runs ?? [];
}

/** Relevant tail of the failed job's log. */
export async function failedLogs(runId: number): Promise<string> {
  const d = await gh(`/actions/runs/${runId}/jobs`);
  const job = (d.jobs ?? []).find((j: any) => j.conclusion === 'failure') ?? d.jobs?.[0];
  if (!job) return 'No job info available';
  const r = await fetch(`${base()}/actions/jobs/${job.id}/logs`, { headers: headers() });
  if (!r.ok) return `Could not download logs (${r.status})`;
  const lines = (await r.text()).split('\n').map((l) => l.replace(/^\S+Z\s/, ''));
  const interesting = lines.filter((l) => /error|exception|failed|\.dart:\d+/i.test(l));
  const picked = interesting.length >= 3 ? interesting.slice(-80) : lines.slice(-80);
  return picked.join('\n').slice(-6000);
}

export async function releaseUrl(buildId: string): Promise<string> {
  try {
    const rel = await gh(`/releases/tags/build-${buildId}`);
    return rel.assets?.[0]?.browser_download_url ?? rel.html_url;
  } catch {
    return `https://github.com/${env.githubOwner}/${env.githubRepo}/releases`;
  }
}

/** First asset of the build's release (the APK): direct URL, size in bytes and the release page. */
export async function releaseAsset(buildId: string): Promise<{ url: string; size: number; page: string } | null> {
  try {
    const rel = await gh(`/releases/tags/build-${buildId}`);
    const a = (rel.assets ?? [])[0];
    if (!a) return null;
    return { url: a.browser_download_url as string, size: Number(a.size ?? 0), page: rel.html_url as string };
  } catch {
    return null;
  }
}

/** Downloads the built APK so the bot can send the file itself into the chat (Telegram limit: 50 MB). */
export async function downloadReleaseApk(buildId: string): Promise<{ data: ArrayBuffer; name: string } | null> {
  const rel = await gh(`/releases/tags/build-${buildId}`);
  const asset = (rel.assets ?? []).find((a: any) => String(a.name).endsWith('.apk')) ?? (rel.assets ?? [])[0];
  if (!asset || Number(asset.size) > 49 * 1024 * 1024) return null;
  const r = await fetch(`${base()}/releases/assets/${asset.id}`, { headers: { ...headers(), Accept: 'application/octet-stream' } });
  if (!r.ok) return null;
  return { data: await r.arrayBuffer(), name: String(asset.name) };
}
