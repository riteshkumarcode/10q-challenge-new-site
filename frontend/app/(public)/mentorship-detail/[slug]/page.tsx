import { permanentRedirect } from 'next/navigation';

// Obsolete duplicate URL — permanently redirects to the canonical /mentorship/[slug].
export default async function LegacyMentorshipDetailRedirect({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  permanentRedirect(`/mentorship/${encodeURIComponent(slug)}`);
}
