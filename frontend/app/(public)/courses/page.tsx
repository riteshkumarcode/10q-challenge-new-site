import type { Metadata } from 'next';
import CourseAll from '@/src/views/CourseAll';
import { listPublicCourses, absoluteUrl } from '@/lib/site/public-data';
import { JsonLd } from '@/components/site/JsonLd';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Courses',
  description: 'Browse 10Q Challenge courses for BITSAT, JEE Main, COMEDK, MET and VITEEE with current prices and syllabus details.',
  alternates: { canonical: '/courses' },
  openGraph: { url: absoluteUrl('/courses'), title: 'Courses | 10Q Challenge', description: 'Online courses for engineering entrance exams.' },
};

export default function CoursesPage() {
  const courses = listPublicCourses();
  const exams = Array.from(new Set(courses.map((c) => c.exam).filter(Boolean) as string[])).sort();

  return (
    <>
      {courses.length > 0 && (
        <JsonLd
          data={{
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            itemListElement: courses.map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: absoluteUrl(`/courses/${c.slug}`), name: c.title })),
          }}
        />
      )}
      <CourseAll courses={courses} exams={exams} />
    </>
  );
}
