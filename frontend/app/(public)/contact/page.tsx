import type { Metadata } from 'next';
import Contact from '@/src/views/Contact';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { getSiteContact, SOCIAL_LINKS, absoluteUrl } from '@/lib/site/public-data';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Contact Us',
  description: 'Send an enquiry to the 10Q Challenge team about courses, test series, mentorship or admissions guidance.',
  alternates: { canonical: '/contact' },
  openGraph: { url: absoluteUrl('/contact'), title: 'Contact 10Q Challenge' },
};

type Props = { searchParams: Promise<{ topic?: string }> };

export default async function ContactPage({ searchParams }: Props) {
  const { topic } = await searchParams;
  const contact = getSiteContact();
  return (
    <Contact
      contact={{ phone: contact.phone, email: contact.email }}
      whatsappUrl={whatsappHref(contact.phone, 'Hi 10Q Challenge!')}
      defaultTopic={typeof topic === 'string' ? topic.slice(0, 150) : ''}
      socialLinks={SOCIAL_LINKS}
    />
  );
}
