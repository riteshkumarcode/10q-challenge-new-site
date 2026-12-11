import type { Metadata } from 'next';
import './globals.css';
import { AuthProvider } from '@/contexts/AuthContext';
import { CartProvider } from '@/contexts/CartContext';
import { SideCart } from '@/components/layout/SideCart';

const fontVariable = 'font-sans';

export const metadata: Metadata = {
  metadataBase: new URL('https://10qchallenge.tech'),
  title: {
    default: '10Q Challenge | BITSAT, JEE Main, COMEDK, MET & VITEEE Preparation',
    template: '%s | 10Q Challenge',
  },
  description:
    'Online courses, computer-based mock tests and doubt support for BITSAT, JEE Main, COMEDK, MET and VITEEE aspirants.',
  keywords: [
    'BITSAT 2026',
    'BITSAT Crash Course',
    'BITSAT Mock Test Series',
    'JEE Main 2026',
    '10Q Challenge',
    'COMEDK Test Series',
    'Engineering Mentorship',
    'BITS Pilani Alumni Coaching',
  ],
  authors: [{ name: '10Q Challenge Team', url: 'https://10qchallenge.tech' }],
  creator: '10Q Challenge',
  publisher: '10Q Challenge',
  robots: {
    index: true,
    follow: true,
  },
  icons: {
    icon: '/site/assets/img/favicon.png',
    apple: '/site/assets/img/favicon.png',
  },
  openGraph: {
    type: 'website',
    locale: 'en_IN',
    url: 'https://10qchallenge.tech',
    siteName: '10Q Challenge',
    title: '10Q Challenge | Engineering Entrance Preparation',
    description:
      'Online courses, CBT mock tests and doubt support for engineering entrance aspirants.',
    images: [
      { url: '/site/assets/logo.png',
        alt: '10Q Challenge Exam Prep',
      },
    ],
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${fontVariable} scroll-smooth`}>
      <body className="font-sans antialiased text-slate-900 bg-[#FAFAFD] min-h-screen flex flex-col selection:bg-[#3d2c8d] selection:text-white">
        <AuthProvider>
          <CartProvider>
            {children}
            <SideCart />
          </CartProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
