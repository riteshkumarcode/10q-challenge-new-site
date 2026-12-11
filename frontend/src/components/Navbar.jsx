'use client';

import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation } from '@/src/compat/router';
import {
  ShoppingCart,
  Menu,
  X,
  ChevronDown,
  User,
  UserPlus,
  LogOut,
  BookOpen,
  GraduationCap,
  Sparkles,
  Phone,
  FileCheck,
  ShieldCheck,
  Award,
  Home,
  Info,
  Newspaper,
  Mail,
  LayoutDashboard,
} from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useCart } from '@/contexts/CartContext';

// Original dropdown badges/labels, keyed by exam slug (exams themselves come from Exam Master).
const EXAM_TAGS = { bitsat: 'Top Choice', comedk: 'Engineering', jee: 'National', 'manipal-met': 'Private', viteee: 'Vellore' };

/** @param {Record<string, any>} props */
export default function Navbar({ cartCount: externalCartCount = 0, exams = [], helplinePhone = null }) {
  const [isScrolled, setIsScrolled] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeDropdown, setActiveDropdown] = useState(null);
  const location = useLocation();
  const closeButtonRef = useRef(null);
  const menuButtonRef = useRef(null);

  const auth = useAuth();
  const user = auth?.user || null;
  const isAuthenticated = auth?.isAuthenticated || false;
  const isAdmin = auth?.isAdmin || false;
  const logout = auth?.logout || (() => {});

  const cartContext = useCart();
  const cartItemsCount = cartContext?.totalItems ?? externalCartCount;

  // Track window scroll for transparent/solid navbar styling
  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };
    window.addEventListener('scroll', handleScroll);
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
    setActiveDropdown(null);
  }, [location.pathname]);

  // Lock body scroll when mobile menu is open
  // (overflow only: a body-level touch-action lock can block scrolling inside the drawer on iOS).
  // Focus moves to the close button on open and back to the menu button on close.
  useEffect(() => {
    if (!mobileMenuOpen) return undefined;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const t = window.setTimeout(() => closeButtonRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(t);
      document.body.style.overflow = previous;
      menuButtonRef.current?.focus({ preventScroll: true });
    };
  }, [mobileMenuOpen]);

  // Close on Escape key press
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const examOptions = exams.map((e) => ({ label: e.name, path: `/exam/${e.slug}`, tag: EXAM_TAGS[e.slug] || null }));

  const mentorshipOptions = [
    ...exams.map((e) => ({ label: `${e.name} Mentorship`, path: `/mentorship/${e.slug}` })),
    { label: 'All Mentorship Programs', path: '/mentorship' },
  ];

  const isCourses = location.pathname === '/courses' || location.pathname?.startsWith('/courses/');
  const isTestSeries = location.pathname?.startsWith('/test-series');
  const isExams = location.pathname === '/exams' || !!location.pathname?.startsWith('/exam/');
  const isMentorship = !!location.pathname?.startsWith('/mentorship');
  const helplineHref = helplinePhone ? `tel:${helplinePhone.replace(/[^\d+]/g, '')}` : null;

  const toggleMobileDropdown = (name) => {
    setActiveDropdown((prev) => (prev === name ? null : name));
  };

  const closeMenu = () => {
    setMobileMenuOpen(false);
    setActiveDropdown(null);
  };

  return (
    <>
      {/* GLOBAL NAVBAR HEADER */}
      <header
        className={`fixed top-0 left-0 right-0 z-40 transition-all duration-300 ${
          isScrolled
            ? 'bg-[#181038]/95 backdrop-blur-md shadow-xl py-3 border-b border-purple-900/40'
            : 'bg-[#1b143c] py-4 border-b border-purple-900/30'
        }`}
      >
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between">
            {/* Brand Logo */}
            <Link to="/" className="flex items-center space-x-3 group shrink-0">
              <img
                src="/site/assets/logo_yellow.png"
                alt="10Q Challenge Logo"
                className="h-10 sm:h-11 w-auto object-contain group-hover:scale-105 transition-transform"
              />
            </Link>

            {/* Desktop Navigation Links */}
            <nav className="hidden lg:flex items-center space-x-2">
              <Link
                to="/"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  location.pathname === '/'
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                Home
              </Link>

              {/* Courses Link */}
              <Link
                to="/courses"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  isCourses
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                Courses
              </Link>

              {/* Test Series Link */}
              <Link
                to="/test-series"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  isTestSeries
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                Test Series
              </Link>

              {/* Exam Dropdown */}
              <div className="relative group">
                <button
                  type="button"
                  className="flex items-center space-x-1.5 font-semibold text-sm text-slate-200 hover:text-white px-3.5 py-1.5 rounded-xl hover:bg-[#3d2c8d]/70 group-hover:bg-[#3d2c8d] group-hover:text-white transition-all cursor-pointer"
                >
                  <span>Exam</span>
                  <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-[#f43f5e] transition-transform group-hover:rotate-180" />
                </button>
                <div className="absolute top-full left-0 w-56 bg-[#1f1747] border border-purple-800/50 rounded-2xl shadow-2xl p-2 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 transform translate-y-2 group-hover:translate-y-0 z-50">
                  {examOptions.map((item) => (
                    <Link
                      key={item.label}
                      to={item.path}
                      className="flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-200 hover:bg-[#3d2c8d] hover:text-white transition-all"
                    >
                      <span>{item.label}</span>
                      {item.tag && (
                        <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-purple-900/60 text-amber-400">
                          {item.tag}
                        </span>
                      )}
                    </Link>
                  ))}
                  <Link
                    to="/exams"
                    className="flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-bold text-amber-400 hover:bg-[#3d2c8d] hover:text-white transition-all"
                  >
                    <span>All Exams</span>
                  </Link>
                </div>
              </div>

              {/* Mentorship Dropdown */}
              <div className="relative group">
                <button
                  type="button"
                  className="flex items-center space-x-1.5 font-semibold text-sm text-slate-200 hover:text-white px-3.5 py-1.5 rounded-xl hover:bg-[#3d2c8d]/70 group-hover:bg-[#3d2c8d] group-hover:text-white transition-all cursor-pointer"
                >
                  <span>Mentorship</span>
                  <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-[#f43f5e] transition-transform group-hover:rotate-180" />
                </button>
                <div className="absolute top-full left-0 w-64 bg-[#1f1747] border border-purple-800/50 rounded-2xl shadow-2xl p-2 opacity-0 invisible group-hover:opacity-100 group-hover:visible transition-all duration-200 transform translate-y-2 group-hover:translate-y-0 z-50">
                  {mentorshipOptions.map((item) => (
                    <Link
                      key={item.label}
                      to={item.path}
                      className="block px-3.5 py-2.5 rounded-xl text-sm font-bold text-slate-200 hover:bg-[#3d2c8d] hover:text-white transition-all"
                    >
                      {item.label}
                    </Link>
                  ))}
                </div>
              </div>

              <Link
                to="/about"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  location.pathname === '/about'
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                About us
              </Link>

              <Link
                to="/blog"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  location.pathname?.startsWith('/blog')
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                Blogs
              </Link>

              <Link
                to="/contact"
                className={`font-semibold text-sm px-3.5 py-1.5 rounded-xl transition-all ${
                  location.pathname === '/contact'
                    ? 'text-[#f43f5e] bg-[#3d2c8d]/60 font-bold'
                    : 'text-slate-200 hover:text-white hover:bg-[#3d2c8d]/40'
                }`}
              >
                Contact us
              </Link>
            </nav>

            {/* Desktop Right Action Buttons */}
            <div className="hidden lg:flex items-center space-x-3.5">
              {/* Cart Icon */}
              <Link
                to="/cart"
                className="relative p-2.5 rounded-xl text-slate-200 hover:text-[#f43f5e] hover:bg-[#3d2c8d]/40 transition-colors"
                aria-label="View Shopping Cart"
              >
                <ShoppingCart className="w-5 h-5" />
                {cartItemsCount > 0 && (
                  <span className="absolute top-1 right-1 bg-[#20D66B] text-slate-950 font-black text-[10px] w-4 h-4 rounded-full flex items-center justify-center border border-[#1b143c] shadow-sm animate-in zoom-in">
                    {cartItemsCount}
                  </span>
                )}
              </Link>

              {/* Logged In User Pill OR Sign In / Register Buttons */}
              {isAuthenticated && user ? (
                <div className="flex items-center space-x-2">
                  <Link
                    to={isAdmin ? '/admin/dashboard' : '/student/dashboard'}
                    className="flex items-center space-x-2 px-3.5 py-1.5 rounded-full bg-[#36277b] hover:bg-[#433296] border border-purple-700/50 text-white text-xs font-bold transition-all shadow-sm"
                  >
                    <div className="w-5 h-5 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center font-black text-[10px]">
                      {user.fullName?.charAt(0) || 'U'}
                    </div>
                    <span className="truncate max-w-[100px]">{user.fullName}</span>
                  </Link>

                  <button
                    onClick={logout}
                    className="p-2 text-slate-400 hover:text-rose-400 hover:bg-[#3d2c8d]/40 rounded-xl transition-colors"
                    title="Sign Out"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <>
                  <Link
                    to="/login"
                    className="px-4 py-2 text-xs font-bold text-slate-200 hover:text-white bg-[#36277b] hover:bg-[#423194] rounded-full border border-purple-800/40 transition-all flex items-center space-x-1.5"
                  >
                    <span>Sign In</span>
                  </Link>

                  <Link
                    to="/register"
                    className="px-5 py-2 text-xs font-bold text-white bg-[#f43f5e] hover:bg-[#e11d48] rounded-full shadow-md transition-all flex items-center space-x-1.5 cursor-pointer"
                  >
                    <span>Register</span>
                  </Link>
                </>
              )}
            </div>

            {/* Mobile Actions: Cart & Hamburger Button */}
            <div className="flex items-center space-x-2 lg:hidden">
              <Link
                to="/cart"
                className="relative p-2.5 rounded-xl text-slate-200 hover:text-[#f43f5e] transition-colors"
                aria-label="Shopping Cart"
              >
                <ShoppingCart className="w-6 h-6" />
                {cartItemsCount > 0 && (
                  <span className="absolute top-1 right-1 bg-[#20D66B] text-slate-950 font-black text-[10px] w-4 h-4 rounded-full flex items-center justify-center border border-[#1b143c]">
                    {cartItemsCount}
                  </span>
                )}
              </Link>

              <button
                ref={menuButtonRef}
                type="button"
                onClick={() => {
                  if (!mobileMenuOpen) setActiveDropdown(isExams ? 'exam' : isMentorship ? 'mentorship' : null);
                  setMobileMenuOpen(!mobileMenuOpen);
                }}
                aria-controls="mobile-nav-panel"
                className="p-2.5 rounded-xl bg-[#2e2163] hover:bg-[#3c2b80] text-slate-100 hover:text-amber-400 focus:outline-none transition-colors border border-purple-800/40"
                aria-label={mobileMenuOpen ? 'Close Menu' : 'Open Menu'}
                aria-expanded={mobileMenuOpen}
              >
                {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* MOBILE NAVIGATION DRAWER (rendered outside the header so backdrop-filter cannot clip it) */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-[9999]" role="dialog" aria-modal="true" aria-label="Site navigation">
          {/* Backdrop */}
          <button
            type="button"
            tabIndex={-1}
            aria-hidden="true"
            onClick={closeMenu}
            className="absolute inset-0 w-full h-full bg-[#0b0620]/70 backdrop-blur-[2px] cursor-default animate-in fade-in duration-200"
          />

          {/* Panel */}
          <div
            id="mobile-nav-panel"
            className="absolute inset-y-0 right-0 flex flex-col w-[88vw] max-w-[22rem] h-[100dvh] bg-[#160d33] text-white border-l border-white/10 shadow-[0_0_40px_rgba(0,0,0,0.45)] animate-in slide-in-from-right duration-200"
          >
            {/* Header: logo and close button share one 64px row */}
            <div className="shrink-0 h-16 px-4 flex items-center justify-between border-b border-white/10">
              <Link to="/" onClick={closeMenu} className="flex items-center h-10 rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400" aria-label="10Q Challenge home">
                <img src="/site/assets/logo_yellow.png" alt="10Q Challenge" className="h-9 w-auto object-contain" />
              </Link>
              <button
                ref={closeButtonRef}
                type="button"
                onClick={closeMenu}
                className="w-10 h-10 rounded-xl flex items-center justify-center text-slate-300 hover:text-white hover:bg-white/10 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
              {isAuthenticated && user && (
                <div className="mx-4 mt-4 p-3.5 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center gap-3">
                  <div className="w-11 h-11 rounded-full bg-amber-400 text-[#1b143c] font-extrabold flex items-center justify-center text-base shrink-0" aria-hidden="true">
                    {(user.fullName || 'U').trim().charAt(0).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-white truncate">{user.fullName}</p>
                    <p className="text-xs text-slate-400 truncate">{user.email}</p>
                    {!isAdmin && user.targetExam && <p className="text-xs text-slate-400 mt-0.5">Target exam: <span className="text-slate-200">{user.targetExam}</span></p>}
                    {isAdmin && <p className="text-xs text-slate-400 mt-0.5">Administrator</p>}
                  </div>
                </div>
              )}

              <nav aria-label="Main" className="px-3 py-3">
                <ul className="space-y-0.5">
                  <li><DrawerLink to="/" icon={Home} label="Home" active={location.pathname === '/'} onNavigate={closeMenu} /></li>
                  <li><DrawerLink to="/courses" icon={BookOpen} label="All Courses" active={isCourses} onNavigate={closeMenu} /></li>
                  <li><DrawerLink to="/test-series" icon={FileCheck} label="Test Series & Mocks" active={isTestSeries} onNavigate={closeMenu} /></li>
                  <li>
                    <DrawerSection
                      id="exam"
                      icon={GraduationCap}
                      label="Exams Supported"
                      open={activeDropdown === 'exam'}
                      active={isExams}
                      onToggle={() => toggleMobileDropdown('exam')}
                      items={[...examOptions.map((o) => ({ label: o.label, path: o.path })), { label: 'All exams', path: '/exams' }]}
                      pathname={location.pathname}
                      onNavigate={closeMenu}
                    />
                  </li>
                  <li>
                    <DrawerSection
                      id="mentorship"
                      icon={Award}
                      label="Mentorship"
                      open={activeDropdown === 'mentorship'}
                      active={isMentorship}
                      onToggle={() => toggleMobileDropdown('mentorship')}
                      items={mentorshipOptions}
                      pathname={location.pathname}
                      onNavigate={closeMenu}
                    />
                  </li>
                  <li><DrawerLink to="/about" icon={Info} label="About Us" active={location.pathname === '/about'} onNavigate={closeMenu} /></li>
                  <li><DrawerLink to="/blog" icon={Newspaper} label="Blog & Study Tips" active={!!location.pathname?.startsWith('/blog')} onNavigate={closeMenu} /></li>
                  <li><DrawerLink to="/contact" icon={Mail} label="Contact Us" active={location.pathname === '/contact'} onNavigate={closeMenu} /></li>
                </ul>
              </nav>
            </div>

            {/* Footer: always visible, respects the iOS home indicator */}
            <div className="shrink-0 border-t border-white/10 bg-[#120a2b] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] space-y-2">
              {isAuthenticated && user ? (
                <>
                  <Link
                    to={isAdmin ? '/admin/dashboard' : '/student/dashboard'}
                    onClick={closeMenu}
                    className="flex items-center justify-center gap-2 w-full h-11 rounded-xl bg-amber-400 hover:bg-amber-300 text-[#1b143c] text-sm font-bold transition-colors"
                  >
                    <LayoutDashboard className="w-4 h-4" aria-hidden="true" />
                    {isAdmin ? 'Open Admin Panel' : 'Go to Dashboard'}
                  </Link>
                  <div className="grid grid-cols-2 gap-2">
                    {!isAdmin ? (
                      <Link to="/student/courses" onClick={closeMenu} className="flex items-center justify-center gap-1.5 h-10 rounded-xl border border-white/15 text-slate-200 hover:bg-white/10 text-[13px] font-semibold transition-colors">
                        <BookOpen className="w-4 h-4" aria-hidden="true" /> My Courses
                      </Link>
                    ) : (
                      <Link to="/student/dashboard" onClick={closeMenu} className="flex items-center justify-center gap-1.5 h-10 rounded-xl border border-white/15 text-slate-200 hover:bg-white/10 text-[13px] font-semibold transition-colors">
                        <User className="w-4 h-4" aria-hidden="true" /> Student view
                      </Link>
                    )}
                    <button
                      type="button"
                      onClick={() => { logout(); closeMenu(); }}
                      className="flex items-center justify-center gap-1.5 h-10 rounded-xl border border-white/15 text-slate-300 hover:text-rose-300 hover:bg-white/10 text-[13px] font-semibold transition-colors"
                    >
                      <LogOut className="w-4 h-4" aria-hidden="true" /> Sign out
                    </button>
                  </div>
                </>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <Link to="/login" onClick={closeMenu} className="flex items-center justify-center h-11 rounded-xl border border-white/15 text-slate-100 hover:bg-white/10 text-sm font-semibold transition-colors">
                    Sign In
                  </Link>
                  <Link to="/register" onClick={closeMenu} className="flex items-center justify-center h-11 rounded-xl bg-[#f43f5e] hover:bg-[#e11d48] text-white text-sm font-bold transition-colors">
                    Register
                  </Link>
                </div>
              )}

              {helplineHref && (
                <a href={helplineHref} className="flex items-center justify-center gap-2 h-9 text-xs text-slate-400 hover:text-amber-300 transition-colors">
                  <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Helpline <span className="font-semibold text-slate-200">{helplinePhone}</span></span>
                </a>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** One drawer row. The selected page gets a soft background, white text and an amber marker. */
function DrawerLink({ to, icon: Icon, label, active, onNavigate }) {
  return (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={`relative flex items-center gap-3 h-12 pl-4 pr-3 rounded-xl text-[15px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400 ${
        active ? 'bg-white/[0.07] text-white font-semibold' : 'text-slate-300 font-medium hover:bg-white/[0.05] hover:text-white'
      }`}
    >
      {active && <span className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full bg-amber-400" aria-hidden="true" />}
      <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? 'text-amber-400' : 'text-slate-400'}`} aria-hidden="true" />
      <span className="truncate">{label}</span>
    </Link>
  );
}

/** Expandable drawer group (Exams Supported, Mentorship) with an animated height. */
function DrawerSection({ id, icon: Icon, label, open, active, onToggle, items, pathname, onNavigate }) {
  const panelId = `drawer-section-${id}`;
  return (
    <div>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className={`relative w-full flex items-center gap-3 h-12 pl-4 pr-3 rounded-xl text-[15px] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400 ${
          active ? 'text-white font-semibold' : 'text-slate-300 font-medium hover:bg-white/[0.05] hover:text-white'
        } ${open ? 'bg-white/[0.05]' : ''}`}
      >
        {active && <span className="absolute left-0 top-3 bottom-3 w-[3px] rounded-full bg-amber-400" aria-hidden="true" />}
        <Icon className={`w-[18px] h-[18px] shrink-0 ${active ? 'text-amber-400' : 'text-slate-400'}`} aria-hidden="true" />
        <span className="flex-1 text-left truncate">{label}</span>
        <ChevronDown className={`w-4 h-4 shrink-0 text-slate-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      <div id={panelId} className={`grid transition-[grid-template-rows] duration-200 ease-out ${open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'}`}>
        <ul className="overflow-hidden" aria-label={label}>
          {items.map((item) => {
            const current = pathname === item.path;
            return (
              <li key={item.path}>
                <Link
                  to={item.path}
                  onClick={onNavigate}
                  tabIndex={open ? 0 : -1}
                  aria-current={current ? 'page' : undefined}
                  className={`flex items-center h-10 pl-[2.875rem] pr-3 rounded-lg text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-400 ${
                    current ? 'text-amber-300 font-semibold' : 'text-slate-400 hover:text-white hover:bg-white/[0.04]'
                  }`}
                >
                  <span className="truncate">{item.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
