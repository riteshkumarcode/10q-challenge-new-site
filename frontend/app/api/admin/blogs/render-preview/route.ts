import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/serverAuth';
import { getBlogById } from '@/lib/db/blogs';
import { sanitizeEditorial } from '@/lib/content/blog-editorial';
import { listPublishedBlogs, toPublicBlog } from '@/lib/site/public-data';
import { buildBlogArticleView } from '@/lib/site/blog-view';

export const dynamic = 'force-dynamic';

// Admin editor live preview: renders UNSAVED editor fields through the same pipeline as the public
// article page (sanitiser → heading ids → BlogArticleView). Read-only: nothing is written.
export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req, 'BLOGS', 'PREVIEW_BLOG');
  if (!auth.authenticated || !auth.user) return auth.errorResponse!;

  let body: any;
  try { body = await req.json(); } catch { return NextResponse.json({ success: false, error: 'Invalid preview request.' }, { status: 400 }); }
  if (!body || typeof body !== 'object') return NextResponse.json({ success: false, error: 'Invalid preview request.' }, { status: 400 });

  const existing = Number(body.id) > 0 ? getBlogById(Number(body.id)) : null;
  const ed = sanitizeEditorial(body.editorial);
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const record = {
    id: existing?.id ?? 0,
    slug: str(body.slug, 200) || existing?.slug || 'preview',
    title: str(body.title, 300) || 'Untitled article',
    excerpt: str(body.excerpt, 1000),
    content: str(body.content, 2_000_000),
    author: str(body.author, 120),
    category: str(body.category, 120),
    tags: Array.isArray(body.tags) ? body.tags.filter((t: unknown) => typeof t === 'string').slice(0, 30) : [],
    coverImage: str(body.coverImage, 500),
    coverImageAlt: str(body.coverImageAlt, 300),
    coverImageCaption: str(body.coverImageCaption, 300),
    publishedAt: existing?.publishedAt || existing?.createdAt || new Date().toISOString(),
    createdAt: existing?.createdAt,
    editorial: ed.editorial,
  };
  const pub = toPublicBlog(record);
  const view = buildBlogArticleView(pub, listPublishedBlogs());
  // H2 sections (public heading ids) for the editor's callout placement select.
  const sections = pub.toc.filter((t) => t.level === 2).map((t) => ({ id: t.id, text: t.text }));
  return NextResponse.json({ success: true, view, sections, issues: ed.issues });
}
