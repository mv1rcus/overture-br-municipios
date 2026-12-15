import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export const BASELINE_PATH = 'cities/_weekly-baseline.json.gz';
const REPO = 'mv1rcus/overture-br-municipios';
const MAX_BYTES = 32 * 1024 * 1024;

// The existing publication already replaces `cities/` as a unit. Keep only
// the latest compact baseline there, without changing schedule or permissions.
export async function publishedBaseline() {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REPOSITORY?.toLowerCase() !== REPO) return null;
  const { stdout } = await promisify(execFile)('git', [
    'ls-remote', `https://github.com/${REPO}.git`, 'refs/heads/audit',
  ], { timeout: 15000, maxBuffer: 1024 });
  if (!stdout.trim()) return null;
  const sha = /^([a-f0-9]{40})\trefs\/heads\/audit\s*$/.exec(stdout)?.[1];
  if (!sha) throw new Error('Invalid published branch reference');
  const res = await fetch(`https://raw.githubusercontent.com/${REPO}/${sha}/${BASELINE_PATH}`, { signal: AbortSignal.timeout(30000) });
  if (res.status === 404) return null; // Published before weekly comparisons existed.
  if (!res.ok || !res.body) throw new Error('Baseline download unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('Baseline exceeds byte limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}
