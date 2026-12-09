import type { Metadata } from 'next';
import Mentorship from '@/src/views/Mentorship';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { listPublicCourses, listPublicExams, getSiteContact, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Mentorship',
  description: 'Personal guidance for engineering entrance aspirants. Register your interest in the 10Q Challenge mentorship programme.',
  alternates: { canonical: '/mentorship' },
  openGraph: { url: absoluteUrl('/mentorship'), title: 'Mentorship | 10Q Challenge' },
};

export default function MentorshipPage() {
  const contact = getSiteContact();
  return (
    <Mentorship
      courses={listPublicCourses({ mentorship: true })}
      exams={listPublicExams().map((e) => ({ slug: e.slug, name: e.name }))}
      consultHref={whatsappHref(contact.phone, 'Hi 10Q Challenge! I need guidance on choosing a mentorship programme.') || '/contact?topic=Mentorship'}
    />
  );
}
