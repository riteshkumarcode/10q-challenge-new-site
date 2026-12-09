import { permanentRedirect } from 'next/navigation';

// Obsolete duplicate URL — permanently redirects to the canonical /blog/[slug].
export default async function LegacyBlogDetailRedirect({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  permanentRedirect(`/blog/${encodeURIComponent(slug)}`);
}
