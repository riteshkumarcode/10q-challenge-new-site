import type { BlogArticleView, BlogPersonView } from '@/lib/site/blog-view';
import BlogTocNav from './BlogTocNav';
import ReadingProgress from './ReadingProgress';
import CopyLinkButton from './CopyLinkButton';
import './blog-article.css';

// Article page markup shared by the public route, the token preview and the admin editor preview.
// Presentational only: everything comes from BlogArticleView (lib/site/blog-view.ts). Optional
// sections render only when they have content.

const DATE_FMT = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const fmt = (iso: string) => DATE_FMT.format(new Date(iso));

function Avatar({ person, size }: { person: BlogPersonView; size: number }) {
  if (!person.image) return null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={person.image} alt="" width={size} height={size} loading="lazy" decoding="async" />;
}

export default function BlogArticle({ view, preview = false }: { view: BlogArticleView; preview?: boolean }) {
  const { author, reviewer } = view;
  const hasToc = view.toc.length > 0;
  const showAuthorBox = !author.isDefault && !!author.bio;

  const share = (
    <div className="blog-share">
      <p className="blog-label">Share this article</p>
      <ul>
        {view.share.map((s) => (
          <li key={s.label}>
            <a href={s.href} target="_blank" rel="noopener noreferrer">{s.label}<span className="sr-only"> (opens in a new tab)</span></a>
          </li>
        ))}
        <li><CopyLinkButton url={view.url} /></li>
      </ul>
    </div>
  );

  return (
    <div className="blog-page">
      {preview && <div className="blog-preview-banner" role="status">Preview — this is how the article will look when published.</div>}
      <ReadingProgress targetId="blog-article-body" />
      <div className="blog-shell">
        <article className="blog-article" aria-labelledby="blog-title">
          <nav className="blog-breadcrumb" aria-label="Breadcrumb">
            <ol>
              {view.breadcrumbs.map((c, i) => (
                <li key={i}>
                  {c.href ? <a href={c.href}>{c.name}</a> : <span aria-current="page">{c.name}</span>}
                </li>
              ))}
            </ol>
          </nav>

          <header>
            <p className="blog-kicker">
              {view.category && (view.categoryHref ? <a href={view.categoryHref}>{view.category}</a> : <span>{view.category}</span>)}
              {view.category && <span aria-hidden="true">·</span>}
              <span>{view.readingMinutes} min read</span>
            </p>
            <h1 id="blog-title" className="blog-title">{view.title}</h1>
            {view.excerpt && <p className="blog-dek">{view.excerpt}</p>}

            <div className="blog-byline">
              <Avatar person={author} size={44} />
              <div>
                <p>
                  By <strong>{author.name}</strong>
                  {author.designation && <>, {author.designation}</>}
                  {reviewer && <><span className="blog-dot" aria-hidden="true">·</span>Reviewed by <strong>{reviewer.name}</strong></>}
                </p>
                {(view.publishedAt || view.contentUpdatedAt) && (
                  <p>
                    {view.publishedAt && <>Published <time dateTime={view.publishedAt}>{fmt(view.publishedAt)}</time></>}
                    {view.contentUpdatedAt && (
                      <>
                        {view.publishedAt && <span className="blog-dot" aria-hidden="true">·</span>}
                        Updated <time dateTime={view.contentUpdatedAt}>{fmt(view.contentUpdatedAt)}</time>
                      </>
                    )}
                  </p>
                )}
              </div>
            </div>
          </header>

          {view.coverImage && (
            <figure className="blog-cover">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={view.coverImage} alt={view.coverImageAlt} width={1200} height={630} fetchPriority="high" decoding="async" />
              {view.coverImageCaption && <figcaption>{view.coverImageCaption}</figcaption>}
            </figure>
          )}

          {view.keyTakeaways.length > 0 && (
            <section className="blog-takeaways" aria-labelledby="blog-takeaways-title">
              <h2 id="blog-takeaways-title">Key takeaways</h2>
              <ul>{view.keyTakeaways.map((t, i) => <li key={i}>{t}</li>)}</ul>
            </section>
          )}

          {hasToc && (
            <details className="blog-toc-mobile">
              <summary>In this article</summary>
              <BlogTocNav toc={view.toc} label="Table of contents" />
            </details>
          )}

          <div id="blog-article-body" className="blog-prose" dangerouslySetInnerHTML={{ __html: view.contentHtml }} />

          <footer className="blog-endmatter">
            {view.tags.length > 0 && (
              <div>
                <p className="blog-label">Topics</p>
                <ul className="blog-tags">{view.tags.map((t) => <li key={t}>{t}</li>)}</ul>
              </div>
            )}

            {share}

            {showAuthorBox && (
              <section className="blog-authorbox" aria-labelledby="blog-author-title">
                <Avatar person={author} size={64} />
                <div>
                  <h2 id="blog-author-title">About {author.name}</h2>
                  {author.designation && <p className="blog-authorbox__role">{author.designation}</p>}
                  <p>{author.bio}</p>
                </div>
              </section>
            )}

            {(view.previous || view.next) && (
              <nav className="blog-pager" aria-label="More articles">
                {view.previous && (
                  <a href={view.previous.href} rel="prev"><span>Previous article</span><strong>{view.previous.title}</strong></a>
                )}
                {view.next && (
                  <a href={view.next.href} rel="next" className="blog-pager__next"><span>Next article</span><strong>{view.next.title}</strong></a>
                )}
              </nav>
            )}
          </footer>
        </article>

        <aside className="blog-aside" aria-label="Article navigation">
          <div className="blog-aside__inner">
            {hasToc && (
              <>
                <p className="blog-toc__title">In this article</p>
                <BlogTocNav toc={view.toc} label="Table of contents (sidebar)" />
              </>
            )}
            <div className={hasToc ? 'blog-aside__share' : undefined}>{share}</div>
          </div>
        </aside>
      </div>

      {view.related.length > 0 && (
        <section className="blog-related" aria-labelledby="blog-related-title">
          <h2 id="blog-related-title">Related articles</h2>
          <ul>
            {view.related.map((r) => (
              <li key={r.slug}>
                <article>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {r.coverImage && <img src={r.coverImage} alt="" width={400} height={225} loading="lazy" decoding="async" />}
                  <div className="blog-related__body">
                    <p className="blog-related__meta">{r.category ? `${r.category} · ` : ''}{r.readingMinutes} min read</p>
                    <h3><a href={r.href}>{r.title}</a></h3>
                  </div>
                </article>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
