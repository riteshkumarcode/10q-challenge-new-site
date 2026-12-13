// Vimeo URL parsing for the bulk video import.
// Accepts the common public URL shapes and returns the numeric video id (never the query string),
// plus the privacy hash of unlisted videos when present. A syntactically valid URL says nothing
// about playability: privacy, embed restrictions or deletion on Vimeo can still block playback.

export type VimeoParse =
  | { ok: true; id: string; hash: string | null; canonicalUrl: string; original: string }
  | { ok: false; code: 'EMPTY' | 'NOT_A_URL' | 'NOT_VIMEO' | 'NO_VIDEO_ID' | 'INVALID_ID'; error: string; original: string };

const HOSTS = new Set(['vimeo.com', 'www.vimeo.com', 'player.vimeo.com', 'm.vimeo.com']);
const ID_RE = /^\d{5,15}$/;
const HASH_RE = /^[0-9a-f]{6,20}$/i;

export function parseVimeoUrl(input: unknown): VimeoParse {
  const original = String(input ?? '').trim();
  if (!original) return { ok: false, code: 'EMPTY', error: 'Vimeo URL is missing.', original };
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
  const h = u.searchParams.get('h');
  if (!hash && h && HASH_RE.test(h)) hash = h;
  return { ok: true, id, hash, canonicalUrl: `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`, original };
}

/** True when the text plausibly contains (the start of) a Vimeo link. */
export function looksLikeVimeo(text: string): boolean {
  return /(?:https?:\/\/)?(?:www\.|player\.|m\.)?vimeo\.com\b/i.test(text);
}
