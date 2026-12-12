import React from 'react';
import Navbar from '@/src/components/Navbar';
import Footer from '@/src/components/Footer';
import WhatsAppButton from '@/src/components/WhatsAppButton';
import { listNavigationExams, getSiteContact } from '@/lib/site/public-data';

// Original 10Q Challenge public shell (Navbar, Footer, floating WhatsApp button).
// Exam menus come from Exam Master (active exams marked Visible in the dropdown); contact
// details only from Platform Settings.
// Rendered per request: the build has no runtime data, so a prerendered page (About, Terms, Privacy…)
// would otherwise ship an empty Exam menu and no helpline number until the next build.
export const dynamic = 'force-dynamic';

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  const exams = listNavigationExams().map((e) => ({ slug: e.slug, name: e.name }));
  const contact = getSiteContact();

  return (
    <div className="flex flex-col min-h-screen bg-white text-slate-900 selection:bg-amber-400 selection:text-slate-950">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[10000] focus:rounded-xl focus:bg-amber-400 focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-slate-950">
        Skip to content
      </a>
      <Navbar exams={exams} helplinePhone={contact.phone} />
      <div id="main-content" className="flex-grow">
        {children}
      </div>
      <WhatsAppButton phone={contact.phone} />
      <Footer exams={exams} />
    </div>
  );
}
