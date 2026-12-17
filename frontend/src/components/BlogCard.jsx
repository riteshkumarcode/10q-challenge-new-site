import React from 'react';
import { Link } from '@/src/compat/router';
import { Calendar, Clock, ArrowRight } from 'lucide-react';
import { formatDate } from '@/lib/site/format';

const FALLBACK_IMAGE = '/site/assets/img/blog/blog-1.jpg';

/** Original blog card (homepage "Latest Blogs" styling), bound to a published article. */
/** @param {Record<string, any>} props */
export function LegacyBlogCard({ blog, headingLevel = 'h3' }) {
  const Heading = headingLevel;
  return (
    <div className="bg-white rounded-2xl overflow-hidden border border-slate-200/90 hover:border-amber-400 shadow-md hover:shadow-xl transition-all duration-300 transform hover:-translate-y-1 flex flex-col justify-between group h-full">
      <div>
        <Link to={`/blog-detail/${blog.slug}`} className="block relative h-48 overflow-hidden bg-slate-100" aria-label={blog.title} tabIndex={-1}>
          <img
            src={blog.coverImage || FALLBACK_IMAGE}
            alt=""
            loading="lazy"
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
          />
          {blog.category && (
            <span className="absolute top-4 left-4 bg-amber-400 text-slate-950 font-black text-[11px] uppercase tracking-wider px-3 py-1 rounded-full shadow">
              {blog.category}
            </span>
          )}
        </Link>

        <div className="p-6 space-y-3">
          <div className="flex items-center space-x-4 text-xs text-slate-500">
            {blog.publishedAt && (
              <div className="flex items-center space-x-1">
                <Calendar className="w-3.5 h-3.5 text-amber-600" />
                <time dateTime={blog.publishedAt}>{formatDate(blog.publishedAt)}</time>
              </div>
            )}
            <div className="flex items-center space-x-1">
              <Clock className="w-3.5 h-3.5 text-amber-600" />
              <span>{blog.readingMinutes} min read</span>
            </div>
          </div>

          <Heading className="text-lg font-bold text-slate-900 group-hover:text-amber-600 transition-colors line-clamp-2 leading-snug">
            <Link to={`/blog-detail/${blog.slug}`}>{blog.title}</Link>
          </Heading>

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
          <span>Read More</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  );
}

/** Original "Latest Blogs" homepage section, rendered from published articles. */
/** @param {Record<string, any>} props */
export default function BlogSection({ blogs = [], limit = 3, showHeader = true }) {
  const displayedBlogs = blogs.slice(0, limit);

  return (
    <section className="py-20 bg-slate-50 text-slate-900 relative border-b border-slate-200">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">

        {/* Header */}
        {showHeader && (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between mb-12 border-b border-slate-200 pb-6">
            <div>
              <span className="text-amber-600 font-extrabold text-xs uppercase tracking-widest px-3.5 py-1 bg-amber-100 rounded-full inline-block mb-2 border border-amber-200">
                Insights &amp; Updates
              </span>
              <h2 className="text-3xl sm:text-4xl font-black text-slate-900">
                Latest Blogs
              </h2>
              <p className="text-slate-600 text-sm mt-1">
                Don&apos;t miss out — stay updated with the latest articles and insights
              </p>
            </div>
            <Link
              to="/blog"
              className="mt-4 sm:mt-0 inline-flex items-center space-x-2 text-amber-600 hover:text-amber-700 font-bold text-sm bg-white hover:bg-slate-100 px-5 py-2.5 rounded-xl border border-slate-200 shadow-sm transition-all group"
            >
              <span>View all Blogs</span>
              <ArrowRight className="w-4 h-4 group-hover:translate-x-1 transition-transform" />
            </Link>
          </div>
        )}

        {/* Blog Cards Grid */}
        {displayedBlogs.length === 0 ? (
          <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center max-w-lg mx-auto shadow-xs space-y-2">
            <h3 className="text-lg font-extrabold text-slate-900">No Blog Posts Yet</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Articles, preparation strategies, and exam updates will appear here once published.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-8">
            {displayedBlogs.map((blog) => (
              <LegacyBlogCard key={blog.id} blog={blog} />
            ))}
          </div>
        )}

      </div>
    </section>
  );
}
