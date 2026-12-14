// Administrator diagnostic: can Vimeo embed each Video Master video on this website?
//
// Uses Vimeo's PUBLIC oEmbed API (no Vimeo account access): it answers 200 when the embed player will
// serve the link (public video, or unlisted video with its correct privacy hash), 404 when no video
// exists for the link (also the answer for an unlisted video requested WITHOUT its hash), and 403 when
// the video is private / password protected / not embeddable / restricted to other domains. The request
// names this website (Referer) so domain-level embed restrictions are evaluated for 10qchallenge.tech.
// Nothing is bypassed and video records are never modified: results go to vimeo-checks.json.
import fs from 'fs';
import path from 'path';
import { storeFilePaths } from '../storage/runtime-store';
import { readVideosFromDb } from '../db/videos';
import { resolveVimeoPlayback, classifyOEmbedStatus, vimeoOEmbedUrl, VIMEO_ADMIN_MESSAGES, type VimeoEmbedStatus } from './vimeo';

export interface VimeoCheckResult {
  videoId: number;
  vimeoId: string | null;
  hasHash: boolean;
  embedUrl: string | null;
  status: VimeoEmbedStatus | 'INVALID_URL';
  httpStatus: number | null;
  /** Video title reported by Vimeo (helps spot a wrong id). */
  vimeoTitle: string | null;
  message: string;
  needsReview: boolean;
  checkedAt: string;
}

const STORE = 'vimeo-checks.json';
function paths(): string[] {
  return storeFilePaths(STORE, () => {
    const cwd = process.cwd();
    const dirs = [path.join(cwd, 'data'), path.join(cwd, 'frontend', 'data')].filter((d) => fs.existsSync(d));
    if (dirs.length === 0) dirs.push(path.join(cwd, 'data'));
    return dirs.map((d) => path.join(d, STORE));
  });
}

export function readVimeoChecks(): Record<string, VimeoCheckResult> {
  const p = paths().find((x) => fs.existsSync(x));
  if (!p) return {};
  try {
    const raw = fs.readFileSync(p, 'utf-8');
    const j = raw.trim() ? JSON.parse(raw) : {};
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

function writeVimeoChecks(all: Record<string, VimeoCheckResult>) {
  const json = JSON.stringify(all, null, 2);
  let written = 0; let lastErr: any = null;
  for (const p of paths()) {
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      const tmp = `${p}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
      fs.writeFileSync(tmp, json, 'utf-8');
      fs.renameSync(tmp, p);
      written++;
    } catch (e) { lastErr = e; }
  }
  if (!written) throw new Error(`Could not save the Vimeo check results: ${lastErr?.message || 'write failed'}`);
}

function siteOrigin(): string {
  const raw = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL || 'https://10qchallenge.tech';
  try { return new URL(raw).origin; } catch { return 'https://10qchallenge.tech'; }
}

export async function checkOneVimeo(video: any, fetchImpl: typeof fetch = fetch): Promise<VimeoCheckResult> {
  const now = new Date().toISOString();
  const src = resolveVimeoPlayback(video);
  if (!src.ok || !src.watchUrl) {
    return { videoId: Number(video.id), vimeoId: null, hasHash: false, embedUrl: null, status: 'INVALID_URL', httpStatus: null, vimeoTitle: null, message: VIMEO_ADMIN_MESSAGES.INVALID_URL, needsReview: true, checkedAt: now };
  }
  let httpStatus: number | null = null;
  let vimeoTitle: string | null = null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 10000);
    const res = await fetchImpl(vimeoOEmbedUrl(src.watchUrl), {
      headers: { Referer: `${siteOrigin()}/`, Accept: 'application/json', 'User-Agent': '10QChallenge-LMS/1.0 (Video Master embed check)' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    clearTimeout(t);
    httpStatus = res.status;
    if (res.ok) { try { vimeoTitle = String((await res.json())?.title || '').slice(0, 200) || null; } catch { /* body not JSON */ } }
  } catch {
    httpStatus = null;
  }
  const status = httpStatus === null ? 'UNKNOWN' : classifyOEmbedStatus(httpStatus, !!src.hash);
  const message = status === 'EMBEDDABLE'
    ? `Vimeo will play this video on ${siteOrigin().replace(/^https?:\/\//, '')}${src.hash ? ' (unlisted, privacy hash present)' : ''}.`
    : status === 'UNKNOWN'
      ? `Vimeo could not be reached${httpStatus ? ` (HTTP ${httpStatus})` : ''}. Try the check again later.`
      : VIMEO_ADMIN_MESSAGES[status];
  return { videoId: Number(video.id), vimeoId: src.id, hasHash: !!src.hash, embedUrl: src.embedUrl, status, httpStatus, vimeoTitle, message, needsReview: status !== 'EMBEDDABLE' && status !== 'UNKNOWN', checkedAt: now };
}

let chain: Promise<unknown> = Promise.resolve();
/** Checks the given (or all) Vimeo videos one by one and stores the latest result per video. */
export async function runVimeoChecks(videoIds?: number[]): Promise<VimeoCheckResult[]> {
  const run = async () => {
    const all = readVideosFromDb().filter((v) => String(v.provider || 'VIMEO').toUpperCase() === 'VIMEO');
    const targets = videoIds && videoIds.length ? all.filter((v) => videoIds.includes(Number(v.id))) : all;
    const results: VimeoCheckResult[] = [];
    for (const v of targets.slice(0, 500)) results.push(await checkOneVimeo(v));
    const stored = readVimeoChecks();
    for (const r of results) stored[String(r.videoId)] = r;
    writeVimeoChecks(stored);
    return results;
  };
  const p = chain.then(run, run);
  chain = p.catch(() => undefined);
  return p;
}
