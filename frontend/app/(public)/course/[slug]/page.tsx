import { permanentRedirect } from 'next/navigation';

// Obsolete duplicate course-detail URL — permanently redirects to the canonical /courses/[slug].
export default async function LegacyCourseDetailRedirect({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  permanentRedirect(`/courses/${encodeURIComponent(slug)}`);
}
