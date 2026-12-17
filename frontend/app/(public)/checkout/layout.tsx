import type { Metadata } from 'next';

// Transactional page: never a search result.
export const metadata: Metadata = { title: 'Checkout', robots: { index: false, follow: false } };

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
