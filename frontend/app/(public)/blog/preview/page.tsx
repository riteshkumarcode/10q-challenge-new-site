import type { Metadata } from 'next';
import { verifyPreviewToken } from '@/lib/db/blogs';
import { listPublishedBlogs, toPublicBlog } from '@/lib/site/public-data';
import { buildBlogArticleView } from '@/lib/site/blog-view';
import BlogArticle from '@/components/blog/BlogArticle';

// Private article preview (time-limited token from the admin CMS). Rendered by the same pipeline
// as the public article page; never indexed.
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Article preview', robots: { index: false, follow: false } };

type Props = { searchParams: Promise<{ token?: string | string[] }> };

export default async function BlogPreviewPage({ searchParams }: Props) {
  const raw = (await searchParams).token;
  const token = Array.isArray(raw) ? raw[0] : raw;
  const record = token ? await verifyPreviewToken(token) : null;
  if (!record) {
    return (
      <main className="min-h-[60vh] bg-slate-50 pt-32 pb-20 px-5">
        <div className="mx-auto max-w-lg rounded-xl border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900">Preview link not valid</h1>
          <p className="mt-3 text-slate-600">This preview link is missing, invalid or has expired. Generate a new preview from the admin CMS.</p>
        </div>
      </main>
    );
  }
  const view = buildBlogArticleView(toPublicBlog(record), listPublishedBlogs());
  return <BlogArticle view={view} preview />;
}
