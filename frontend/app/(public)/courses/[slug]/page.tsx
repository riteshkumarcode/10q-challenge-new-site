import type { Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getPublicCourse } from '@/lib/site/public-data';
import { CoursePage, coursePageMetadata } from '@/components/site/CoursePage';

export const dynamic = 'force-dynamic';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const course = getPublicCourse(slug);
  if (!course) return { title: 'Course not found', robots: { index: false } };
  return coursePageMetadata(course);
}

export default async function CourseDetailPage({ params }: Props) {
  const { slug } = await params;
  const course = getPublicCourse(slug);
  if (!course) notFound();
  // Canonical path: a preserved legacy URL (/course-detail/<old-slug>) when mapped, else /courses/<slug>.
  if (course.path !== `/courses/${slug}`) permanentRedirect(course.path);
  return <CoursePage course={course} />;
}
