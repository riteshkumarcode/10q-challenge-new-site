import type { Metadata } from 'next';
import Blog from '@/src/views/Blog';
import { listPublishedBlogs, listBlogCategories, listBlogAuthors, blogSummary, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Blog',
  description: 'Exam strategy, preparation guidance and admissions advice for BITSAT, JEE Main, COMEDK, MET and VITEEE aspirants.',
  alternates: { canonical: '/blog', types: { 'application/rss+xml': '/api/blogs/feed.xml' } },
  openGraph: { url: absoluteUrl('/blog'), title: 'Blog | 10Q Challenge' },
};

type Props = { searchParams: Promise<{ search?: string }> };

export default async function BlogIndexPage({ searchParams }: Props) {
  const { search } = await searchParams;
  return (
    <Blog
      blogs={listPublishedBlogs().map(blogSummary)}
      categories={listBlogCategories()}
      authors={listBlogAuthors()}
      initialSearch={typeof search === 'string' ? search.slice(0, 100) : ''}
    />
  );
}
