// Static promotional copy for the homepage hero (not admin-managed content).
// Every CTA points at an existing public route. A slide may carry an approved creative in `image`;
// without one, a built-in visual of the 10Q CBT interface is drawn in code (no stock photography).

export type HeroVisualKind = 'bitsat' | 'jee' | 'viteee' | 'series';

export interface HeroSlideData {
  key: string;
  /** Short name used by the slide indicators. */
  short: string;
  label: string;
  headline: { before: string; highlight: string; after: string };
  text: string;
  primary: { label: string; href: string };
  secondary: { label: string; href: string };
  visual: HeroVisualKind;
  floating: string;
  /** Optional approved promotional creative (site path or https URL) with its intrinsic size. */
  image?: { src: string; alt: string; width: number; height: number };
}

export const HERO_SLIDES: HeroSlideData[] = [
  {
    key: 'bitsat',
    short: 'BITSAT',
    label: 'BITSAT Preparation',
    headline: { before: 'Ace BITSAT With ', highlight: 'Confidence', after: '.' },
    text: 'Prepare smarter with chapter-wise practice, full-length mock tests and performance insights.',
    primary: { label: 'Explore BITSAT Test Series', href: '/test-series?exam=bitsat' },
    secondary: { label: 'Explore Courses', href: '/courses' },
    visual: 'bitsat',
    floating: 'Chapter-wise & full-length practice',
  },
  {
    key: 'jee-main',
    short: 'JEE Main',
    label: 'JEE Main Preparation',
    headline: { before: 'Turn Your Preparation Into ', highlight: 'Performance', after: '.' },
    text: 'Strengthen Physics, Chemistry and Mathematics with exam-focused practice and mock tests.',
    primary: { label: 'Explore JEE Test Series', href: '/test-series?exam=jee-main' },
    secondary: { label: 'Start Practicing', href: '/student/test-series' },
    visual: 'jee',
    floating: 'Section A & B practice',
  },
  {
    key: 'viteee',
    short: 'VITEEE',
    label: 'VITEEE Preparation',
    headline: { before: 'Your ', highlight: 'VIT Journey', after: ' Starts Here.' },
    text: 'Build confidence with structured practice, timed mock tests and performance analysis.',
    primary: { label: 'Explore VITEEE', href: '/exam/viteee' },
    secondary: { label: 'Explore Courses', href: '/courses' },
    visual: 'viteee',
    floating: 'Timed sectional practice',
  },
  {
    key: 'test-series',
    short: 'Test Series',
    label: 'Complete Exam Preparation',
    headline: { before: 'Practice. Analyse. ', highlight: 'Improve', after: '.' },
    text: 'Prepare for your target entrance examination with structured test series and detailed performance insights.',
    primary: { label: 'Explore All Test Series', href: '/test-series' },
    secondary: { label: 'Explore Exams', href: '/exams' },
    visual: 'series',
    floating: 'Detailed performance insights',
  },
];
