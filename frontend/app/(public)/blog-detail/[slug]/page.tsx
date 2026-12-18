import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getPublishedBlog, listPublishedBlogs, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { buildBlogArticleView, blogJsonLd } from '@/lib/site/blog-view';
import { JsonLd } from '@/components/site/JsonLd';
import { publicBlogPath } from '@/lib/site/paths';
import BlogArticle from '@/components/blog/BlogArticle';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const blog = getPublishedBlog(slug); // unpublished => not found (no metadata leak)
  if (!blog) return { title: 'Article not found', robots: { index: false } };
  const view = buildBlogArticleView(blog, listPublishedBlogs());
  const title = blog.seoTitle || blog.title;
  const description = blog.seoDescription || blog.excerpt;
  const realAuthor = view.author.isDefault ? undefined : view.author.name;
  return {
    title: { absolute: `${title} | ${SITE_NAME}` },
    description,
    alternates: { canonical: publicBlogPath(blog.slug) },
    authors: realAuthor ? [{ name: realAuthor }] : undefined,
    openGraph: {
      type: 'article',
      url: absoluteUrl(publicBlogPath(blog.slug)),
      title,
      description,
      publishedTime: view.publishedAt || undefined,
      // Only an explicit content update counts as a modification (not the import timestamp).
      modifiedTime: view.contentUpdatedAt || view.publishedAt || undefined,
      authors: realAuthor ? [realAuthor] : undefined,
      section: blog.category || undefined,
      tags: blog.tags,
      images: blog.coverImage ? [{ url: blog.coverImage, alt: blog.coverImageAlt || blog.title }] : undefined,
    },
    twitter: { card: 'summary_large_image', title, description },
  };
}

// /blog-detail/<slug> is the article URL of the legacy website and the canonical article URL.
export default async function BlogArticlePage({ params }: Props) {
  const { slug } = await params;
  const blog = getPublishedBlog(slug);
  const all = listPublishedBlogs();
  if (!blog) {
    // The old site ignored letter case in article slugs: send case variants to the exact URL.
    const other = all.find((b) => b.slug.toLowerCase() === slug.toLowerCase());
    if (other) permanentRedirect(publicBlogPath(other.slug));
    notFound();
  }
  const view = buildBlogArticleView(blog, all);
  return (
    <>
      {blogJsonLd(view).map((d, i) => <JsonLd key={i} data={d} />)}
      <BlogArticle view={view} />
    </>
  );
}
