import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import Mentorship from '@/src/views/Mentorship';
import { whatsappHref } from '@/src/components/WhatsAppButton';
import { getPublicExam, listPublicCourses, listPublicExams, getSiteContact, absoluteUrl, SITE_NAME } from '@/lib/site/public-data';
import { listLegacyInfoPages } from '@/lib/site/legacy-pages';
import { LegacyProgrammes } from '@/components/site/LegacyProgrammes';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) return { title: 'Mentorship', robots: { index: false } };
  return {
    title: { absolute: `${found.exam.name} Mentorship | ${SITE_NAME}` },
    description: `Personal mentorship for ${found.exam.name} aspirants. Register your interest with 10Q Challenge.`,
    alternates: { canonical: `/mentorship/${found.exam.slug}` },
    openGraph: { url: absoluteUrl(`/mentorship/${found.exam.slug}`), title: `${found.exam.name} Mentorship` },
  };
}

export default async function ExamMentorshipPage({ params }: Props) {
  const { slug } = await params;
  const found = getPublicExam(slug);
  if (!found) notFound();
  if (!found.canonical) permanentRedirect(`/mentorship/${found.exam.slug}`);
  const { exam } = found;
  const contact = getSiteContact();
  // Mentorship programmes the legacy /mentorship/<exam> page listed (information pages).
  const legacyMentorship = listLegacyInfoPages({ examSlug: exam.slug }).filter((p) => p.showInMentorship);
  return (
    <>
    <Mentorship
      courses={listPublicCourses({ mentorship: true, exam: exam.name })}
      exams={listPublicExams().map((e) => ({ slug: e.slug, name: e.name }))}
      selectedExam={{ slug: exam.slug, name: exam.name }}
      consultHref={
        whatsappHref(contact.phone, `Hi 10Q Challenge! I need guidance on ${exam.name} mentorship.`) ||
        `/contact?topic=${encodeURIComponent(`Mentorship - ${exam.name}`)}`
      }
    />
      <LegacyProgrammes pages={legacyMentorship} examName={exam.name} heading={`${exam.name} mentorship programmes`} />
    </>
  );
}
