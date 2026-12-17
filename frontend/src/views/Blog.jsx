'use client';
import React, { useState, useMemo } from 'react';
import { Link } from '@/src/compat/router';
import { Search, Calendar, ChevronRight, Home, ArrowRight, ChevronLeft } from 'lucide-react';
import { formatDate } from '@/lib/site/format';

const FALLBACK_IMAGE = '/site/assets/img/blog/blog-1.jpg';

/**
 * Original blog listing (dark breadcrumb header, search + filter bar, card grid, pagination).
 * Also used for category and author archives via `title`, `crumbs` and `intro`.
 */
/** @param {Record<string, any>} props */
export default function Blog({
  blogs = [],
  categories = [],
  authors = [],
  title = 'Blogs',
  crumbs = [{ label: 'Blogs' }],
  intro = null,
  showCategoryFilter = true,
  initialSearch = '',
  initialPage = 1,
  basePath = null,
}) {
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [searchQuery, setSearchQuery] = useState(initialSearch);
  const [currentPage, setCurrentPage] = useState(initialPage);
  const pageSize = 9;

  const filteredBlogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return blogs.filter((blog) => {
      const matchesCategory = selectedCategory === 'all' || blog.categorySlug === selectedCategory;
      const matchesSearch =
        !q ||
        blog.title.toLowerCase().includes(q) ||
        (blog.excerpt || '').toLowerCase().includes(q) ||
        (blog.tags || []).some((t) => t.toLowerCase().includes(q));
      return matchesCategory && matchesSearch;
    });
  }, [blogs, selectedCategory, searchQuery]);

  const totalBlogs = filteredBlogs.length;
  const totalPages = Math.ceil(totalBlogs / pageSize) || 1;
  const startIndex = (currentPage - 1) * pageSize;
  const currentBlogs = filteredBlogs.slice(startIndex, startIndex + pageSize);
  // Unfiltered listing pages are real URLs (?page=N) so every article is reachable by a crawlable link.
  const linkMode = Boolean(basePath) && selectedCategory === 'all' && !searchQuery.trim();
  const pageUrl = (n) => (n <= 1 ? basePath : `${basePath}?page=${n}`);

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pt-24 pb-16">

      {/* Breadcrumb Header */}
      <section className="py-12 bg-slate-900 text-white text-center border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <h1 className="text-3xl sm:text-4xl font-extrabold mb-3">{title}</h1>
          <nav aria-label="Breadcrumb" className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-slate-400">
            <Link to="/" className="hover:text-amber-400 flex items-center space-x-1">
              <Home className="w-3.5 h-3.5" />
              <span>Home</span>
            </Link>
            {crumbs.map((c, i) => (
              <React.Fragment key={i}>
                <ChevronRight className="w-3.5 h-3.5 text-slate-600" aria-hidden="true" />
                {c.href ? (
                  <Link to={c.href} className="hover:text-amber-400">{c.label}</Link>
                ) : (
                  <span className="text-amber-400 font-semibold" aria-current="page">{c.label}</span>
                )}
              </React.Fragment>
            ))}
          </nav>
          {intro && <p className="mt-4 max-w-2xl mx-auto text-sm text-slate-300 leading-relaxed">{intro}</p>}
        </div>
      </section>

      {/* Main Content Section */}
      <section className="py-12 bg-slate-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-8">

          {/* Search & Category Filter Control Bar */}
          <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-slate-600" aria-live="polite">
                Showing{' '}
                <span className="text-slate-900 font-bold">
                  {totalBlogs > 0 ? startIndex + 1 : 0} - {Math.min(startIndex + pageSize, totalBlogs)}
                </span>{' '}
                of <span className="text-amber-600 font-bold">{totalBlogs}</span> blogs
              </p>
            </div>

            <div className="flex flex-col sm:flex-row items-center gap-3 w-full md:w-auto">
              {showCategoryFilter && categories.length > 0 && (
                <>
                  <label htmlFor="blog-category" className="sr-only">Filter by category</label>
                  <select
                    id="blog-category"
                    value={selectedCategory}
                    onChange={(e) => { setSelectedCategory(e.target.value); setCurrentPage(1); }}
                    className="w-full sm:w-48 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-800 focus:outline-none focus:border-amber-400"
                  >
                    <option value="all">All Categories</option>
                    {categories.map((c) => (
                      <option key={c.slug} value={c.slug}>{c.name}</option>
                    ))}
                  </select>
                </>
              )}

              <div className="relative w-full sm:w-64">
                <label htmlFor="blog-search" className="sr-only">Search articles</label>
                <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                <input
                  id="blog-search"
                  type="search"
                  placeholder="Search articles..."
                  value={searchQuery}
                  onChange={(e) => { setSearchQuery(e.target.value); setCurrentPage(1); }}
                  className="w-full pl-10 pr-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm text-slate-800 focus:outline-none focus:border-amber-400 placeholder:text-slate-400"
                />
              </div>
            </div>
          </div>

          {/* Blog Cards Grid */}
          {currentBlogs.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
              {currentBlogs.map((blog) => (
                <div
                  key={blog.id}
                  className="bg-white rounded-3xl overflow-hidden border border-slate-200 hover:border-amber-400 shadow-md hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 flex flex-col justify-between group"
                >
                  <div>
                    <Link to={`/blog-detail/${blog.slug}`} className="block relative h-52 overflow-hidden bg-slate-100" tabIndex={-1} aria-hidden="true">
                      <img
                        src={blog.coverImage || FALLBACK_IMAGE}
                        alt=""
                        loading="lazy"
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                      />
                      {blog.category && (
                        <span className="absolute top-4 left-4 bg-emerald-500 text-white font-extrabold text-[11px] uppercase tracking-wider px-3 py-1 rounded-full shadow">
                          {blog.category}
                        </span>
                      )}
                    </Link>

                    <div className="p-6 space-y-3">
                      {blog.publishedAt && (
                        <div className="flex items-center space-x-2 text-xs text-slate-500 font-semibold">
                          <Calendar className="w-3.5 h-3.5 text-amber-600" />
                          <time dateTime={blog.publishedAt}>{formatDate(blog.publishedAt)}</time>
                          <span aria-hidden="true">•</span>
                          <span>{blog.readingMinutes} min read</span>
                        </div>
                      )}

                      <h2 className="text-lg font-extrabold text-slate-900 group-hover:text-amber-600 transition-colors line-clamp-2 leading-snug">
                        <Link to={`/blog-detail/${blog.slug}`}>{blog.title}</Link>
                      </h2>

                      {blog.excerpt && <p className="text-xs text-slate-600 line-clamp-3 leading-relaxed">{blog.excerpt}</p>}
                    </div>
                  </div>

                  <div className="p-6 pt-0 border-t border-slate-100 mt-4 flex items-center justify-between">
                    {blog.author ? (
                      blog.authorSlug ? (
                        <Link to={`/blog/author/${blog.authorSlug}`} className="text-xs font-semibold text-slate-500 hover:text-amber-600">By {blog.author}</Link>
                      ) : (
                        <span className="text-xs font-semibold text-slate-500">By {blog.author}</span>
                      )
                    ) : <span />}

                    <Link to={`/blog-detail/${blog.slug}`} className="inline-flex items-center space-x-1 text-xs font-bold text-amber-600 hover:text-amber-700 transition-colors">
                      <span>Read Article</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="bg-white p-12 rounded-3xl text-center border border-slate-200 space-y-4">
              <h2 className="text-xl font-bold text-slate-800">{blogs.length ? 'No blogs found' : 'No articles published yet'}</h2>
              <p className="text-slate-500 text-sm">
                {blogs.length ? 'Try adjusting your search query or category filter to find articles.' : 'New articles will appear here soon.'}
              </p>
              {blogs.length > 0 && (
                <button
                  type="button"
                  onClick={() => { setSelectedCategory('all'); setSearchQuery(''); setCurrentPage(1); }}
                  className="px-5 py-2.5 bg-amber-400 text-slate-950 font-bold text-xs rounded-xl shadow"
                >
                  Reset Filters
                </button>
              )}
            </div>
          )}

          {/* Pagination Controls */}
          {totalPages > 1 && (
            <nav aria-label="Blog pages" className="flex items-center justify-center space-x-2 pt-6">
              {linkMode && currentPage > 1 ? (
                <a href={pageUrl(currentPage - 1)} rel="prev" className="p-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 transition-all" aria-label="Previous Page">
                  <ChevronLeft className="w-5 h-5" />
                </a>
              ) : (
              <button
                type="button"
                disabled={currentPage === 1}
                onClick={() => setCurrentPage((prev) => Math.max(prev - 1, 1))}
                className="p-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                aria-label="Previous Page"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              )}
              {Array.from({ length: totalPages }, (_, i) => i + 1)
                .filter((p) => p === 1 || p === totalPages || Math.abs(p - currentPage) <= 2)
                .map((pageNum, idx, arr) => {
                  const prevPage = arr[idx - 1];
                  const showDots = prevPage && pageNum - prevPage > 1;
                  return (
                    <React.Fragment key={pageNum}>
                      {showDots && <span className="px-2 text-slate-400">...</span>}
                      {linkMode ? (
                        <a
                          href={pageUrl(pageNum)}
                          aria-current={currentPage === pageNum ? 'page' : undefined}
                          className={`inline-flex items-center justify-center w-10 h-10 rounded-xl font-bold text-sm transition-all ${
                            currentPage === pageNum
                              ? 'bg-amber-400 text-slate-950 shadow-md scale-105'
                              : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {pageNum}
                        </a>
                      ) : (
                      <button
                        type="button"
                        onClick={() => setCurrentPage(pageNum)}
                        aria-current={currentPage === pageNum ? 'page' : undefined}
                        className={`w-10 h-10 rounded-xl font-bold text-sm transition-all ${
                          currentPage === pageNum
                            ? 'bg-amber-400 text-slate-950 shadow-md scale-105'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {pageNum}
                      </button>
                      )}
                    </React.Fragment>
                  );
                })}
              {linkMode && currentPage < totalPages ? (
                <a href={pageUrl(currentPage + 1)} rel="next" className="p-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 transition-all" aria-label="Next Page">
                  <ChevronRight className="w-5 h-5" />
                </a>
              ) : (
              <button
                type="button"
                disabled={currentPage === totalPages}
                onClick={() => setCurrentPage((prev) => Math.min(prev + 1, totalPages))}
                className="p-2.5 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed transition-all"
                aria-label="Next Page"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
              )}
            </nav>
          )}

          {/* Browse by category / author */}
          {(categories.length > 0 || authors.length > 0) && (
            <div className="bg-white p-6 rounded-3xl border border-slate-200 shadow-sm grid gap-6 sm:grid-cols-2">
              {categories.length > 0 && (
                <nav aria-label="Blog categories" className="space-y-3">
                  <h2 className="font-black text-slate-900 text-sm uppercase tracking-wider">Explore by Category</h2>
                  <ul className="flex flex-wrap gap-2">
                    {categories.map((c) => (
                      <li key={c.slug}>
                        <Link to={`/blog/category/${c.slug}`} className="inline-block px-3 py-1.5 bg-slate-100 hover:bg-amber-400 hover:text-slate-950 text-slate-700 font-bold text-xs rounded-xl border border-slate-200 transition-all">
                          {c.name} ({c.count})
                        </Link>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
              {authors.length > 0 && (
                <nav aria-label="Blog authors" className="space-y-3">
                  <h2 className="font-black text-slate-900 text-sm uppercase tracking-wider">Authors</h2>
                  <ul className="flex flex-wrap gap-2">
                    {authors.map((a) => (
                      <li key={a.slug}>
                        <Link to={`/blog/author/${a.slug}`} className="inline-block px-3 py-1.5 bg-slate-100 hover:bg-amber-400 hover:text-slate-950 text-slate-700 font-bold text-xs rounded-xl border border-slate-200 transition-all">
                          {a.name} ({a.count})
                        </Link>
                      </li>
                    ))}
                  </ul>
                </nav>
              )}
            </div>
          )}

        </div>
      </section>

    </main>
  );
}
