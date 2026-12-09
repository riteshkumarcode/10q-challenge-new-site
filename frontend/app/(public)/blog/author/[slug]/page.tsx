import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Blog from '@/src/views/Blog';
import { listBlogAuthors, listPublishedBlogs, blogSummary, absoluteUrl } from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const author = listBlogAuthors().find((a) => a.slug === slug);
  if (!author) return { title: 'Author not found', robots: { index: false } };
  return {
    title: `${author.name} — articles`,
    description: author.bio || `Articles by ${author.name} on the 10Q Challenge blog.`,
    alternates: { canonical: `/blog/author/${author.slug}` },
    openGraph: { type: 'profile', url: absoluteUrl(`/blog/author/${author.slug}`), title: author.name },
  };
}

export default async function BlogAuthorPage({ params }: Props) {
  const { slug } = await params;
  const author = listBlogAuthors().find((a) => a.slug === slug);
  if (!author) notFound();
  const blogs = listPublishedBlogs().filter((b) => b.authorSlug === author.slug).map(blogSummary);
  const intro = [author.role, author.bio].filter(Boolean).join(' — ') || null;
  return (
    <>
      <JsonLd data={{ '@context': 'https://schema.org', '@type': 'Person', name: author.name, ...(author.role ? { jobTitle: author.role } : {}), ...(author.bio ? { description: author.bio } : {}), url: absoluteUrl(`/blog/author/${author.slug}`) }} />
      <Blog
        blogs={blogs}
        title={`Articles by ${author.name}`}
        crumbs={[{ label: 'Blogs', href: '/blog' }, { label: author.name }]}
        intro={intro}
        showCategoryFilter={false}
      />
    </>
  );
}
