// /llms.txt builder: a concise, factual site guide for AI crawlers (https://llmstxt.org format).
// Built on each request from the same public data the website shows, so it never lists inactive
// or archived products, invents claims, or exposes admin, student, API or contact details that an
// admin has not published in Platform Settings.
import {
  absoluteUrl,
  getSiteContact,
  listPublicCourses,
  listPublicExams,
  listPublicTestSeries,
  listPublishedBlogs,
} from '@/lib/site/public-data';
import { SITE_NAME } from '@/lib/site/format';

const clean = (s: string | null | undefined) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const short = (s: string | null | undefined, n = 160) => {
  const t = clean(s);
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const inr = (n: number) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(n)}`;

export function buildLlmsTxt(): string {
  const exams = listPublicExams();
  const courses = listPublicCourses();
  const tests = listPublicTestSeries();
  const blogs = listPublishedBlogs().slice(0, 15);
  const contact = getSiteContact();
  const out: string[] = [];

  out.push(`# ${SITE_NAME}`, '');
  out.push(`> ${SITE_NAME} is an online preparation platform for Indian engineering entrance examinations. It offers exam-focused courses organised by subject, chapter and topic, computer-based mock tests with a scorecard after each attempt, and study articles.`, '');
  if (exams.length) out.push(`Supported examinations: ${exams.map((e) => e.name).join(', ')}.`, '');

  out.push('## Main sections', '');
  out.push(`- [Home](${absoluteUrl('/')}): overview of the platform`);
  out.push(`- [Courses](${absoluteUrl('/courses')}): courses currently offered`);
  out.push(`- [Test Series & Mocks](${absoluteUrl('/test-series')}): computer-based mock tests`);
  out.push(`- [Exams](${absoluteUrl('/exams')}): exam guides for the supported examinations`);
  out.push(`- [Mentorship](${absoluteUrl('/mentorship')}): mentorship programmes by exam`);
  out.push(`- [Blog & Study Tips](${absoluteUrl('/blog')}): preparation articles`);
  out.push(`- [About Us](${absoluteUrl('/about')}): the team behind ${SITE_NAME}`);
  out.push(`- [Contact Us](${absoluteUrl('/contact')}): contact form and support details`, '');

  if (exams.length) {
    out.push('## Exam guides', '');
    for (const e of exams) out.push(`- [${e.name}](${absoluteUrl(`/exam/${e.slug}`)})${e.description ? `: ${short(e.description)}` : ''}`);
    out.push('');
  }

  out.push('## Courses', '');
  if (courses.length) {
    for (const c of courses) {
      const price = c.price ? ` (${inr(c.price.netPayable)})` : '';
      out.push(`- [${clean(c.title)}](${absoluteUrl(`/courses/${c.slug}`)})${price}${c.shortDescription ? `: ${short(c.shortDescription)}` : ''}`);
    }
  } else {
    out.push('- No course is open for enrolment at the moment. New courses are listed on the Courses page when they open.');
  }
  out.push('');

  out.push('## Test series', '');
  if (tests.length) {
    for (const t of tests) {
      const facts = [t.price != null ? (t.isFree ? 'free' : inr(t.price)) : null, t.totalQuestions ? `${t.totalQuestions} question${t.totalQuestions === 1 ? '' : 's'}` : null].filter(Boolean).join(', ');
      out.push(`- [${clean(t.title)}](${absoluteUrl(`/test-series/${t.slug}`)})${facts ? ` (${facts})` : ''}${t.description ? `: ${short(t.description)}` : ''}`);
    }
  } else {
    out.push('- No test series is available at the moment.');
  }
  out.push('');

  if (blogs.length) {
    out.push('## Articles', '');
    for (const b of blogs) out.push(`- [${clean(b.title)}](${absoluteUrl(`/blog/${b.slug}`)})${b.excerpt ? `: ${short(b.excerpt)}` : ''}`);
    out.push('');
  }

  out.push('## Policies', '');
  out.push(`- [Terms](${absoluteUrl('/terms')})`);
  out.push(`- [Privacy policy](${absoluteUrl('/privacy')})`);
  out.push(`- [Refund policy](${absoluteUrl('/refund-policy')})`);
  out.push(`- [Disclaimer](${absoluteUrl('/disclaimer')})`, '');

  out.push('## Contact', '');
  if (contact.email) out.push(`- Email: ${contact.email}`);
  if (contact.phone) out.push(`- Phone: ${contact.phone}`);
  out.push(`- Contact form: ${absoluteUrl('/contact')}`, '');

  return out.join('\n');
}

