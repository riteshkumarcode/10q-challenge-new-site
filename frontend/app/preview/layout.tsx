import type { Metadata } from 'next';

// Admin-only previews (data comes from admin APIs that enforce permissions). Never indexed.
export const metadata: Metadata = { title: 'Preview', robots: { index: false, follow: false } };

export default function PreviewLayout({ children }: { children: React.ReactNode }) {
  return <div className="min-h-screen bg-white text-slate-900">{children}</div>;
}
