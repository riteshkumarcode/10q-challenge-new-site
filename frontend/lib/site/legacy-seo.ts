// SEO title / meta description of the legacy website's exam pages (10qchallenge.in/exam/<EXAM>),
// copied verbatim from the old pages (crawl of 2026-12-17). Used only while the exam record has
// no SEO of its own (Exam Master metaTitle / metaDescription always take precedence).
// The old Manipal (MET) page had no title or description of its own, so it has no entry.
export const LEGACY_EXAM_SEO: Record<string, { title: string; description: string }> = {
  bitsat: {
    title: 'BITSAT Preparation 2026 | Course, Mock Tests & Mentorship',
    description: 'Prepare for BITSAT 2026 with expert-led courses, full-length mock tests, smart study plans, and 1:1 mentorship. Start your BITSAT preparation today.',
  },
  comedk: {
    title: 'COMEDK Courses 2026 | Best Online Coaching & Preparation Program',
    description: 'Explore the best COMEDK courses for 2026. Get complete preparation with expert guidance, mock tests, and smart strategies to crack COMEDK and secure top colleges.',
  },
  jee: {
    title: 'JEE Preparation 2026 | Online Coaching, Test Series & Mentors',
    description: 'Complete JEE preparation for Class 11, 12 & droppers. Get structured courses, realistic mock tests, and personalized mentorship to boost your rank.',
  },
  viteee: {
    title: 'VITEEE Preparation 2026 | Mock Tests, Courses & Strategy',
    description: 'Crack VITEEE 2026 with targeted preparation, exam-level mock tests, topic-wise practice, and expert guidance designed for high scores.',
  },
};
