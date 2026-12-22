import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));

const nextConfig: NextConfig = {
  distDir: process.env.NEXT_DIST_DIR || '.next',
  output: "standalone",
  outputFileTracingRoot: path.resolve(projectRoot),
  serverExternalPackages: ["node:sqlite", "@electric-sql/pglite", "pg"],
  // Phase 3.1C build hygiene: runtime databases are NEVER part of a build. Server code resolves
  // `<cwd or DATA_STORE_DIR>/database/...` at runtime, which output file tracing followed into
  // every server trace, so `next build` copied whatever sat in ./database (the quarantined login
  // DB and the older commerce PGlite directory) into .next/standalone. Excluded for every route
  // and for the shared next-server trace ('**' matches both). scripts/sync-build.js additionally
  // refuses / strips any database artefact from standalone output.
  outputFileTracingExcludes: {
    "**": [
      "database/**/*",
      "**/*.db",
      "**/*.db-wal",
      "**/*.db-shm",
      "**/*.db-journal",
      "**/*.sqlite",
      "**/*.sqlite3",
      "**/pg_commerce_*/**/*",
      "**/pg_content_*/**/*",
      // Phase 3.1D: student-generated runtime data (see lib/storage/runtime-store.ts).
      "data/test-attempts.json",
      "data/doubts.json",
      "**/data/test-attempts.json",
      "**/data/doubts.json",
      "storage/doubt_attachments/**/*",
      "**/doubt_attachments/**/*",
      // Phase 3.1E: ALL mutable content (courses, questions, test series, blogs, settings ...) and
      // uploaded files live in DATA_STORE_DIR. Production never reads the repository copies, so
      // they are not shipped in build output (initialise a store with scripts/init-content-store.js).
      // NOTE: Next matches these globs as SUBSTRINGS (picomatch `contains`), so a broad "data/**"
      // would also drop node_modules/next/dist/lib/metadata/** and break the server. The repository
      // data/ folder traced into standalone/ is therefore removed by sync-build.js (which also
      // fails the build if any remains); only the unambiguous private-upload folder is listed here.
      "storage/documents/**/*",
      // images.unoptimized is true, so the Next.js image optimizer (the only user of sharp) never runs and
      // the application itself does not import sharp: its native libvips binaries (~19 MB) are not shipped.
      "node_modules/sharp/**/*",
      "node_modules/@img/**/*",
    ],
  },
  webpack: (config) => {
    config.resolve = config.resolve || {};
    config.resolve.alias = {
      ...(config.resolve.alias || {}),
      '@': path.resolve(projectRoot),
      '@/src': path.resolve(projectRoot, 'src'),
      '@/components': path.resolve(projectRoot, 'components'),
      '@/lib': path.resolve(projectRoot, 'lib'),
    };
    return config;
  },
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "**",
      },
    ],
  },
  async redirects() {
    return [
      {
        source: "/sign-in",
        destination: "/login",
        permanent: true,
      },
      {
        source: "/login/sign-in",
        destination: "/login",
        permanent: true,
      },
      {
        source: "/sign-up",
        destination: "/register",
        permanent: true,
      },
      {
        source: "/course-list",
        destination: "/courses",
        permanent: true,
      },
      // Public-website route consolidation (obsolete duplicates → canonical URLs).
      { source: "/course-all", destination: "/courses", statusCode: 301 },
      { source: "/course/:slug", destination: "/courses/:slug", permanent: true },
      // Legacy website (10qchallenge.in) URLs are SERVED at their original paths:
      // /course-detail/<slug>, /blog-detail/<slug>, /exam|/testseries|/mentorship/<exam>.
      // Only addresses with no page of their own are permanently redirected (301) below.
      { source: "/testseries", destination: "/test-series", permanent: true },
      { source: "/mentorship-detail/:slug", destination: "/mentorship/:slug", permanent: true },
      // Old exam slug for Manipal (the new exam slug is manipal-met).
      { source: "/exam/MET", destination: "/exam/manipal-met", statusCode: 301 },
      { source: "/testseries/MET", destination: "/testseries/manipal-met", statusCode: 301 },
      { source: "/mentorship/MET", destination: "/mentorship/manipal-met", statusCode: 301 },
      // Old sitemap entries (generic pages on the old site).
      { source: "/exam/jee2026", destination: "/exam/jee", statusCode: 301 },
      { source: "/exam/viteee2026", destination: "/exam/viteee", statusCode: 301 },
      { source: "/exam/index.html", destination: "/exams", statusCode: 301 },
      // Pages of the earlier ASP.NET site still referenced externally (Wayback Machine, 2022-2025).
      { source: "/aboutUs.aspx", destination: "/about", statusCode: 301 },
      { source: "/contact.aspx", destination: "/contact", statusCode: 301 },
      { source: "/FAQs.aspx", destination: "/#faq", statusCode: 301 },
      { source: "/PrivacyPolicy.aspx", destination: "/privacy", statusCode: 301 },
      { source: "/Courses.aspx", destination: "/courses", statusCode: 301 },
      { source: "/courses.aspx", destination: "/courses", statusCode: 301 },
      { source: "/CourseDetails.aspx", destination: "/courses", statusCode: 301 },
      { source: "/Login.aspx", destination: "/login", statusCode: 301 },
      { source: "/Register.aspx", destination: "/register", statusCode: 301 },
      { source: "/student/courses.aspx", destination: "/student/courses", statusCode: 301 },
      {
        source: "/student-index",
        destination: "/student/dashboard",
        permanent: true,
      },
      {
        source: "/student-course-list",
        destination: "/student/courses",
        permanent: true,
      },
    ];
  },
};

export default nextConfig;
