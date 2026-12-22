// ==============================================================================
// 10Q CHALLENGE LMS — FEATURE 13: CONTENT SECURITY & SANITIZATION LAYER
// ==============================================================================

import crypto from 'crypto';
import sanitizeHtmlLib from 'sanitize-html';

/**
 * Rich-text sanitiser for every admin-authored HTML body (blogs, course pages, exam pages, mentorship
 * programmes, CMS sections), applied server-side on save AND before public rendering.
 *
 * Built on the maintained `sanitize-html` parser (real HTML parsing and entity decoding, so encoded
 * schemes such as "jav&#x61;script:" are caught). Policy:
 *   * tags: text structure, lists, links, images with captions, tables, quotes, code, marks;
 *   * links / images: http(s), mailto, tel and site-relative URLs only (no javascript:, data:, vbscript:,
 *     protocol-relative); external links get rel="noopener noreferrer";
 *   * iframes only for YouTube (nocookie) and Vimeo players (video embeds);
 *   * inline styles limited to text colour, highlight colour and text alignment;
 *   * no event handlers, scripts, style blocks, forms, objects or SVG.
 */
const COLOR = [/^#(0x)?[0-9a-f]{3,8}$/i, /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\)$/i];
const SANITIZE_OPTIONS: sanitizeHtmlLib.IOptions = {
  allowedTags: [
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
    'p', 'br', 'hr',
    'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'mark', 'sub', 'sup',
    'a',
    'ul', 'ol', 'li',
    'blockquote', 'code', 'pre',
    'img', 'figure', 'figcaption',
    'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
    'span', 'div',
    'iframe',
  ],
  allowedAttributes: {
    a: ['href', 'title', 'target', 'rel'],
    img: ['src', 'alt', 'title', 'width', 'height', 'loading', 'class'],
    figure: ['class'],
    th: ['colspan', 'rowspan', 'scope', 'align', 'style'],
    td: ['colspan', 'rowspan', 'align', 'style'],
    col: ['span', 'style'],
    code: ['class'],
    pre: ['class'],
    span: ['class', 'style'],
    div: ['class'],
    mark: ['style', 'data-color'],
    p: ['style'], h1: ['style'], h2: ['style'], h3: ['style'], h4: ['style'], h5: ['style'], h6: ['style'], li: ['style'],
    iframe: ['src', 'width', 'height', 'title', 'allow', 'allowfullscreen', 'frameborder', 'loading', 'referrerpolicy'],
  },
  allowedClasses: {
    img: ['align-left', 'align-right', 'align-center'],
    figure: ['align-left', 'align-right', 'align-center', 'image', 'size-full', 'size-large', 'size-medium', 'size-small'],
  },
  allowedStyles: {
    '*': { color: COLOR, 'background-color': COLOR, 'text-align': [/^(left|right|center|justify)$/] },
    col: { width: [/^\d{1,4}px$/] },
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  allowedSchemesByTag: { img: ['http', 'https'], iframe: ['https'] },
  allowProtocolRelative: false,
  allowedIframeHostnames: ['www.youtube-nocookie.com', 'www.youtube.com', 'youtube.com', 'player.vimeo.com'],
  disallowedTagsMode: 'discard',
  // An embed whose source was refused is dropped entirely.
  exclusiveFilter: (frame) => frame.tag === 'iframe' && !frame.attribs.src,
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'title', 'template', 'svg', 'math', 'object', 'embed', 'form'],
  transformTags: {
    a: (tagName, attribs) => {
      const out: Record<string, string> = { ...attribs };
      if (/^https?:\/\//i.test(String(out.href || ''))) out.rel = 'noopener noreferrer';
      if (out.target && out.target !== '_blank') delete out.target;
      return { tagName, attribs: out };
    },
    iframe: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, loading: 'lazy', referrerpolicy: 'strict-origin-when-cross-origin', allowfullscreen: 'true' },
    }),
  },
};

/**
 * Sanitizes untrusted HTML string to prevent Stored / Reflected XSS
 */
export function sanitizeHtml(rawHtml: string): string {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  return sanitizeHtmlLib(rawHtml, SANITIZE_OPTIONS);
}

/**
 * Validates a slug against URL-safe regex
 * Requirements: 2-100 characters, lowercase alphanumeric and hyphens, no consecutive hyphens
 */
export function validateSlug(slug: string): boolean {
  if (!slug || typeof slug !== 'string') return false;
  if (slug.length < 2 || slug.length > 100) return false;
  // Regex: starts with alphanumeric, contains only alphanumeric and single hyphens, ends with alphanumeric
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

/**
 * Generates a clean URL slug from title
 */
export function generateSlug(title: string): string {
  if (!title) return '';
  return title
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 100);
}

/**
 * Calculates SHA-256 hash of content string
 */
export function calculateContentSha256(content: string): string {
  return crypto.createHash('sha256').update(content || '', 'utf8').digest('hex');
}

/**
 * Generates cryptographically secure random token (hex)
 */
export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Generates a cryptographically strong UUID-based worker identity
 * Unique across distributed operating system processes and hosts
 */
export function generateWorkerIdentity(prefix = 'worker'): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

/**
 * Generates HMAC-SHA256 signature for internal payload
 */
export function generateHmacSignature(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

/**
 * Timing-safe HMAC-SHA256 signature verification
 */
export function verifyHmacSignature(payload: string, signature: string, secret: string): boolean {
  if (!signature || !payload || !secret) return false;

  try {
    const expected = generateHmacSignature(payload, secret);
    const expectedBuf = Buffer.from(expected, 'hex');
    const actualBuf = Buffer.from(signature, 'hex');

    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }

    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  } catch (err) {
    return false;
  }
}

/**
 * Input validation for blog create/update requests
 */
export function validateBlogInput(input: any): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!input || typeof input !== 'object') {
    return { valid: false, errors: ['Request body must be a valid JSON object.'] };
  }

  if (!input.title || typeof input.title !== 'string' || input.title.trim().length < 3) {
    errors.push('Title is required and must be at least 3 characters.');
  }

  if (input.slug && !validateSlug(input.slug)) {
    errors.push('Slug must be 2-100 characters containing only lowercase letters, numbers, and single hyphens.');
  }

  if (!input.content || typeof input.content !== 'string' || input.content.trim().length < 10) {
    errors.push('Content is required and must be at least 10 characters.');
  }

  if (!input.excerpt || typeof input.excerpt !== 'string' || input.excerpt.trim().length < 5) {
    errors.push('Excerpt is required and must be at least 5 characters.');
  }

  if (!input.category || typeof input.category !== 'string' || input.category.trim().length === 0) {
    errors.push('Category is required.');
  }

  if (!input.author || typeof input.author !== 'string' || input.author.trim().length === 0) {
    errors.push('Author is required.');
  }

  const validStatuses = ['Draft', 'In Review', 'Approved', 'Scheduled', 'Publishing', 'Published', 'Archived', 'Failed'];
  if (input.status && !validStatuses.includes(input.status)) {
    errors.push(`Status must be one of: ${validStatuses.join(', ')}`);
  }

  if (input.status === 'Scheduled' && !input.scheduledPublishAt) {
    errors.push('scheduledPublishAt timestamp is required when status is Scheduled.');
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * F13-02 Remediation: Safely serializes an object into a JSON string for HTML <script> embedding.
 * Neutralizes HTML script-closing sequences (</script>, </ScRiPt>), opening tags, ampersands,
 * and dangerous Unicode separators (U+2028 LINE SEPARATOR, U+2029 PARAGRAPH SEPARATOR).
 *
 * Escapes:
 *   '<' -> '\u003c' (neutralizes any script tag closing or injection)
 *   '>' -> '\u003e'
 *   '&' -> '\u0026'
 *   '\u2028' -> '\u2028'
 *   '\u2029' -> '\u2029'
 *
 * Conforms to Google Search Central Structured Data specifications and W3C HTML script parsing rules.
 */
export { serializeJsonLd } from './json-ld';

/**
 * F13-01 Remediation: Computes SHA-256 cryptographic hash of raw preview token.
 * Only the hash is ever stored in the database; raw tokens are never persisted or logged.
 */
export function hashPreviewToken(rawToken: string): string {
  if (!rawToken || typeof rawToken !== 'string') return '';
  return crypto.createHash('sha256').update(rawToken.trim()).digest('hex');
}

/**
 * Generates a cryptographically strong preview token with 256 bits of entropy.
 */
export function generateSecurePreviewToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

/**
 * Admin rich text shown under a page title: its headings start at h2 (one h1 per page), and an image
 * saved without alt text is marked decorative instead of being announced by its file name.
 * Apply to HTML that sanitizeHtml has already cleaned.
 */
export function subordinateRichText(cleanHtml: string): string {
  return cleanHtml
    .replace(/<(\/?)h1(\s|>)/gi, '<$1h2$2')
    .replace(/<img\b(?![^>]*\balt=)([^>]*)>/gi, '<img alt=""$1>');
}
