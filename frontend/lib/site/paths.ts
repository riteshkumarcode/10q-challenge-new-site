// Public URL paths that must match the legacy website's structure (safe for client and server code).

/** Canonical public path of a blog article: /blog-detail/<slug> (legacy website URL, kept). */
export function publicBlogPath(slug: string): string {
  return `/blog-detail/${slug}`;
}
