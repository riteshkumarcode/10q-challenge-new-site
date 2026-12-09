# 10Q Challenge — Release Manifest (Phase 4.6)

**Branch:** `release/hostinger-production` · **Base commit:** `efa00f7` · **Snapshot:** 2026-12-09
**Source:** `git status --porcelain=v1 -uall`. Nothing has been staged, committed, deleted or cleaned. Staged entries at snapshot time: **0**.

This manifest is the owner's checklist for the release commit. Commit by **explicit path** only. Never use `git add .` or `git add -A`.

## 1. Totals

| Status | Entries |
|---|---|
| Modified (tracked) | 246 |
| Deleted (tracked) | 3 |
| Untracked files | 302 |
| **Total** | **551** |

The Phase 4.6 mandate counted 245 modified and 207 untracked *entries* (untracked directories collapsed). Phase 4.6 changed one more tracked file (`HOSTINGER_DEPLOYMENT_GUIDE.md`, supersession note) and added the new documentation, tests and configuration listed below.

## 2. Classification

| Class | Meaning | Entries | Release action |
|---|---|---|---|
| `P-RUNTIME` | Production-required | 305 | Commit with the release |
| `P-DEPLOY` | Production-required | 27 | Commit with the release |
| `P-OPS` | Production-required | 40 | Commit with the release |
| `DOC` | Release documentation | 18 | Commit with the release |
| `CI` | Release configuration | 1 | Commit with the release |
| `DEV` | Development only | 2 | Commit with the release (tracked; not deployed) |
| `TEST` | Verification evidence / tests | 144 | Commit with the release (recommended; not deployed) |
| `HOLD-D10` | Owner hold | 4 | Separate commit after D-10 decision |
| `DRAFT` | Draft | 3 | Do not commit with the release |
| `LEGACY` | Archive | 3 | Commit (redacted archive) or leave out — owner choice |
| `GENERATED` | Generated / temporary | 1 | Do not commit |
| `DELETED` | Deletion | 3 | Commit the deletion with the release |

## 3. Release gates for this manifest

| Check | Result |
|---|---|
| Secret scan of every modified and untracked text file | No live credential found. Matches are synthetic test fixtures, PayU's publicly documented sandbox key/salt (used only to *refuse* sandbox values in production), and the published development JWT fallback (refused in production by `frontend/lib/config/production-env.ts`). See the Phase 4.6 report §6. |
| 4 December catalogue edits | The four `HOLD-D10` diffs are byte-identical to the Phase 4.3 baseline (`baseline-worktree.diff` in the evidence set). |
| Real `deploy/env/*.env`, `deploy/tls/*` | Git-ignored; none present in the working tree. |
| `.gitignore` rule `10Q_*.md` | Every phase report named `10Q_*.md` is ignored. Tracked operational documents therefore live in `deploy/docs/`. |

## 4. File inventory


### P-RUNTIME — Production-required (305)

| St | Path |
|---|---|
| `??` | `.dockerignore` |
| `·M` | `.env.production.example` |
| `??` | `.nvmrc` |
| `??` | `Dockerfile` |
| `·M` | `frontend/.gitignore` |
| `·M` | `frontend/app/(auth)/forget-password/page.tsx` |
| `??` | `frontend/app/(auth)/reset-password/page.tsx` |
| `??` | `frontend/app/(auth)/setup-password/page.tsx` |
| `·M` | `frontend/app/(auth)/verifymail/[code]/page.tsx` |
| `·M` | `frontend/app/(public)/about/page.tsx` |
| `·M` | `frontend/app/(public)/blog-detail/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/blog/[slug]/page.tsx` |
| `??` | `frontend/app/(public)/blog/author/[slug]/page.tsx` |
| `??` | `frontend/app/(public)/blog/category/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/blog/page.tsx` |
| `·M` | `frontend/app/(public)/checkout/page.tsx` |
| `·M` | `frontend/app/(public)/contact/page.tsx` |
| `·M` | `frontend/app/(public)/course-all/page.tsx` |
| `·M` | `frontend/app/(public)/course-detail/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/course/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/courses/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/courses/page.tsx` |
| `·M` | `frontend/app/(public)/disclaimer/page.tsx` |
| `??` | `frontend/app/(public)/error.tsx` |
| `·M` | `frontend/app/(public)/exam/[slug]/page.tsx` |
| `??` | `frontend/app/(public)/exams/page.tsx` |
| `·M` | `frontend/app/(public)/layout.tsx` |
| `·M` | `frontend/app/(public)/mentorship-detail/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/mentorship/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/mentorship/page.tsx` |
| `??` | `frontend/app/(public)/not-found.tsx` |
| `·M` | `frontend/app/(public)/page.tsx` |
| `·M` | `frontend/app/(public)/payment-failure/page.tsx` |
| `??` | `frontend/app/(public)/pricing/page.tsx` |
| `·M` | `frontend/app/(public)/privacy/page.tsx` |
| `·M` | `frontend/app/(public)/refund-policy/page.tsx` |
| `·M` | `frontend/app/(public)/terms/page.tsx` |
| `??` | `frontend/app/(public)/test-series/[slug]/page.tsx` |
| `??` | `frontend/app/(public)/test-series/page.tsx` |
| `·M` | `frontend/app/(public)/testseries/[slug]/page.tsx` |
| `·M` | `frontend/app/(public)/testseries/page.tsx` |
| `·M` | `frontend/app/(student)/student/courses/[id]/page.tsx` |
| `·M` | `frontend/app/(student)/student/courses/page.tsx` |
| `·M` | `frontend/app/(student)/student/dashboard/page.tsx` |
| `·M` | `frontend/app/(student)/student/orders/page.tsx` |
| `·M` | `frontend/app/(student)/student/profile/page.tsx` |
| `·M` | `frontend/app/(student)/student/tests/[paperId]/page.tsx` |
| `·M` | `frontend/app/(student)/student/tests/page.tsx` |
| `·M` | `frontend/app/(student)/student/tests/session/[attemptId]/page.tsx` |
| `??` | `frontend/app/admin/analytics/page.tsx` |
| `·M` | `frontend/app/admin/attempted-tests/page.tsx` |
| `·M` | `frontend/app/admin/audit-logs/page.tsx` |
| `·M` | `frontend/app/admin/coupons/page.tsx` |
| `??` | `frontend/app/admin/data-transfer/page.tsx` |
| `??` | `frontend/app/admin/enquiries/page.tsx` |
| `??` | `frontend/app/admin/enrollments/page.tsx` |
| `·M` | `frontend/app/admin/orders/page.tsx` |
| `·M` | `frontend/app/admin/payments/page.tsx` |
| `·M` | `frontend/app/admin/questions/page.tsx` |
| `??` | `frontend/app/admin/reconciliation/page.tsx` |
| `??` | `frontend/app/admin/recycle-bin/page.tsx` |
| `??` | `frontend/app/admin/reports/page.tsx` |
| `·M` | `frontend/app/admin/roles/page.tsx` |
| `·M` | `frontend/app/admin/settlements/page.tsx` |
| `·M` | `frontend/app/admin/students/page.tsx` |
| `??` | `frontend/app/api/admin/analytics/faculty-scope/route.ts` |
| `??` | `frontend/app/api/admin/analytics/learning/route.ts` |
| `·M` | `frontend/app/api/admin/attempted-tests/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/attempted-tests/route.ts` |
| `·M` | `frontend/app/api/admin/audit-logs/route.ts` |
| `·M` | `frontend/app/api/admin/blogs/[id]/revisions/route.ts` |
| `·M` | `frontend/app/api/admin/blogs/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/blogs/route.ts` |
| `·M` | `frontend/app/api/admin/chapters/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/chapters/route.ts` |
| `·M` | `frontend/app/api/admin/coupons/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/coupons/route.ts` |
| `·M` | `frontend/app/api/admin/courses/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/courses/[id]/subjects/route.ts` |
| `·M` | `frontend/app/api/admin/courses/route.ts` |
| `??` | `frontend/app/api/admin/data-transfer/export/route.ts` |
| `·M` | `frontend/app/api/admin/documents/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/documents/route.ts` |
| `??` | `frontend/app/api/admin/enquiries/[id]/route.ts` |
| `??` | `frontend/app/api/admin/enquiries/route.ts` |
| `??` | `frontend/app/api/admin/enrollments/corrections/route.ts` |
| `??` | `frontend/app/api/admin/enrollments/review/route.ts` |
| `??` | `frontend/app/api/admin/enrollments/route.ts` |
| `·M` | `frontend/app/api/admin/exams/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/exams/route.ts` |
| `·M` | `frontend/app/api/admin/invoices/[id]/pdf/route.ts` |
| `·M` | `frontend/app/api/admin/invoices/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/invoices/backfill/route.ts` |
| `·M` | `frontend/app/api/admin/invoices/route.ts` |
| `·M` | `frontend/app/api/admin/orders/route.ts` |
| `·M` | `frontend/app/api/admin/overview/route.ts` |
| `??` | `frontend/app/api/admin/payments/reconciliation/route.ts` |
| `·M` | `frontend/app/api/admin/questions/[id]/route.ts` |
| `??` | `frontend/app/api/admin/questions/import/route.ts` |
| `·M` | `frontend/app/api/admin/questions/route.ts` |
| `??` | `frontend/app/api/admin/recycle-bin/[id]/restore/route.ts` |
| `??` | `frontend/app/api/admin/recycle-bin/route.ts` |
| `·M` | `frontend/app/api/admin/refunds/route.ts` |
| `??` | `frontend/app/api/admin/reports/route.ts` |
| `·M` | `frontend/app/api/admin/roles/route.ts` |
| `??` | `frontend/app/api/admin/settings/email-test/route.ts` |
| `·M` | `frontend/app/api/admin/settings/route.ts` |
| `??` | `frontend/app/api/admin/students/[id]/invitation/route.ts` |
| `·M` | `frontend/app/api/admin/students/[id]/route.ts` |
| `??` | `frontend/app/api/admin/students/import/route.ts` |
| `??` | `frontend/app/api/admin/students/invitations/route.ts` |
| `·M` | `frontend/app/api/admin/students/route.ts` |
| `·M` | `frontend/app/api/admin/subjects/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/subjects/route.ts` |
| `·M` | `frontend/app/api/admin/test-series/[id]/questions/route.ts` |
| `·M` | `frontend/app/api/admin/test-series/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/test-series/route.ts` |
| `·M` | `frontend/app/api/admin/topics/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/topics/route.ts` |
| `·M` | `frontend/app/api/admin/videos/[id]/route.ts` |
| `·M` | `frontend/app/api/admin/videos/route.ts` |
| `·M` | `frontend/app/api/auth/bootstrap-admin/route.ts` |
| `??` | `frontend/app/api/auth/change-password/route.ts` |
| `??` | `frontend/app/api/auth/invitations/accept/route.ts` |
| `·M` | `frontend/app/api/auth/login/route.ts` |
| `·M` | `frontend/app/api/auth/me/route.ts` |
| `??` | `frontend/app/api/auth/password-reset/confirm/route.ts` |
| `??` | `frontend/app/api/auth/password-reset/request/route.ts` |
| `·M` | `frontend/app/api/auth/register/route.ts` |
| `??` | `frontend/app/api/auth/sessions/route.ts` |
| `??` | `frontend/app/api/auth/verify-email/confirm/route.ts` |
| `??` | `frontend/app/api/auth/verify-email/request/route.ts` |
| `·M` | `frontend/app/api/checkout/create-order/route.ts` |
| `??` | `frontend/app/api/contact/route.ts` |
| `??` | `frontend/app/api/health/live/route.ts` |
| `??` | `frontend/app/api/health/ready/route.ts` |
| `??` | `frontend/app/api/internal/cron/dispatch-notifications/route.ts` |
| `??` | `frontend/app/api/internal/cron/expire-orders/route.ts` |
| `·M` | `frontend/app/api/payment/payu-callback/route.ts` |
| `??` | `frontend/app/api/student/access-notices/route.ts` |
| `·M` | `frontend/app/api/student/classroom/[courseId]/document/[docId]/route.ts` |
| `·M` | `frontend/app/api/student/classroom/[courseId]/route.ts` |
| `·M` | `frontend/app/api/student/classroom/[courseId]/video/[videoId]/route.ts` |
| `·M` | `frontend/app/api/student/doubts/[id]/replies/route.ts` |
| `·M` | `frontend/app/api/student/doubts/route.ts` |
| `·M` | `frontend/app/api/student/doubts/upload/route.ts` |
| `·M` | `frontend/app/api/student/invoices/[id]/pdf/route.ts` |
| `·M` | `frontend/app/api/student/invoices/[id]/route.ts` |
| `·M` | `frontend/app/api/student/notes/[id]/route.ts` |
| `·M` | `frontend/app/api/student/notes/route.ts` |
| `·M` | `frontend/app/api/student/orders/[id]/route.ts` |
| `·M` | `frontend/app/api/student/progress/activity/route.ts` |
| `·M` | `frontend/app/api/student/progress/content/route.ts` |
| `·M` | `frontend/app/api/student/progress/courses/[courseId]/route.ts` |
| `·M` | `frontend/app/api/student/progress/summary/route.ts` |
| `·M` | `frontend/app/api/student/progress/topics/route.ts` |
| `??` | `frontend/app/api/student/progress/video-watch/route.ts` |
| `·M` | `frontend/app/api/student/tests/[paperId]/route.ts` |
| `·M` | `frontend/app/api/student/tests/[paperId]/start/route.ts` |
| `·M` | `frontend/app/api/student/tests/attempts/[attemptId]/answers/route.ts` |
| `??` | `frontend/app/api/student/tests/attempts/[attemptId]/heartbeat/route.ts` |
| `·M` | `frontend/app/api/student/tests/attempts/[attemptId]/questions/route.ts` |
| `·M` | `frontend/app/api/student/tests/attempts/[attemptId]/result/route.ts` |
| `??` | `frontend/app/api/student/tests/attempts/[attemptId]/resume/route.ts` |
| `·M` | `frontend/app/api/student/tests/attempts/[attemptId]/route.ts` |
| `·M` | `frontend/app/api/student/tests/attempts/[attemptId]/submit/route.ts` |
| `·M` | `frontend/app/api/student/tests/route.ts` |
| `??` | `frontend/app/api/test-series/route.ts` |
| `·M` | `frontend/app/api/upload/route.ts` |
| `·M` | `frontend/app/layout.tsx` |
| `??` | `frontend/app/not-found.tsx` |
| `·M` | `frontend/app/robots.ts` |
| `·M` | `frontend/app/sitemap.ts` |
| `??` | `frontend/app/uploads/courses/[filename]/route.ts` |
| `·M` | `frontend/components/admin/AdminShell.tsx` |
| `·M` | `frontend/components/admin/AdminSidebar.tsx` |
| `·M` | `frontend/components/admin/CourseFormPanel.tsx` |
| `·M` | `frontend/components/admin/DashboardOverview.tsx` |
| `??` | `frontend/components/admin/StudentImportPanel.tsx` |
| `·M` | `frontend/components/blog/PublicBlogDetail.tsx` |
| `??` | `frontend/components/site/JsonLd.tsx` |
| `??` | `frontend/components/student/AccessNotices.tsx` |
| `??` | `frontend/components/student/AccountSecurityPanel.tsx` |
| `??` | `frontend/components/test-series/BuyTestSeriesButton.tsx` |
| `·M` | `frontend/contexts/CartContext.tsx` |
| `??` | `frontend/contexts/cartOperations.ts` |
| `·M` | `frontend/ecosystem.config.js` |
| `??` | `frontend/instrumentation-node.ts` |
| `??` | `frontend/instrumentation.ts` |
| `??` | `frontend/lib/admin/audit-loaders.ts` |
| `??` | `frontend/lib/admin/audit.ts` |
| `??` | `frontend/lib/admin/csv.ts` |
| `??` | `frontend/lib/admin/enrolment-corrections.ts` |
| `??` | `frontend/lib/admin/financial-classification.ts` |
| `??` | `frontend/lib/admin/learning-analytics.ts` |
| `??` | `frontend/lib/admin/learning-insights.ts` |
| `??` | `frontend/lib/admin/operations-summary.ts` |
| `??` | `frontend/lib/admin/payment-reconciliation.ts` |
| `??` | `frontend/lib/admin/recycle-bin.ts` |
| `??` | `frontend/lib/admin/reports.ts` |
| `??` | `frontend/lib/admin/staff-attempts.ts` |
| `??` | `frontend/lib/admin/with-audit.ts` |
| `??` | `frontend/lib/auth/account.ts` |
| `??` | `frontend/lib/auth/adminAccess.ts` |
| `??` | `frontend/lib/auth/bootstrap-state.ts` |
| `??` | `frontend/lib/auth/client-ip.ts` |
| `??` | `frontend/lib/auth/credential-status.ts` |
| `·M` | `frontend/lib/auth/database.ts` |
| `??` | `frontend/lib/auth/invitations.ts` |
| `·M` | `frontend/lib/auth/jwt.ts` |
| `??` | `frontend/lib/auth/password-policy.ts` |
| `??` | `frontend/lib/auth/password-reset.ts` |
| `??` | `frontend/lib/auth/permissions.ts` |
| `·M` | `frontend/lib/auth/rateLimiter.ts` |
| `·M` | `frontend/lib/auth/serverAuth.ts` |
| `·M` | `frontend/lib/auth/session.ts` |
| `·M` | `frontend/lib/commerce/coupon-service.ts` |
| `·M` | `frontend/lib/commerce/db.ts` |
| `??` | `frontend/lib/commerce/entitlement-policy.ts` |
| `·M` | `frontend/lib/commerce/order-service.ts` |
| `·M` | `frontend/lib/commerce/payu.ts` |
| `·M` | `frontend/lib/commerce/pricing.ts` |
| `??` | `frontend/lib/commerce/products.ts` |
| `·M` | `frontend/lib/commerce/refund-service.ts` |
| `·M` | `frontend/lib/commerce/types.ts` |
| `??` | `frontend/lib/config/production-env.ts` |
| `·M` | `frontend/lib/content/db.ts` |
| `??` | `frontend/lib/db-quarantine.ts` |
| `??` | `frontend/lib/db-tls.ts` |
| `·M` | `frontend/lib/db/blogs.ts` |
| `·M` | `frontend/lib/db/chapters.ts` |
| `·M` | `frontend/lib/db/coupons.ts` |
| `·M` | `frontend/lib/db/courses.ts` |
| `??` | `frontend/lib/db/dependency-scan.ts` |
| `·M` | `frontend/lib/db/documents.ts` |
| `·M` | `frontend/lib/db/doubts.ts` |
| `·M` | `frontend/lib/db/exams.ts` |
| `·M` | `frontend/lib/db/notifications.ts` |
| `·M` | `frontend/lib/db/questions.ts` |
| `·M` | `frontend/lib/db/seo.ts` |
| `·M` | `frontend/lib/db/settings.ts` |
| `·M` | `frontend/lib/db/student-courses.ts` |
| `·M` | `frontend/lib/db/student-dashboard.ts` |
| `·M` | `frontend/lib/db/subjects.ts` |
| `·M` | `frontend/lib/db/test-attempts.ts` |
| `·M` | `frontend/lib/db/test-series.ts` |
| `·M` | `frontend/lib/db/topics.ts` |
| `·M` | `frontend/lib/db/videos.ts` |
| `·M` | `frontend/lib/documents/storage.ts` |
| `·M` | `frontend/lib/doubts/attachments.ts` |
| `·M` | `frontend/lib/doubts/service.ts` |
| `??` | `frontend/lib/email/journeys.ts` |
| `??` | `frontend/lib/email/mailer.ts` |
| `??` | `frontend/lib/email/notifications.ts` |
| `??` | `frontend/lib/exam/session.ts` |
| `??` | `frontend/lib/identity/identity-policy.json` |
| `??` | `frontend/lib/identity/student-uuid.ts` |
| `??` | `frontend/lib/identity/test-data.ts` |
| `??` | `frontend/lib/identity/uuidv7.ts` |
| `??` | `frontend/lib/learning/content-binding.ts` |
| `·M` | `frontend/lib/learning/progress-service.ts` |
| `·M` | `frontend/lib/learning/validation.ts` |
| `??` | `frontend/lib/learning/video-policy.ts` |
| `??` | `frontend/lib/learning/video-watch.ts` |
| `·M` | `frontend/lib/notes/service.ts` |
| `??` | `frontend/lib/site/contact-validation.ts` |
| `??` | `frontend/lib/site/enquiries.ts` |
| `??` | `frontend/lib/site/format.ts` |
| `??` | `frontend/lib/site/public-data.ts` |
| `??` | `frontend/lib/storage/runtime-store.ts` |
| `·M` | `frontend/next.config.ts` |
| `·M` | `frontend/package-lock.json` |
| `·M` | `frontend/package.json` |
| `·M` | `frontend/postcss.config.mjs` |
| `·M` | `frontend/src/components/BlogCard.jsx` |
| `·M` | `frontend/src/components/CategoryCard.jsx` |
| `·M` | `frontend/src/components/CounterStats.jsx` |
| `·M` | `frontend/src/components/CourseCard.jsx` |
| `·M` | `frontend/src/components/FeatureCard.jsx` |
| `·M` | `frontend/src/components/Footer.jsx` |
| `·M` | `frontend/src/components/HeroSlider.jsx` |
| `??` | `frontend/src/components/LegacyCourseCard.jsx` |
| `??` | `frontend/src/components/LegacyTestSeriesCard.jsx` |
| `·M` | `frontend/src/components/Navbar.jsx` |
| `·M` | `frontend/src/components/VideoShowcase.jsx` |
| `·M` | `frontend/src/components/WhatsAppButton.jsx` |
| `·M` | `frontend/src/data/exams.js` |
| `·M` | `frontend/src/data/faqs.js` |
| `·M` | `frontend/src/data/features.js` |
| `·M` | `frontend/src/views/About.jsx` |
| `·M` | `frontend/src/views/Blog.jsx` |
| `·M` | `frontend/src/views/Contact.jsx` |
| `·M` | `frontend/src/views/CourseAll.jsx` |
| `·M` | `frontend/src/views/CourseDetail.jsx` |
| `·M` | `frontend/src/views/Exam.jsx` |
| `·M` | `frontend/src/views/Home.jsx` |
| `·M` | `frontend/src/views/Login.jsx` |
| `·M` | `frontend/src/views/Mentorship.jsx` |
| `·M` | `frontend/src/views/MentorshipDetail.jsx` |
| `·M` | `frontend/src/views/Register.jsx` |
| `·M` | `frontend/src/views/TestSeries.jsx` |
| `·M` | `frontend/sync-build.js` |
| `·M` | `frontend/tsconfig.json` |
| `·M` | `frontend/types/index.ts` |
| `·M` | `package.json` |

### P-DEPLOY — Production-required (27)

| St | Path |
|---|---|
| `??` | `deploy/.gitattributes` |
| `??` | `deploy/.gitignore` |
| `??` | `deploy/backup/cron.example` |
| `??` | `deploy/backup/Dockerfile` |
| `??` | `deploy/backup/Dockerfile.dockerignore` |
| `??` | `deploy/backup/tenq-backup-host.sh` |
| `??` | `deploy/caddy/gate-prelaunch.caddy` |
| `??` | `deploy/caddy/gate-public.caddy` |
| `??` | `deploy/Caddyfile` |
| `??` | `deploy/docker-compose.production.yml` |
| `??` | `deploy/env/app.env.example` |
| `??` | `deploy/env/backup.env.example` |
| `??` | `deploy/env/caddy.env.example` |
| `??` | `deploy/env/postgres.env.example` |
| `??` | `deploy/operator/Dockerfile` |
| `??` | `deploy/operator/Dockerfile.dockerignore` |
| `??` | `deploy/operator/tenq-operator-host.sh` |
| `??` | `deploy/operator/tenq-operator.js` |
| `??` | `deploy/postgres/initdb/10-tenq-app-role.sh` |
| `??` | `deploy/postgres/pg_hba.conf` |
| `??` | `deploy/scheduler/tenq-jobs.cron` |
| `??` | `deploy/scheduler/tenq-jobs.sh` |
| `??` | `deploy/scripts/generate-pg-tls.sh` |
| `??` | `migrations/commerce/05_enrolment_corrections.sql` |
| `??` | `migrations/commerce/06_entitlement_lifecycle.sql` |
| `??` | `migrations/commerce/07_order_lifecycle.sql` |
| `??` | `migrations/commerce/08_student_uuid.sql` |

### P-OPS — Production-required (40)

| St | Path |
|---|---|
| `??` | `scripts/apply-commerce-migration.js` |
| `??` | `scripts/archive-test-course.js` |
| `??` | `scripts/assign-admin-role.js` |
| `??` | `scripts/audit-commerce-state.js` |
| `??` | `scripts/backup/tenq-backup.js` |
| `·M` | `scripts/bootstrap-admin.js` |
| `??` | `scripts/check-data-consistency.js` |
| `??` | `scripts/check-payu-readiness.js` |
| `??` | `scripts/create-owner-admin.js` |
| `??` | `scripts/cron-publish.js` |
| `??` | `scripts/deactivate-test-admins.js` |
| `??` | `scripts/dryrun-content-migration.js` |
| `??` | `scripts/execute-content-migration.js` |
| `??` | `scripts/identity-reconciliation-report.js` |
| `??` | `scripts/identity/approved-test-admin-roster.json` |
| `??` | `scripts/import-historical-doubts.js` |
| `??` | `scripts/init-content-store.js` |
| `??` | `scripts/inspect-quarantined-login-db.js` |
| `??` | `scripts/lib/bootstrap-marker.js` |
| `??` | `scripts/lib/content-db-helper.js` |
| `??` | `scripts/lib/identity-reconciliation.js` |
| `??` | `scripts/lib/invariants.js` |
| `??` | `scripts/lib/legacy-db-tool-guard.js` |
| `??` | `scripts/lib/ts-loader.js` |
| `??` | `scripts/lib/uuidv7.js` |
| `??` | `scripts/migrate-auth-lms.js` |
| `??` | `scripts/operator/tenq-db.js` |
| `??` | `scripts/password-blocklist.js` |
| `??` | `scripts/plan-doubt-import.js` |
| `??` | `scripts/plan-uuid-backfill.js` |
| `??` | `scripts/prod-init/tenq-prod-init.js` |
| `??` | `scripts/reinit-commerce-db.js` |
| `??` | `scripts/remediate-exposed-credentials.js` |
| `??` | `scripts/remove-admin-role.js` |
| `??` | `scripts/replace-owner-admin.js` |
| `??` | `scripts/rollback-content-cutover.js` |
| `·M` | `scripts/run-commerce-migrations.mjs` |
| `·M` | `scripts/run-learning-migrations.mjs` |
| `??` | `scripts/set-credential-status.js` |
| `·M` | `scripts/sync-build.js` |

### DOC — Release documentation (18)

| St | Path |
|---|---|
| `??` | `deploy/docs/BACKUP_GUIDE.md` |
| `??` | `deploy/docs/BOOTSTRAP_MARKER.md` |
| `??` | `deploy/docs/DATABASE_ROLES.md` |
| `??` | `deploy/docs/DEPLOYMENT_RUNBOOK.md` |
| `??` | `deploy/docs/ENVIRONMENT_INVENTORY.md` |
| `??` | `deploy/docs/INITIALIZATION.md` |
| `??` | `deploy/docs/OPERATOR_CONTAINER.md` |
| `??` | `deploy/docs/PASSWORD_BLOCKLIST.md` |
| `??` | `deploy/docs/PRELAUNCH_HTTPS_PAYU.md` |
| `??` | `deploy/docs/RESTORE_GUIDE.md` |
| `??` | `deploy/docs/ROLLBACK.md` |
| `??` | `deploy/docs/SCHEDULED_JOBS.md` |
| `??` | `deploy/docs/SUPER_ADMIN_BOOTSTRAP.md` |
| `??` | `deploy/README.md` |
| `??` | `deploy/release/RELEASE_MANIFEST.md` |
| `·M` | `HOSTINGER_DEPLOYMENT_GUIDE.md` |
| `??` | `LOCAL_DEVELOPMENT.md` |
| `·M` | `README.md` |

### CI — Release configuration (1)

| St | Path |
|---|---|
| `·M` | `.github/workflows/ci-cd.yml` |

### DEV — Development only (2)

| St | Path |
|---|---|
| `·M` | `database/10QChallenge_PostgreSql_DataSeed.sql` |
| `·M` | `ecosystem.config.js` |

### TEST — Verification evidence / tests (144)

| St | Path |
|---|---|
| `??` | `deploy/rehearsal/Caddyfile.rehearsal` |
| `??` | `deploy/rehearsal/docker-compose.rehearsal.yml` |
| `??` | `docker-compose.feature13-test.yml` |
| `??` | `scripts/acceptance-recovery.js` |
| `??` | `scripts/backup/test/docker-compose.backup-test.yml` |
| `??` | `scripts/backup/test/pg_hba.phase4-3-test.conf` |
| `??` | `scripts/backup/test/seed-synthetic.js` |
| `??` | `scripts/bootstrap-staging-admin.ps1` |
| `??` | `scripts/check-local-startup.js` |
| `??` | `scripts/feature01-comprehensive-audit.js` |
| `??` | `scripts/lib/acceptance-env-child.js` |
| `??` | `scripts/lib/commerce-test-support.js` |
| `??` | `scripts/lib/http-suite-target-guard.js` |
| `??` | `scripts/lib/isolated-suite-env.js` |
| `??` | `scripts/lib/isolated-test-env.js` |
| `??` | `scripts/lib/multiprocess-worker.js` |
| `??` | `scripts/lib/seed-auth-accounts.js` |
| `??` | `scripts/lib/test-credentials.js` |
| `??` | `scripts/lib/test-env-guard.js` |
| `??` | `scripts/lib/use-temporary-auth-db.js` |
| `??` | `scripts/migration09-copy-check.js` |
| `??` | `scripts/prepare-http-suite-env.js` |
| `??` | `scripts/prepare-isolated-acceptance-env.js` |
| `??` | `scripts/prepare-lms-acceptance-env.js` |
| `??` | `scripts/rotate-and-anonymize-isolated.js` |
| `??` | `scripts/run-all-harmonized-tests.js` |
| `·M` | `scripts/run-auth-tests.js` |
| `·M` | `scripts/seed-staging-data.js` |
| `??` | `scripts/start-isolated-server.js` |
| `??` | `scripts/start-lms-acceptance-server.js` |
| `??` | `scripts/test-academic-masters-feature02.js` |
| `??` | `scripts/test-admin-attempts-origin-phase2.js` |
| `·M` | `scripts/test-admin-foundation.js` |
| `??` | `scripts/test-admin-modules-phase2.js` |
| `??` | `scripts/test-admin-phase2-completion.js` |
| `??` | `scripts/test-admin-rbac-phase2.js` |
| `·M` | `scripts/test-auth-s1-remediation.js` |
| `??` | `scripts/test-backup-dr-phase4-3.js` |
| `??` | `scripts/test-blogs-feature13-atomicity.js` |
| `??` | `scripts/test-blogs-feature13-hardened.js` |
| `??` | `scripts/test-blogs-feature13-multiprocess.js` |
| `??` | `scripts/test-blogs-feature13.js` |
| `??` | `scripts/test-bootstrap-dr-phase4-4.js` |
| `??` | `scripts/test-build-hygiene-phase3-1c.js` |
| `??` | `scripts/test-cart-operations.js` |
| `??` | `scripts/test-classroom-feature09.js` |
| `??` | `scripts/test-commerce-feature11.js` |
| `??` | `scripts/test-commerce-pg-migration-lock.js` |
| `??` | `scripts/test-commerce-pg-migrations-p0fix.js` |
| `??` | `scripts/test-contact-enquiry-mw.js` |
| `??` | `scripts/test-contact-enquiry-pg.js` |
| `??` | `scripts/test-content-storage-phase3-1e.js` |
| `??` | `scripts/test-course-archive-phase2.js` |
| `??` | `scripts/test-course1-seed-phase2.js` |
| `??` | `scripts/test-credential-remediation-phase3-1d.js` |
| `·M` | `scripts/test-csrf-validation.js` |
| `·M` | `scripts/test-db-engine-policy-p1.js` |
| `??` | `scripts/test-defect-f10-01-security.js` |
| `??` | `scripts/test-deploy-stack-phase4-6.js` |
| `??` | `scripts/test-document-management-feature05.js` |
| `·M` | `scripts/test-document-master-upload.js` |
| `??` | `scripts/test-doubt-import-phase3-16.js` |
| `??` | `scripts/test-doubts-notes-feature10.js` |
| `??` | `scripts/test-email-journeys-phase3-17.js` |
| `??` | `scripts/test-enroll-cart-regression.js` |
| `??` | `scripts/test-enrolment-invitations-phase2.js` |
| `??` | `scripts/test-entitlement-rules-phase2.js` |
| `??` | `scripts/test-exam-concurrency-fixture.js` |
| `??` | `scripts/test-exam-session-phase3-14.js` |
| `·M` | `scripts/test-feature-2-2.js` |
| `·M` | `scripts/test-feature-2-3.js` |
| `·M` | `scripts/test-feature-2-4.js` |
| `·M` | `scripts/test-feature-2-5.js` |
| `·M` | `scripts/test-feature-2-6.js` |
| `·M` | `scripts/test-feature-3-1.js` |
| `·M` | `scripts/test-feature-3-2.js` |
| `·M` | `scripts/test-feature-3-3.js` |
| `·M` | `scripts/test-feature-3-4-stage2.js` |
| `·M` | `scripts/test-feature-3-4-stage3.js` |
| `·M` | `scripts/test-feature-3-4-stage4.js` |
| `·M` | `scripts/test-feature-3-4-stage5.js` |
| `·M` | `scripts/test-feature-3-5-stage2.js` |
| `·M` | `scripts/test-feature-3-5-stage3.js` |
| `·M` | `scripts/test-feature-3-5-stage4.js` |
| `·M` | `scripts/test-feature-3-5-stage5.js` |
| `??` | `scripts/test-feature07-reliability-audit.js` |
| `??` | `scripts/test-feature13-phase1-10-migration-guard.js` |
| `??` | `scripts/test-feature13-phase1-12-db-identity.js` |
| `??` | `scripts/test-feature13-phase1-8.js` |
| `??` | `scripts/test-feature13-security-remediation.js` |
| `??` | `scripts/test-identity-admin-safety-phase3-1a.js` |
| `??` | `scripts/test-identity-safety-phase3-1b.js` |
| `·M` | `scripts/test-internal-secrets-p21.js` |
| `??` | `scripts/test-invoices-feature12.js` |
| `??` | `scripts/test-learning-analytics-phase3-15.js` |
| `·M` | `scripts/test-legacy-attempt-preservation.js` |
| `??` | `scripts/test-legacy-db-tools-guard.js` |
| `·M` | `scripts/test-legacy-question-immutability.js` |
| `??` | `scripts/test-lms-acceptance-journeys.js` |
| `??` | `scripts/test-lms-security-phase3.js` |
| `??` | `scripts/test-order-lifecycle-phase2.js` |
| `??` | `scripts/test-owner-replacement-phase4-6.js` |
| `??` | `scripts/test-password-uuid-phase4-4.js` |
| `??` | `scripts/test-payment-reconciliation-phase2.js` |
| `·M` | `scripts/test-payu-crossorder-race-p22.js` |
| `??` | `scripts/test-pg-lms-phase3.js` |
| `·M` | `scripts/test-phase3-auth.js` |
| `·M` | `scripts/test-phase3-auth.mjs` |
| `??` | `scripts/test-prod-init-phase4-3.js` |
| `??` | `scripts/test-production-config-phase4-2.js` |
| `??` | `scripts/test-public-claims.js` |
| `??` | `scripts/test-public-journeys.js` |
| `??` | `scripts/test-question-management-feature03.js` |
| `??` | `scripts/test-structured-data.js` |
| `??` | `scripts/test-student-dashboard-feature08.js` |
| `??` | `scripts/test-student-dashboard-isolated-phase3-19.js` |
| `??` | `scripts/test-student-test-runner-feature07.js` |
| `·M` | `scripts/test-student-test-series.js` |
| `??` | `scripts/test-student-uuid-coupons-phase4-3.js` |
| `??` | `scripts/test-superadmin-bootstrap-phase4-3.js` |
| `??` | `scripts/test-test-series-feature06.js` |
| `??` | `scripts/test-test-series-purchase-phase3.js` |
| `·M` | `scripts/test-test-series-question-linker.js` |
| `·M` | `scripts/test-test-series-stage32.js` |
| `??` | `scripts/test-upload-security-phase2.js` |
| `??` | `scripts/test-uuid-migration-phase3-16.js` |
| `??` | `scripts/test-video-completion-phase3-18.js` |
| `??` | `scripts/test-video-management-feature04.js` |
| `·M` | `scripts/test-video-master.js` |
| `??` | `scripts/test-worker-identity.js` |
| `·M` | `scripts/verify-course-master-live-http.js` |
| `??` | `scripts/verify-feature10-deep-audit.js` |
| `??` | `scripts/verify-journeys-feature03.js` |
| `??` | `scripts/verify-journeys-feature04.js` |
| `??` | `scripts/verify-journeys-feature05.js` |
| `??` | `scripts/verify-journeys-feature06.js` |
| `??` | `scripts/verify-journeys-feature07.js` |
| `??` | `scripts/verify-journeys-feature08.js` |
| `??` | `scripts/verify-journeys-feature09.js` |
| `??` | `scripts/verify-journeys-feature10.js` |
| `·M` | `scripts/verify-local-environment.js` |
| `·M` | `scripts/verify-local-full-runtime.js` |
| `·M` | `scripts/verify-production-runtime.js` |
| `·M` | `scripts/verify-running-server-http.js` |

### HOLD-D10 — Owner hold (4)

| St | Path |
|---|---|
| `·M` | `data/courses.json` |
| `·M` | `data/test-series.json` |
| `·M` | `frontend/data/courses.json` |
| `·M` | `frontend/data/test-series.json` |

### DRAFT — Draft (3)

| St | Path |
|---|---|
| `??` | `migrations/drafts/commerce_10_student_uuid.DRAFT.sql` |
| `??` | `migrations/drafts/commerce_11_student_uuid_backfill.DRAFT.sql` |
| `??` | `migrations/drafts/identity_canonical_accounts.DRAFT.sql` |

### LEGACY — Archive (3)

| St | Path |
|---|---|
| `??` | `legacy/dotnet-sqlserver/docker-compose.legacy.yml.ARCHIVED` |
| `??` | `legacy/frontend-node20/Dockerfile.ARCHIVED` |
| `??` | `legacy/README.md` |

### GENERATED — Generated / temporary (1)

| St | Path |
|---|---|
| `??` | `scripts/feature10-audit-results.json` |

### DELETED — Deletion (3)

| St | Path |
|---|---|
| `·D` | `docker-compose.yml` |
| `·D` | `frontend/Dockerfile` |
| `·D` | `frontend/lib/documents/storage.js` |
