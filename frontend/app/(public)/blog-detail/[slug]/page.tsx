import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getPublishedBlog, listPublishedBlogs, relatedBlogs, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';
import { publicBlogPath } from '@/lib/site/paths';
import PublicBlogDetail from '@/components/blog/PublicBlogDetail';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const blog = getPublishedBlog(slug); // unpublished => not found (no metadata leak)
  if (!blog) return { title: 'Article not found', robots: { index: false } };
  const title = blog.seoTitle || blog.title;
  const description = blog.seoDescription || blog.excerpt;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical: publicBlogPath(blog.slug) },
    authors: blog.author ? [{ name: blog.author }] : undefined,
    openGraph: {
      type: 'article',
      url: absoluteUrl(publicBlogPath(blog.slug)),
      title,
      description,
      publishedTime: blog.publishedAt || undefined,
      modifiedTime: blog.updatedAt || undefined,
      authors: blog.author ? [blog.author] : undefined,
      section: blog.category || undefined,
      tags: blog.tags,
      images: blog.coverImage ? [{ url: blog.coverImage, alt: blog.title }] : undefined,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

// /blog-detail/<slug> is the article URL of the legacy website and the canonical article URL.
export default async function BlogArticlePage({ params }: Props) {
  const { slug } = await params;
  const blog = getPublishedBlog(slug);
  if (!blog) {
    // The old site ignored letter case in article slugs: send case variants to the exact URL.
    const other = listPublishedBlogs().find((b) => b.slug.toLowerCase() === slug.toLowerCase());
    if (other) permanentRedirect(publicBlogPath(other.slug));
    notFound();
  }
  const related = relatedBlogs(blog, 3).map((r) => ({
    id: r.id, slug: r.slug, title: r.title, excerpt: r.excerpt, category: r.category, coverImage: r.coverImage, readingMinutes: r.readingMinutes,
  }));
  const url = absoluteUrl(publicBlogPath(blog.slug));

  return (
    <>
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: blog.title,
          description: blog.excerpt,
          mainEntityOfPage: url,
          url,
          ...(blog.coverImage ? { image: [absoluteUrl(blog.coverImage)] } : {}),
          ...(blog.publishedAt ? { datePublished: blog.publishedAt } : {}),
          ...(blog.updatedAt ? { dateModified: blog.updatedAt } : {}),
          ...(blog.author ? { author: { '@type': 'Person', name: blog.author } } : {}),
          publisher: { '@type': 'Organization', name: SITE_NAME, logo: { '@type': 'ImageObject', url: absoluteUrl('/site/assets/logo.png') } },
        }}
      />
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: absoluteUrl('/') },
            { '@type': 'ListItem', position: 2, name: 'Blog', item: absoluteUrl('/blog') },
            { '@type': 'ListItem', position: 3, name: blog.title, item: url },
          ],
        }}
      />
      <PublicBlogDetail article={blog} related={related} />
    </>
  );
}
