import { permanentRedirect } from 'next/navigation';

// Articles live at the legacy website's URL structure: /blog-detail/<slug> (canonical).
export default async function BlogArticleRedirect({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  permanentRedirect(`/blog-detail/${encodeURIComponent(slug)}`);
}
