'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  Calendar,
  Clock,
  User,
  Share2,
  Bookmark,
  Check,
  ChevronRight,
  Home,
  BookOpen,
  ArrowRight,
  Sparkles,
  ShieldCheck,
  Tag,
  ArrowLeft,
  ExternalLink,
  MessageCircle,
  Eye,
  List,
} from 'lucide-react';
import { BlogRecord } from '@/lib/content/types';
import { serializeJsonLd } from '@/lib/content/security';

/** Server-rendered published article (from lib/site/public-data). */
export interface ServerArticle {
  id: number;
  slug: string;
  title: string;
  excerpt: string;
  contentHtml: string;
  author: string | null;
  authorSlug: string | null;
  category: string | null;
  categorySlug: string | null;
  tags: string[];
  coverImage: string | null;
  publishedAt: string;
  updatedAt: string;
  readingMinutes: number;
  toc: Array<{ id: string; text: string; level: 2 | 3 }>;
}

export interface ServerArticleSummary {
  id: number;
  slug: string;
  title: string;
  excerpt: string;
  category: string | null;
  coverImage: string | null;
  readingMinutes: number;
}

interface PublicBlogDetailProps {
  slug?: string;
  previewToken?: string;
  /** When provided, the article is rendered from server data (no client fetch). */
  article?: ServerArticle;
  related?: ServerArticleSummary[];
}

function articleToRecord(a: ServerArticle): BlogRecord {
  return {
    id: a.id,
    slug: a.slug,
    title: a.title,
    excerpt: a.excerpt,
    content: '',
    author: a.author || '10Q Challenge',
    category: a.category || '',
    tags: a.tags,
    coverImage: a.coverImage || '',
    coverImageAlt: a.title,
    readTime: `${a.readingMinutes} min read`,
    status: 'Published',
    publishedAt: a.publishedAt,
    createdAt: a.publishedAt,
    updatedAt: a.updatedAt,
    viewsCount: 0,
  } as unknown as BlogRecord;
}

function summaryToRecord(r: ServerArticleSummary): BlogRecord {
  return {
    id: r.id, slug: r.slug, title: r.title, excerpt: r.excerpt, category: r.category || '',
    coverImage: r.coverImage || '', coverImageAlt: r.title, readTime: `${r.readingMinutes} min read`,
  } as unknown as BlogRecord;
}

// Article HTML typography matching the original dark article styling.
const ARTICLE_HTML_CLASS =
  'text-slate-300 leading-relaxed space-y-6 ' +
  '[&_h2]:text-2xl [&_h2]:sm:text-3xl [&_h2]:font-black [&_h2]:text-slate-100 [&_h2]:pt-6 [&_h2]:pb-2 [&_h2]:border-b [&_h2]:border-slate-800/80 [&_h2]:scroll-mt-32 ' +
  '[&_h3]:text-xl [&_h3]:sm:text-2xl [&_h3]:font-bold [&_h3]:text-amber-400 [&_h3]:pt-4 [&_h3]:pb-1 [&_h3]:scroll-mt-32 ' +
  '[&_h4]:text-lg [&_h4]:font-bold [&_h4]:text-slate-100 ' +
  '[&_ul]:list-disc [&_ul]:pl-6 [&_ul]:space-y-2 [&_ol]:list-decimal [&_ol]:pl-6 [&_ol]:space-y-2 ' +
  '[&_blockquote]:p-4 [&_blockquote]:bg-slate-900 [&_blockquote]:border-l-4 [&_blockquote]:border-amber-400 [&_blockquote]:rounded-r-2xl [&_blockquote]:italic ' +
  '[&_a]:text-amber-400 [&_a]:underline [&_strong]:text-slate-100 ' +
  '[&_table]:w-full [&_table]:text-xs [&_table]:border [&_table]:border-slate-800 [&_th]:p-3 [&_th]:text-amber-400 [&_th]:bg-slate-950 [&_td]:p-3 [&_td]:border-t [&_td]:border-slate-800 ' +
  '[&_img]:rounded-2xl [&_img]:border [&_img]:border-slate-800';

export default function PublicBlogDetail({ slug, previewToken, article, related }: PublicBlogDetailProps) {
  const serverMode = Boolean(article);
  const [blog, setBlog] = useState<BlogRecord | null>(() => (article ? articleToRecord(article) : null));
  const [relatedBlogs, setRelatedBlogs] = useState<BlogRecord[]>(() => (related || []).map(summaryToRecord));
  const [isLoading, setIsLoading] = useState(!serverMode);
  const [error, setError] = useState<string | null>(null);
  const [isCopied, setIsCopied] = useState(false);
  const [activeSection, setActiveSection] = useState<string>('');

  useEffect(() => {
    if (serverMode) return;
    let isMounted = true;
    async function loadArticle() {
      setIsLoading(true);
      setError(null);
      try {
        let endpoint = '';
        if (previewToken) {
          endpoint = `/api/blogs/preview?token=${encodeURIComponent(previewToken)}`;
        } else if (slug) {
          endpoint = `/api/blogs/${encodeURIComponent(slug)}`;
        } else {
          throw new Error('No article slug or preview token provided.');
        }

        const res = await fetch(endpoint);
        const json = await res.json();

        if (!res.ok || !json.success || !json.data) {
          throw new Error(json.error || 'Article not found or not published.');
        }

        if (isMounted) {
          setBlog(json.data);

          // Update Document Title
          if (typeof document !== 'undefined') {
            document.title = `${json.data.seo?.seoTitle || json.data.title} | 10Q Challenge`;
          }

          // Fetch related articles from same category
          if (json.data.category) {
            try {
              const relRes = await fetch(`/api/blogs?category=${encodeURIComponent(json.data.category)}&limit=4`);
              if (relRes.ok) {
                const relJson = await relRes.json();
                if (relJson.success && Array.isArray(relJson.data)) {
                  setRelatedBlogs(relJson.data.filter((b: BlogRecord) => b.id !== json.data.id).slice(0, 3));
                }
              }
            } catch (_) {}
          }
        }
      } catch (err: any) {
        if (isMounted) {
          setError(err.message || 'Failed to load article.');
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    loadArticle();
    return () => {
      isMounted = false;
    };
  }, [slug, previewToken, serverMode]);

  // Extract Table of Contents from content
  const tableOfContents = React.useMemo(() => {
    if (article) return article.toc;
    if (!blog?.content) return [];
    const lines = blog.content.split('\n');
    const items: { id: string; text: string; level: number }[] = [];
    for (const line of lines) {
      const h2Match = line.match(/^##\s+(.+)$/);
      const h3Match = line.match(/^###\s+(.+)$/);
      if (h2Match) {
        const text = h2Match[1].trim();
        const id = text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        items.push({ id, text, level: 2 });
      } else if (h3Match) {
        const text = h3Match[1].trim();
        const id = text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
        items.push({ id, text, level: 3 });
      }
    }
    return items;
  }, [blog?.content, article]);

  // Social Share Handlers
  const handleCopyLink = () => {
    if (typeof window !== 'undefined') {
      navigator.clipboard.writeText(window.location.href);
      setIsCopied(true);
      setTimeout(() => setIsCopied(false), 2000);
    }
  };

  const shareOnWhatsApp = () => {
    if (typeof window === 'undefined' || !blog) return;
    const text = encodeURIComponent(`*${blog.title}*\n${blog.excerpt}\n\nRead full article here: ${window.location.href}`);
    window.open(`https://api.whatsapp.com/send?text=${text}`, '_blank');
  };

  const shareOnTelegram = () => {
    if (typeof window === 'undefined' || !blog) return;
    const url = encodeURIComponent(window.location.href);
    const text = encodeURIComponent(blog.title);
    window.open(`https://t.me/share/url?url=${url}&text=${text}`, '_blank');
  };

  const shareOnTwitter = () => {
    if (typeof window === 'undefined' || !blog) return;
    const url = encodeURIComponent(window.location.href);
    const text = encodeURIComponent(`${blog.title} by @10QChallenge\n\n`);
    window.open(`https://twitter.com/intent/tweet?text=${text}&url=${url}`, '_blank');
  };

  if (isLoading) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 pt-28 pb-20 flex items-center justify-center px-4">
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-10 max-w-md w-full text-center space-y-4 shadow-xl">
          <div className="w-10 h-10 border-4 border-amber-400 border-t-transparent rounded-full animate-spin mx-auto" />
          <h3 className="text-base font-bold text-slate-200">Loading educational article...</h3>
          <p className="text-xs text-slate-500">Retrieving content from authoritative editorial engine</p>
        </div>
      </main>
    );
  }

  if (error || !blog) {
    return (
      <main className="min-h-screen bg-slate-950 text-slate-100 pt-28 pb-20 flex items-center justify-center px-4">
        <div className="bg-slate-900 border border-slate-800 rounded-3xl p-10 max-w-md w-full text-center space-y-4 shadow-xl">
          <div className="w-12 h-12 rounded-2xl bg-amber-400/10 text-amber-400 flex items-center justify-center mx-auto">
            <BookOpen className="w-6 h-6" />
          </div>
          <h1 className="text-2xl font-black text-slate-100">Article Not Found</h1>
          <p className="text-xs text-slate-400 leading-relaxed">
            {error || 'This article is currently in draft or is unavailable.'}
          </p>
          <Link
            href="/blog"
            className="inline-flex items-center gap-2 px-6 py-3 bg-amber-400 hover:bg-amber-500 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Return to All Blogs</span>
          </Link>
        </div>
      </main>
    );
  }

  // JSON-LD Structured Data for Article & Breadcrumbs
  const articleJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BlogPosting',
    headline: blog.seo?.seoTitle || blog.title,
    description: blog.seo?.metaDescription || blog.excerpt,
    image: [blog.coverImage || 'https://10qchallenge.tech/site/assets/img/blog/blog-1.jpg'],
    datePublished: blog.publishedAt || blog.createdAt,
    dateModified: blog.updatedAt || blog.createdAt,
    author: {
      '@type': 'Person',
      name: blog.author,
    },
    publisher: {
      '@type': 'Organization',
      name: '10Q Challenge',
      logo: {
        '@type': 'ImageObject',
        url: 'https://10qchallenge.tech/site/assets/images/logo.png',
      },
    },
    mainEntityOfPage: {
      '@type': 'WebPage',
      '@id': `https://10qchallenge.tech/blog-detail/${blog.slug}`,
    },
  };

  const breadcrumbsJsonLd = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      {
        '@type': 'ListItem',
        position: 1,
        name: 'Home',
        item: 'https://10qchallenge.tech',
      },
      {
        '@type': 'ListItem',
        position: 2,
        name: 'Blog',
        item: 'https://10qchallenge.tech/blog',
      },
      {
        '@type': 'ListItem',
        position: 3,
        name: blog.title,
        item: `https://10qchallenge.tech/blog-detail/${blog.slug}`,
      },
    ],
  };

  return (
    <>
      {/* Inject Structured Data (server-rendered pages emit their own) */}
      {!serverMode && (
        <>
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(articleJsonLd) }}
          />
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbsJsonLd) }}
          />
        </>
      )}

      <article className="min-h-screen bg-slate-950 text-slate-100 pt-28 pb-20">
        {/* Private Preview Banner */}
        {previewToken && (
          <div className="bg-amber-400 text-slate-950 py-2.5 px-4 text-center font-black text-xs sticky top-16 z-40 shadow-lg flex items-center justify-center gap-2">
            <Sparkles className="w-4 h-4" />
            <span>PRIVATE EDITORIAL PREVIEW MODE &bull; Active Token: {previewToken.slice(0, 10)}... &bull; Status: {blog.status}</span>
          </div>
        )}

        <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-8">
          {/* Breadcrumb Navigation */}
          <nav className="flex items-center gap-2 text-xs text-slate-400 overflow-x-auto whitespace-nowrap py-1">
            <Link href="/" className="hover:text-amber-400 transition-colors flex items-center gap-1">
              <Home className="w-3.5 h-3.5" />
              <span>Home</span>
            </Link>
            <ChevronRight className="w-3 h-3 text-slate-600" />
            <Link href="/blog" className="hover:text-amber-400 transition-colors">
              Blog
            </Link>
            {blog.category && (
              <>
                <ChevronRight className="w-3 h-3 text-slate-600" />
                {article?.categorySlug ? (
                  <Link href={`/blog/category/${article.categorySlug}`} className="text-amber-400 font-bold hover:text-amber-300">{blog.category}</Link>
                ) : (
                  <span className="text-amber-400 font-bold">{blog.category}</span>
                )}
              </>
            )}
          </nav>

          {/* Article Header */}
          <header className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {blog.category && (
                <span className="px-3 py-1 rounded-full text-xs font-black uppercase tracking-wider bg-amber-400 text-slate-950 shadow-sm">
                  {blog.category}
                </span>
              )}
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-900 border border-slate-800 text-slate-300 flex items-center gap-1">
                <Clock className="w-3 h-3 text-amber-400" />
                <span>{blog.readTime}</span>
              </span>
              {blog.viewsCount > 0 && (
                <span className="px-3 py-1 rounded-full text-xs font-semibold bg-slate-900 border border-slate-800 text-slate-400 flex items-center gap-1">
                  <Eye className="w-3 h-3 text-slate-400" />
                  <span>{blog.viewsCount} reads</span>
                </span>
              )}
            </div>

            <h1 className="text-3xl sm:text-4xl md:text-5xl font-black text-slate-100 tracking-tight leading-tight">
              {blog.title}
            </h1>

            <p className="text-base sm:text-lg text-slate-300 font-medium leading-relaxed">
              {blog.excerpt}
            </p>

            {/* Author Attribution Bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-800/80">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-amber-400/10 border border-amber-400/20 text-amber-400 flex items-center justify-center font-bold">
                  <User className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-1.5">
                    {article?.authorSlug ? (
                      <Link href={`/blog/author/${article.authorSlug}`} className="text-sm font-bold text-slate-200 hover:text-amber-400">{blog.author}</Link>
                    ) : (
                      <span className="text-sm font-bold text-slate-200">{blog.author}</span>
                    )}
                    <span title="Author">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                    </span>
                  </div>
                  <span className="text-xs text-slate-500">
                    Published on {new Date(blog.publishedAt || blog.createdAt).toLocaleDateString('en-US', {
                      month: 'long',
                      day: 'numeric',
                      year: 'numeric',
                      timeZone: 'Asia/Kolkata',
                    })}
                  </span>
                </div>
              </div>

              {/* Social Share Buttons */}
              <div className="flex items-center gap-2">
                <button
                  onClick={shareOnWhatsApp}
                  className="px-3 py-1.5 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 border border-emerald-500/20 text-xs font-bold transition-all flex items-center gap-1.5"
                  title="Share on WhatsApp"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>WhatsApp</span>
                </button>
                <button
                  onClick={shareOnTelegram}
                  className="px-3 py-1.5 rounded-xl bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 border border-sky-500/20 text-xs font-bold transition-all"
                  title="Share on Telegram"
                >
                  Telegram
                </button>
                <button
                  onClick={shareOnTwitter}
                  className="px-3 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-bold transition-all"
                  title="Share on X"
                >
                  X
                </button>
                <button
                  onClick={handleCopyLink}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition-all"
                  title="Copy Link"
                >
                  {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Share2 className="w-3.5 h-3.5" />}
                </button>
              </div>
            </div>
          </header>

          {/* Featured Hero Banner */}
          {blog.coverImage && (
            <figure className="space-y-2">
              <div className="rounded-3xl overflow-hidden border border-slate-800 bg-slate-900 shadow-2xl">
                <img
                  src={blog.coverImage}
                  alt={blog.coverImageAlt || blog.title}
                  className="w-full max-h-[460px] object-cover"
                  onError={(e: any) => {
                    e.currentTarget.src = '/site/assets/img/blog/blog-1.jpg';
                  }}
                />
              </div>
              {blog.coverImageCaption && (
                <figcaption className="text-center text-xs text-slate-500 italic">
                  {blog.coverImageCaption}
                </figcaption>
              )}
            </figure>
          )}

          {/* Main Layout: Table of Contents + Article Body */}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-8">
            {/* Table of Contents Sticky Sidebar */}
            {tableOfContents.length > 0 && (
              <aside className="lg:col-span-1 hidden lg:block">
                <div className="sticky top-28 bg-slate-900 border border-slate-800 rounded-3xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-400">
                    <List className="w-4 h-4" />
                    <span>Table of Contents</span>
                  </div>
                  <nav className="space-y-1.5 text-xs">
                    {tableOfContents.map((item, idx) => (
                      <a
                        key={idx}
                        href={`#${item.id}`}
                        className={`block text-slate-400 hover:text-amber-400 transition-colors ${
                          item.level === 3 ? 'pl-3 text-[11px]' : 'font-medium'
                        }`}
                      >
                        {item.text}
                      </a>
                    ))}
                  </nav>
                </div>
              </aside>
            )}

            {/* Article Content Container */}
            <div className={tableOfContents.length > 0 ? 'lg:col-span-3' : 'lg:col-span-4'}>
              {article ? (
                <div
                  className={`max-w-none text-sm sm:text-base ${ARTICLE_HTML_CLASS}`}
                  dangerouslySetInnerHTML={{ __html: article.contentHtml }}
                />
              ) : (
              <div className="prose prose-invert max-w-none text-slate-200 text-sm sm:text-base leading-relaxed space-y-6">
                {/* Parse simple markdown sections */}
                {blog.content.split('\n\n').map((paragraph, index) => {
                  const trimmed = paragraph.trim();

                  // H2 Heading
                  if (trimmed.startsWith('## ')) {
                    const titleText = trimmed.replace('## ', '');
                    const anchorId = titleText.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    return (
                      <h2
                        key={index}
                        id={anchorId}
                        className="text-2xl sm:text-3xl font-black text-slate-100 pt-6 pb-2 border-b border-slate-800/80 scroll-mt-32"
                      >
                        {titleText}
                      </h2>
                    );
                  }

                  // H3 Heading
                  if (trimmed.startsWith('### ')) {
                    const titleText = trimmed.replace('### ', '');
                    const anchorId = titleText.toLowerCase().replace(/[^a-z0-9]+/g, '-');
                    return (
                      <h3
                        key={index}
                        id={anchorId}
                        className="text-xl sm:text-2xl font-bold text-amber-400 pt-4 pb-1 scroll-mt-32"
                      >
                        {titleText}
                      </h3>
                    );
                  }

                  // Blockquote
                  if (trimmed.startsWith('> ')) {
                    return (
                      <blockquote
                        key={index}
                        className="p-4 my-4 bg-slate-900 border-l-4 border-amber-400 rounded-r-2xl text-slate-300 italic"
                      >
                        {trimmed.replace(/^>\s*/, '')}
                      </blockquote>
                    );
                  }

                  // Unordered List
                  if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
                    const items = trimmed.split('\n').map((l) => l.replace(/^[-*]\s*/, ''));
                    return (
                      <ul key={index} className="space-y-2 my-4 pl-4 list-disc list-outside text-slate-300">
                        {items.map((it, i) => (
                          <li key={i}>{it}</li>
                        ))}
                      </ul>
                    );
                  }

                  // Table block
                  if (trimmed.includes('|') && trimmed.includes('\n|')) {
                    const rows = trimmed.split('\n').filter((r) => r.trim().startsWith('|'));
                    const headers = rows[0]?.split('|').map((c) => c.trim()).filter(Boolean);
                    const bodyRows = rows.slice(2);
                    return (
                      <div key={index} className="overflow-x-auto my-6">
                        <table className="w-full text-left border-collapse bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden text-xs">
                          <thead>
                            <tr className="bg-slate-950 border-b border-slate-800 text-amber-400 font-bold uppercase text-[10px]">
                              {headers.map((h, i) => (
                                <th key={i} className="p-3">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800">
                            {bodyRows.map((r, ri) => {
                              const cells = r.split('|').map((c) => c.trim()).filter(Boolean);
                              return (
                                <tr key={ri} className="hover:bg-slate-800/40">
                                  {cells.map((c, ci) => (
                                    <td key={ci} className="p-3 text-slate-300">
                                      {c}
                                    </td>
                                  ))}
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  }

                  // Default paragraph
                  return (
                    <p key={index} className="text-slate-300 leading-relaxed">
                      {trimmed}
                    </p>
                  );
                })}
              </div>
              )}

              {/* Tags Section */}
              {blog.tags && blog.tags.length > 0 && (
                <div className="pt-8 border-t border-slate-800/80 mt-8 space-y-3">
                  <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-amber-400" />
                    <span>Related Topics</span>
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {blog.tags.map((tag, idx) => (
                      <Link
                        key={idx}
                        href={`/blog?search=${encodeURIComponent(tag)}`}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-300 transition-colors"
                      >
                        #{tag}
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              {/* Author Bio Card */}
              <div className="mt-10 p-6 bg-slate-900 border border-slate-800 rounded-3xl flex flex-col sm:flex-row items-center sm:items-start gap-5 shadow-xl">
                <div className="w-16 h-16 rounded-2xl bg-amber-400/10 border border-amber-400/20 text-amber-400 flex items-center justify-center shrink-0">
                  <User className="w-8 h-8" />
                </div>
                <div className="space-y-1.5 text-center sm:text-left">
                  <div className="flex items-center justify-center sm:justify-start gap-2">
                    <h2 className="text-base font-black text-slate-100">{blog.author}</h2>
                    <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase tracking-wider bg-amber-400/10 border border-amber-400/20 text-amber-400">
                      Author
                    </span>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Author of this article on the 10Q Challenge blog.
                  </p>
                </div>
              </div>

              {/* High-Converting Course CTA */}
              <div className="mt-10 p-8 rounded-3xl bg-gradient-to-r from-amber-400 via-amber-500 to-amber-600 text-slate-950 shadow-2xl relative overflow-hidden space-y-4">
                <div className="space-y-2 relative z-10">
                  <span className="px-3 py-1 rounded-full text-[10px] font-black uppercase tracking-wider bg-slate-950 text-amber-400">
                    Practice
                  </span>
                  <h2 className="text-2xl sm:text-3xl font-black tracking-tight leading-tight">
                    Practise With 10Q Challenge Mock Tests
                  </h2>
                  <p className="text-xs sm:text-sm font-semibold text-slate-900 max-w-xl">
                    Take timed, computer-based mock tests in the exam format and review your scorecard after every attempt.
                  </p>
                </div>
                <div className="relative z-10 pt-2">
                  <Link
                    href="/courses"
                    className="inline-flex items-center gap-2 px-6 py-3 bg-slate-950 hover:bg-slate-900 text-amber-400 font-black text-xs rounded-xl shadow-xl transition-all"
                  >
                    <span>Explore Course Catalog</span>
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                </div>
              </div>
            </div>
          </div>

          {/* Related Articles Carousel / Grid */}
          {relatedBlogs.length > 0 && (
            <section className="pt-12 border-t border-slate-800 space-y-6">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-xl font-black text-slate-100">Related Articles{blog.category ? ` in ${blog.category}` : ''}</h2>
                  <p className="text-xs text-slate-500">Continue learning with these recommended guides</p>
                </div>
                <Link
                  href={article?.categorySlug ? `/blog/category/${article.categorySlug}` : '/blog'}
                  className="text-xs font-bold text-amber-400 hover:text-amber-300 flex items-center gap-1"
                >
                  <span>View All</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-6">
                {relatedBlogs.map((rel) => (
                  <Link
                    key={rel.id}
                    href={`/blog-detail/${rel.slug}`}
                    className="group bg-slate-900 border border-slate-800 hover:border-amber-400 rounded-3xl overflow-hidden shadow-lg transition-all flex flex-col justify-between"
                  >
                    <div>
                      <img
                        src={rel.coverImage || '/site/assets/img/blog/blog-1.jpg'}
                        alt={rel.coverImageAlt || rel.title}
                        className="w-full h-36 object-cover group-hover:scale-105 transition-transform duration-500"
                        onError={(e: any) => {
                          e.currentTarget.src = '/site/assets/img/blog/blog-1.jpg';
                        }}
                      />
                      <div className="p-5 space-y-2">
                        <span className="text-[10px] font-black uppercase text-amber-400 tracking-wider">
                          {rel.category}
                        </span>
                        <h3 className="text-sm font-bold text-slate-100 group-hover:text-amber-400 transition-colors line-clamp-2">
                          {rel.title}
                        </h3>
                        <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                          {rel.excerpt}
                        </p>
                      </div>
                    </div>
                    <div className="p-5 pt-0 flex items-center justify-between text-xs text-slate-500 font-semibold border-t border-slate-800/60 mt-3">
                      <span>{rel.readTime}</span>
                      <span className="text-amber-400 flex items-center gap-1 font-bold group-hover:translate-x-1 transition-transform">
                        <span>Read</span>
                        <ArrowRight className="w-3 h-3" />
                      </span>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          )}
        </div>
      </article>
    </>
  );
}
