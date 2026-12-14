// Shared Vimeo link handling (server AND browser safe: no Node imports).
//
// Used by Video Master create / edit, the bulk PDF import, the classroom playback API and the player.
//
// * Accepts: a bare numeric id, https://vimeo.com/<id>, https://vimeo.com/<id>?fl=ip&fe=ec (tracking
//   parameters), https://vimeo.com/<id>/<hash> (unlisted share link), https://player.vimeo.com/video/<id>
//   and https://player.vimeo.com/video/<id>?h=<hash>, plus channel / group / album / showcase forms.
// * The privacy hash of an UNLISTED video is kept: it is the "/<hash>" path segment of a share link or the
//   "h" query parameter of a player link. No other query parameter is ever treated as a hash (fl, fe, …
//   are tracking parameters and are dropped from the playback URL). A hash is never invented.
// * Playback always uses the official embed player: https://player.vimeo.com/video/<id>[?h=<hash>]. The
//   ordinary watch URL is never used as an iframe source.
// A syntactically valid link says nothing about playability: privacy, embed / domain restrictions or
// deletion on Vimeo can still block playback (checked separately with Vimeo's oEmbed API).

export type VimeoParseCode = 'EMPTY' | 'NOT_A_URL' | 'NOT_VIMEO' | 'NO_VIDEO_ID' | 'INVALID_ID';

export type VimeoParse =
  | { ok: true; id: string; hash: string | null; canonicalUrl: string; embedUrl: string; original: string }
  | { ok: false; code: VimeoParseCode; error: string; original: string };

const HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com', 'm.vimeo.com']);
const ID_RE = /^\d{5,15}$/;
/** Vimeo privacy hashes are short lowercase hex strings (usually 10 characters). */
const HASH_RE = /^[0-9a-f]{6,20}$/i;

export function isValidVimeoId(id: unknown): boolean {
  return ID_RE.test(String(id ?? ''));
}

export function isValidVimeoHash(h: unknown): boolean {
  return HASH_RE.test(String(h ?? ''));
}

/** Official embed-player URL. Never the watch page. */
export function vimeoEmbedUrl(id: string, hash?: string | null): string {
  if (!isValidVimeoId(id)) throw new Error(`INVALID_VIMEO_ID: ${id}`);
  return `https://player.vimeo.com/video/${id}${hash && isValidVimeoHash(hash) ? `?h=${hash}` : ''}`;
}

/** Canonical watch / share URL (what Vimeo's oEmbed API expects); keeps the unlisted hash. */
export function vimeoWatchUrl(id: string, hash?: string | null): string {
  return `https://vimeo.com/${id}${hash && isValidVimeoHash(hash) ? `/${hash}` : ''}`;
}

export function parseVimeoUrl(input: unknown): VimeoParse {
  const original = String(input ?? '').trim();
  if (!original) return { ok: false, code: 'EMPTY', error: 'Vimeo URL is missing.', original };
  // A bare numeric id (what older Video Master records contain).
  if (/^\d+$/.test(original)) {
    if (!ID_RE.test(original)) return { ok: false, code: 'INVALID_ID', error: `Vimeo video id "${original}" is not valid (5–15 digits expected).`, original };
    return { ok: true, id: original, hash: null, canonicalUrl: vimeoWatchUrl(original), embedUrl: vimeoEmbedUrl(original), original };
  }
  // Strip characters PDF tables often leave around a link (brackets, trailing punctuation, spaces).
  let s = original.replace(/^[<(\["']+|[>)\]"'.,;]+$/g, '').replace(/\s+/g, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return { ok: false, code: 'NOT_A_URL', error: `"${original}" is not a valid URL.`, original };
  }
  const host = u.hostname.toLowerCase();
  if (!HOSTS.has(host)) return { ok: false, code: 'NOT_VIMEO', error: `"${host}" is not a Vimeo address (expected vimeo.com).`, original };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, code: 'NOT_A_URL', error: 'Only http(s) Vimeo links are accepted.', original };

  const seg = u.pathname.split('/').filter(Boolean);
  let id: string | null = null;
  let hash: string | null = null;
  if (host === 'player.vimeo.com') {
    if (seg[0] === 'video' && seg[1]) id = seg[1];
  } else if (seg.length >= 1 && /^\d+$/.test(seg[0])) {
    id = seg[0];
    if (seg[1] && HASH_RE.test(seg[1])) hash = seg[1];
  } else {
    // channels/<name>/<id>, groups/<name>/videos/<id>, album/<n>/video/<id>, showcase/<n>/video/<id>, manage/videos/<id>
    const lastNum = [...seg].reverse().find((x) => /^\d+$/.test(x));
    if (lastNum && ['channels', 'groups', 'album', 'showcase', 'manage', 'video'].includes(seg[0])) {
      id = lastNum;
      const after = seg[seg.indexOf(lastNum) + 1];
      if (after && HASH_RE.test(after)) hash = after;
    }
  }
  if (!id) return { ok: false, code: 'NO_VIDEO_ID', error: 'No Vimeo video number was found in this link.', original };
  if (!ID_RE.test(id)) return { ok: false, code: 'INVALID_ID', error: `Vimeo video id "${id}" is not valid (5–15 digits expected).`, original };
  // Only "h" carries the privacy hash. fl / fe / share / … are tracking parameters.
  const h = u.searchParams.get('h');
  if (!hash && h && HASH_RE.test(h)) hash = h;
  return { ok: true, id, hash, canonicalUrl: vimeoWatchUrl(id, hash), embedUrl: vimeoEmbedUrl(id, hash), original };
}

/** True when the text plausibly contains (the start of) a Vimeo link. */
export function looksLikeVimeo(text: string): boolean {
  return /(?:https?:\/\/)?(?:www\.|player\.|m\.)?vimeo\.com\b/i.test(text);
}

export interface VimeoPlaybackSource {
  ok: boolean;
  id: string | null;
  hash: string | null;
  embedUrl: string | null;
  watchUrl: string | null;
  /** Where the hash came from (diagnostics only). */
  hashSource: 'vimeoHash' | 'videoUrl' | 'sourceUrl' | 'providerVideoId' | 'vimeoVideoId' | null;
  problem: 'INVALID_ID' | null;
}

/**
 * Compatibility layer for every stored Video Master record (old and new): derives the playback
 * source at read time without changing the record. Old records hold only a numeric id (and maybe a
 * URL); a privacy hash is taken from the dedicated field first, then from any stored URL that refers to
 * the SAME video id.
 */
export function resolveVimeoPlayback(v: { vimeoVideoId?: unknown; providerVideoId?: unknown; videoUrl?: unknown; sourceUrl?: unknown; vimeoHash?: unknown } | null | undefined): VimeoPlaybackSource {
  const none: VimeoPlaybackSource = { ok: false, id: null, hash: null, embedUrl: null, watchUrl: null, hashSource: null, problem: 'INVALID_ID' };
  if (!v) return none;
  const candidates: Array<[VimeoPlaybackSource['hashSource'], unknown]> = [['videoUrl', v.videoUrl], ['sourceUrl', v.sourceUrl], ['providerVideoId', v.providerVideoId], ['vimeoVideoId', v.vimeoVideoId]];
  let id = isValidVimeoId(v.vimeoVideoId) ? String(v.vimeoVideoId) : isValidVimeoId(v.providerVideoId) ? String(v.providerVideoId) : null;
  if (!id) {
    // Records whose id field holds a full link (older imports / manual entries).
    for (const [, c] of candidates) {
      const p = c ? parseVimeoUrl(c) : null;
      if (p && p.ok) { id = p.id; break; }
    }
  }
  if (!id) return none;
  let hash: string | null = null;
  let hashSource: VimeoPlaybackSource['hashSource'] = null;
  if (isValidVimeoHash(v.vimeoHash)) { hash = String(v.vimeoHash); hashSource = 'vimeoHash'; }
  else {
    for (const [src, c] of candidates) {
      if (!c || typeof c !== 'string' || !looksLikeVimeo(c)) continue;
      const p = parseVimeoUrl(c);
      if (p.ok && p.id === id && p.hash) { hash = p.hash; hashSource = src; break; }
    }
  }
  return { ok: true, id, hash, embedUrl: vimeoEmbedUrl(id, hash), watchUrl: vimeoWatchUrl(id, hash), hashSource, problem: null };
}

/** Outcome of Vimeo's public oEmbed API for a watch URL (no account access needed). */
export type VimeoEmbedStatus = 'EMBEDDABLE' | 'HASH_REQUIRED_OR_NOT_FOUND' | 'NOT_FOUND' | 'RESTRICTED' | 'UNKNOWN';

/**
 * oEmbed status → meaning. 200: Vimeo will serve the embed player for this link (public, or unlisted
 * with the correct hash). 404: no such video for this link; for a link WITHOUT a hash this is also what
 * an unlisted video returns. 403: private, password protected, embedding disabled or not allowed on the
 * requesting domain.
 */
export function classifyOEmbedStatus(httpStatus: number, hasHash: boolean): VimeoEmbedStatus {
  if (httpStatus === 200) return 'EMBEDDABLE';
  if (httpStatus === 404) return hasHash ? 'NOT_FOUND' : 'HASH_REQUIRED_OR_NOT_FOUND';
  if (httpStatus === 401 || httpStatus === 403) return 'RESTRICTED';
  return 'UNKNOWN';
}

export function vimeoOEmbedUrl(watchUrl: string): string {
  return `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(watchUrl)}`;
}

/** Administrator-facing explanation of a playback problem (never shown to students). */
export const VIMEO_ADMIN_MESSAGES: Record<string, string> = {
  INVALID_URL: 'This video has no valid Vimeo id or link. Edit it in Video Master and paste the Vimeo link again.',
  HASH_REQUIRED_OR_NOT_FOUND:
    'Vimeo did not find this video from its id alone. If the video is UNLISTED, edit it in Video Master and paste the full share link that contains the privacy hash (https://vimeo.com/<id>/<hash>). Otherwise the video was deleted or the id is wrong.',
  NOT_FOUND: 'Vimeo reports that this video does not exist for the saved link (deleted, wrong id or wrong privacy hash).',
  RESTRICTED:
    'Vimeo refused to embed this video: it is private, password protected, has embedding disabled, or is restricted to other domains. In Vimeo → Privacy, allow embedding and add 10qchallenge.tech to the allowed domains.',
  PASSWORD: 'This video is password protected on Vimeo. Remove the password and restrict embedding to 10qchallenge.tech instead.',
  PLAYER_TIMEOUT: 'The Vimeo player did not start. This can be a network problem, a browser extension blocking Vimeo, or a privacy setting on Vimeo. Retry, then check the video on Vimeo.',
  PLAYER_ERROR: 'The Vimeo player reported an error while loading this video.',
};

/** Student-facing messages: what happened, without internal details. */
export const VIMEO_STUDENT_MESSAGES: Record<string, string> = {
  INVALID_URL: 'This lecture video is not set up correctly yet. Please let your instructor know.',
  HASH_REQUIRED_OR_NOT_FOUND: 'This lecture video is not available right now. Please let your instructor know.',
  NOT_FOUND: 'This lecture video is no longer available. Please let your instructor know.',
  RESTRICTED: 'This lecture video cannot be played on this website at the moment. Please let your instructor know.',
  PASSWORD: 'This lecture video is locked and cannot be played here. Please let your instructor know.',
  PLAYER_TIMEOUT: 'The video player could not start. Check your internet connection and try again.',
  PLAYER_ERROR: 'The video could not be played. Please try again.',
};
