import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Blog from '@/src/views/Blog';
import { listPublishedBlogs, listBlogCategories, listBlogAuthors, blogSummary, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 9; // must match src/views/Blog.jsx
const DESCRIPTION = 'Exam strategy, preparation guidance and admissions advice for BITSAT, JEE Main, COMEDK, MET and VITEEE aspirants.';

type Props = { searchParams: Promise<{ search?: string; page?: string }> };

function pageNumber(raw: unknown): number {
  const n = typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : 1;
  return n >= 1 ? n : 1;
}

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const page = pageNumber((await searchParams).page);
  // Each listing page is its own canonical URL so the articles it links stay discoverable.
  const path = page > 1 ? `/blog?page=${page}` : '/blog';
  const title = page > 1 ? `Blog — Page ${page}` : 'Blog';
  return {
    title,
    description: DESCRIPTION,
    alternates: { canonical: path, types: { 'application/rss+xml': '/api/blogs/feed.xml' } },
    openGraph: { url: absoluteUrl(path), title: `${title} | 10Q Challenge` },
  };
}

export default async function BlogIndexPage({ searchParams }: Props) {
  const { search, page: rawPage } = await searchParams;
  const blogs = listPublishedBlogs().map(blogSummary);
  const initialSearch = typeof search === 'string' ? search.slice(0, 100) : '';
  const page = initialSearch ? 1 : pageNumber(rawPage);
  if (page > Math.max(1, Math.ceil(blogs.length / PAGE_SIZE))) notFound();
  return (
    <Blog
      key={page}
      blogs={blogs}
      categories={listBlogCategories()}
      authors={listBlogAuthors()}
      initialSearch={initialSearch}
      initialPage={page}
      basePath="/blog"
    />
  );
}
