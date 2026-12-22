// Custom TipTap nodes for the shared editor. Their HTML output is exactly what the server sanitiser
// (lib/content/security.ts) allows, so saved content round-trips without loss:
//   figureImage -> <figure class="image align-* size-*"><a?><img src alt></a?><figcaption?></figure>
//   videoEmbed  -> <div class="video-embed"><iframe src="https://www.youtube-nocookie.com/embed/…"></iframe></div>
import { Node, mergeAttributes } from '@tiptap/core';

export type ImageAlign = 'center' | 'left' | 'right';
export type ImageSize = 'full' | 'large' | 'medium' | 'small';

export interface FigureImageAttrs {
  src: string;
  alt: string;
  caption: string;
  align: ImageAlign;
  size: ImageSize;
  href: string;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    figureImage: { setFigureImage: (attrs: Partial<FigureImageAttrs> & { src: string }) => ReturnType; updateFigureImage: (attrs: Partial<FigureImageAttrs>) => ReturnType };
    videoEmbed: { setVideoEmbed: (attrs: { src: string; title?: string }) => ReturnType };
  }
}

const ALIGNS: ImageAlign[] = ['center', 'left', 'right'];
const SIZES: ImageSize[] = ['full', 'large', 'medium', 'small'];
const classValue = (el: HTMLElement, prefix: string, allowed: string[], fallback: string) => {
  const hit = Array.from(el.classList).find((c) => c.startsWith(prefix) && allowed.includes(c.slice(prefix.length)));
  return hit ? hit.slice(prefix.length) : fallback;
};

export const FigureImage = Node.create({
  name: 'figureImage',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return {
      src: { default: '' },
      alt: { default: '' },
      caption: { default: '' },
      align: { default: 'center' },
      size: { default: 'full' },
      href: { default: '' },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'figure',
        getAttrs: (node) => {
          const el = node as HTMLElement;
          const img = el.querySelector('img');
          if (!img) return false;
          return {
            src: img.getAttribute('src') || '',
            alt: img.getAttribute('alt') || '',
            caption: el.querySelector('figcaption')?.textContent || '',
            align: classValue(el, 'align-', ALIGNS, 'center'),
            size: classValue(el, 'size-', SIZES, 'full'),
            href: el.querySelector('a')?.getAttribute('href') || '',
          };
        },
      },
      {
        tag: 'img[src]',
        getAttrs: (node) => {
          const el = node as HTMLElement;
          return { src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', align: classValue(el, 'align-', ALIGNS, 'center') };
        },
      },
    ];
  },

  renderHTML({ node }) {
    const { src, alt, caption, align, size, href } = node.attrs as FigureImageAttrs;
    const img: any = ['img', { src, alt: alt || '', loading: 'lazy' }];
    const body = href ? ['a', { href }, img] : img;
    const children: any[] = [body];
    if (caption) children.push(['figcaption', {}, caption]);
    return ['figure', { class: `image align-${align || 'center'} size-${size || 'full'}` }, ...children];
  },

  addCommands() {
    return {
      setFigureImage: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }),
      updateFigureImage: (attrs) => ({ commands }) => commands.updateAttributes(this.name, attrs),
    };
  },
});

/** YouTube / Vimeo watch or share URL -> privacy-friendly embed URL (null when unsupported). */
export function toEmbedUrl(input: string): string | null {
  const url = String(input || '').trim();
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
  let id: string | null = null;
  if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else { const m = u.pathname.match(/^\/(embed|shorts|live)\/([^/?#]+)/); if (m) id = m[2]; }
  }
  if (id && /^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube-nocookie.com/embed/${id}`;
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = u.pathname.match(/(?:\/video)?\/(\d{6,12})(?:\/([0-9a-f]{6,20}))?/);
    if (m) return `https://player.vimeo.com/video/${m[1]}${m[2] ? `?h=${m[2]}` : ''}`;
  }
  return null;
}

export const VideoEmbed = Node.create({
  name: 'videoEmbed',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    return { src: { default: '' }, title: { default: 'Video' } };
  },

  parseHTML() {
    return [
      {
        tag: 'div.video-embed',
        getAttrs: (node) => {
          const f = (node as HTMLElement).querySelector('iframe');
          const src = f?.getAttribute('src') || '';
          return toEmbedUrl(src) || /^https:\/\/(www\.youtube-nocookie\.com\/embed|player\.vimeo\.com\/video)\//.test(src) ? { src, title: f?.getAttribute('title') || 'Video' } : false;
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ['div', { class: 'video-embed' }, ['iframe', mergeAttributes({ src: node.attrs.src, title: node.attrs.title || 'Video', allow: 'accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen', allowfullscreen: 'true', frameborder: '0' }, HTMLAttributes.style ? {} : {})]];
  },

  addCommands() {
    return {
      setVideoEmbed: (attrs) => ({ commands }) => commands.insertContent({ type: this.name, attrs }),
    };
  },
});
