import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import './auth.css';

/**
 * Page frame for sign-in, registration and password pages: a purple branding panel with the
 * illustration on desktop, a compact branded bar on phones, and the white form column.
 */
export default function AuthShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-brand" aria-label="10Q Challenge Courses">
        <div className="auth-brand-art">
          {/* Decorative: the panel text below says what the page is. */}
          <img src="/site/assets/img/auth/auth-1.svg" alt="" width={626} height={552} />
        </div>
        <div className="auth-brand-copy">
          <p className="auth-brand-kicker">Welcome to</p>
          <p className="auth-brand-title">10Q Challenge Courses.</p>
          <p className="auth-brand-text">
            A smart learning platform for entrance exams like JEE, BITSAT, VITEEE and more.
          </p>
        </div>
      </aside>

      <div className="auth-main">
        <div className="auth-mobile-bar">
          <Link href="/" className="auth-logo" aria-label="10Q Challenge home">
            <img src="/site/assets/logo_yellow.png" alt="10Q Challenge" width={43} height={40} />
          </Link>
          <Link href="/" className="auth-back">
            <ArrowLeft size={18} aria-hidden="true" />
            <span>Back to Home</span>
          </Link>
        </div>
        <div className="auth-mobile-intro">
          <strong>10Q Challenge Courses</strong>
          Smart preparation for JEE, BITSAT, VITEEE and more.
        </div>

        <div className="auth-top">
          <Link href="/" className="auth-logo" aria-label="10Q Challenge home">
            <img src="/site/assets/logo.png" alt="10Q Challenge" width={56} height={56} />
          </Link>
          <Link href="/" className="auth-back">
            <ArrowLeft size={18} aria-hidden="true" />
            <span>Back to Home</span>
          </Link>
        </div>

        <main className="auth-content" id="main-content">
          {children}
        </main>
      </div>
    </div>
  );
}
