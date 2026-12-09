import type { Metadata } from 'next';
import About from '@/src/views/About';
import { absoluteUrl } from '@/lib/site/public-data';

export const metadata: Metadata = {
  title: 'About Us',
  description: 'About 10Q Challenge, the team behind its engineering entrance preparation courses and test series.',
  alternates: { canonical: '/about' },
  openGraph: { url: absoluteUrl('/about'), title: 'About 10Q Challenge' },
};

export default function AboutPage() {
  return <About />;
}
