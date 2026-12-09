import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import Blog from '@/src/views/Blog';
import { listBlogCategories, listPublishedBlogs, blogSummary, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const cat = listBlogCategories().find((c) => c.slug === slug);
  if (!cat) return { title: 'Category not found', robots: { index: false } };
  return {
    title: `${cat.name} articles`,
    description: cat.description || `Articles about ${cat.name} from the 10Q Challenge blog.`,
    alternates: { canonical: `/blog/category/${cat.slug}` },
    openGraph: { url: absoluteUrl(`/blog/category/${cat.slug}`), title: `${cat.name} | 10Q Challenge Blog` },
  };
}

export default async function BlogCategoryPage({ params }: Props) {
  const { slug } = await params;
  const categories = listBlogCategories();
  const cat = categories.find((c) => c.slug === slug);
  if (!cat) notFound();
  return (
    <Blog
      blogs={listPublishedBlogs().filter((b) => b.categorySlug === cat.slug).map(blogSummary)}
      categories={categories}
      title={cat.name}
      crumbs={[{ label: 'Blogs', href: '/blog' }, { label: cat.name }]}
      intro={cat.description}
      showCategoryFilter={false}
    />
  );
}
