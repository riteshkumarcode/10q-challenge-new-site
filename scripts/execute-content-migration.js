#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: CONTROLLED MIGRATION EXECUTION TOOL
 * ==============================================================================
 * Local-only migration execution from legacy JSON to PostgreSQL/PGlite.
 * Strictly gated against unintended production runs.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getContentDb, close } = require('./lib/content-db-helper');
const { validateMigrationTarget } = require('../frontend/lib/content/migration-target-guard');
const { verifyDatabaseEnvironmentIdentity } = require('../frontend/lib/content/db-environment-identity');

const CANONICAL_CATEGORIES = [
  { id: 'cat-bitsat', name: 'BITSAT', slug: 'bitsat', description: 'BITSAT preparation, syllabus, bonuses, and campus cutoff insights' },
  { id: 'cat-jee', name: 'JEE Main', slug: 'jee-main', description: 'JEE Main strategy, high-weightage chapters, and rank predictor' },
  { id: 'cat-comedk', name: 'COMEDK', slug: 'comedk', description: 'COMEDK UGET counseling, RVCE / BMS / MSRIT cutoffs' },
  { id: 'cat-viteee', name: 'VITEEE', slug: 'viteee', description: 'VIT Vellore admissions, category-wise fee slots, and exam pattern' },
  { id: 'cat-strategy', name: 'Study Strategy', slug: 'study-strategy', description: 'Time management, test-taking temperament, and revision calendars' },
  { id: 'cat-guidance', name: 'College Guidance', slug: 'college-guidance', description: 'Placement statistics, branch preferences, and campus life' },
  { id: 'cat-notes', name: 'Formula Sheets & Notes', slug: 'formula-sheets-notes', description: 'High-yield formula summaries and short revision PDFs' },
  { id: 'cat-general', name: 'General', slug: 'general', description: 'Educational news, announcements, and general motivation' },
];

const CANONICAL_AUTHORS = [
  {
    id: 'auth-ritesh',
    name: 'Ritesh (BITS Pilani Alumni)',
    role: 'Founder & Lead Mentor',
    avatar: '/site/assets/img/team/ritesh.jpg',
    bio: 'BITS Pilani alumnus and founder of 10Q Challenge. Mentored 15,000+ engineering aspirants to top percentile ranks.',
    isVerified: true,
  },
  {
    id: 'auth-advisory',
    name: 'Academic Advisory Board',
    role: 'Senior Subject Matter Experts',
    avatar: '/site/assets/images/logo.png',
    bio: 'Panel of senior academicians, ex-IITians, and national Olympiad trainers specializing in high-speed CBT pedagogy.',
    isVerified: true,
  },
];

async function runMigration() {
  console.log('====================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 13 CONTENT MIGRATION RUNNER');
  console.log('====================================================================\n');

  // Phase 1.10: Shared Destination Security Guard Validation (Executes BEFORE DB connection)
  let target;
  try {
    target = validateMigrationTarget({
      operation: 'migration',
      argv: process.argv,
    });
  } catch (err) {
    console.error(`FATAL SAFETY VIOLATION: ${err.message}`);
    process.exit(1);
  }

  console.log(`[Target Environment] Environment: ${target.targetEnv.toUpperCase()}`);
  console.log(`[Target Database]    Engine:      ${target.engine}`);
  console.log(`[Target Database]    Host:        ${target.host}${target.port ? ':' + target.port : ''}`);
  console.log(`[Target Database]    Database:    ${target.database}`);
  if (target.redactedUrl) {
    console.log(`[Target Database]    URI:         ${target.redactedUrl}`);
  }
  console.log(`[Target Database]    Credentials: [REDACTED]\n`);

  // Explicit Confirmation Gate (Evaluated strictly AFTER destination validation)
  if (!target.isConfirmed) {
    console.warn('[DRY-RUN SAFETY GATE] CONFIRM_MIGRATION=true was not supplied.');
    console.warn('[DRY-RUN SAFETY GATE] Destination verified safe. Halting migration runner before modifying database state.');
    console.warn('To execute migration against the confirmed target, run with CONFIRM_MIGRATION=true.');
    process.exit(0);
  }

  const jsonSourcePath = path.resolve('data/blogs.json');
  if (!fs.existsSync(jsonSourcePath)) {
    console.error(`FATAL: Source JSON not found at ${jsonSourcePath}`);
    process.exit(1);
  }

  const rawJson = fs.readFileSync(jsonSourcePath, 'utf8');
  const articles = JSON.parse(rawJson);
  const jsonHash = crypto.createHash('sha256').update(rawJson).digest('hex');

  console.log(`[Migration] Loaded ${articles.length} articles from ${jsonSourcePath}`);
  console.log(`[Migration] Source SHA-256: ${jsonHash}\n`);

  const db = await getContentDb();

  // Phase 1.12: Database Environment Identity Verification (Strictly BEFORE DDL / DML / Transaction)
  try {
    const identityResult = await verifyDatabaseEnvironmentIdentity(db, {
      targetEnv: target.targetEnv,
      expectedInstanceId: process.env.FEATURE13_EXPECTED_STAGING_INSTANCE_ID,
    });
    console.log(`[Identity Guard] Database Environment Identity Verified:`);
    console.log(`  - Application: ${identityResult.application}`);
    console.log(`  - Component:   ${identityResult.component}`);
    console.log(`  - Environment: ${identityResult.environment}`);
    console.log(`  - Instance ID: ${identityResult.instanceId}\n`);
  } catch (err) {
    console.error(`FATAL DATABASE IDENTITY VIOLATION: ${err.message}`);
    await close();
    process.exit(1);
  }

  try {
    let catsInserted = 0;
    let authorsInserted = 0;
    let blogsInserted = 0;
    let revisionsInserted = 0;

    await db.transaction(async (tx) => {
      // 1. Seed Categories
      for (const cat of CANONICAL_CATEGORIES) {
        await tx.query(
          `INSERT INTO content.categories (id, name, slug, description)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description;`,
          [cat.id, cat.name, cat.slug, cat.description]
        );
        catsInserted++;
      }

      // 2. Seed Authors
      for (const auth of CANONICAL_AUTHORS) {
        await tx.query(
          `INSERT INTO content.authors (id, name, role, avatar, bio, is_verified)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, role = EXCLUDED.role, bio = EXCLUDED.bio;`,
          [auth.id, auth.name, auth.role, auth.avatar, auth.bio, auth.isVerified]
        );
        authorsInserted++;
      }

      // 3. Migrate Blogs
      for (const art of articles) {
        const slug = art.slug || `blog-${art.id}`;
        const status = art.status || 'Draft';
        const readTime = art.readTime || '5 min read';
        const seoJson = JSON.stringify(art.seo || {});
        const tags = Array.isArray(art.tags) ? art.tags : [];
        const publishedAt = status === 'Published' ? (art.publishedAt || new Date().toISOString()) : null;

        const explicitId = Number(art.id);
        const hasValidId = !isNaN(explicitId) && explicitId > 0;

        const insertSql = hasValidId
          ? `INSERT INTO content.blogs (
              id, title, slug, excerpt, content, author, author_id, category, read_time,
              cover_image, cover_image_alt, cover_image_caption, tags, status,
              scheduled_publish_at, published_at, views_count, seo
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9,
              $10, $11, $12, $13, $14,
              $15, $16, $17, $18
            )
            ON CONFLICT (id)
            DO UPDATE SET
              title = EXCLUDED.title,
              slug = EXCLUDED.slug,
              excerpt = EXCLUDED.excerpt,
              content = EXCLUDED.content,
              author = EXCLUDED.author,
              category = EXCLUDED.category,
              read_time = EXCLUDED.read_time,
              cover_image = EXCLUDED.cover_image,
              tags = EXCLUDED.tags,
              status = EXCLUDED.status,
              published_at = EXCLUDED.published_at,
              seo = EXCLUDED.seo,
              updated_at = NOW()
            RETURNING id;`
          : `INSERT INTO content.blogs (
              title, slug, excerpt, content, author, author_id, category, read_time,
              cover_image, cover_image_alt, cover_image_caption, tags, status,
              scheduled_publish_at, published_at, views_count, seo
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8,
              $9, $10, $11, $12, $13,
              $14, $15, $16, $17
            )
            ON CONFLICT (slug) WHERE status != 'Archived'
            DO UPDATE SET
              title = EXCLUDED.title,
              excerpt = EXCLUDED.excerpt,
              content = EXCLUDED.content,
              author = EXCLUDED.author,
              category = EXCLUDED.category,
              read_time = EXCLUDED.read_time,
              cover_image = EXCLUDED.cover_image,
              tags = EXCLUDED.tags,
              status = EXCLUDED.status,
              published_at = EXCLUDED.published_at,
              seo = EXCLUDED.seo,
              updated_at = NOW()
            RETURNING id;`;

        const queryParams = hasValidId
          ? [
              explicitId,
              art.title,
              slug,
              art.excerpt || '',
              art.content || '',
              art.author || 'Ritesh (BITS Pilani Alumni)',
              art.authorId || 'auth-ritesh',
              art.category || 'General',
              readTime,
              art.coverImage || null,
              art.coverImageAlt || null,
              art.coverImageCaption || null,
              tags,
              status,
              art.scheduledPublishAt || null,
              publishedAt,
              art.viewsCount || 0,
              seoJson,
            ]
          : [
              art.title,
              slug,
              art.excerpt || '',
              art.content || '',
              art.author || 'Ritesh (BITS Pilani Alumni)',
              art.authorId || 'auth-ritesh',
              art.category || 'General',
              readTime,
              art.coverImage || null,
              art.coverImageAlt || null,
              art.coverImageCaption || null,
              tags,
              status,
              art.scheduledPublishAt || null,
              publishedAt,
              art.viewsCount || 0,
              seoJson,
            ];

        const blogRes = await tx.query(insertSql, queryParams);

        const blogId = blogRes.rows[0]?.id;
        blogsInserted++;

        // Initial revision
        if (blogId) {
          const revId = `rev-mig-${art.id || blogId}`;
          await tx.query(
            `INSERT INTO content.blog_revisions (blog_id, revision_id, author, title, content, status, summary)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT DO NOTHING;`,
            [blogId, revId, art.author || 'System', art.title, art.content, status, 'Migrated from legacy JSON']
          );
          revisionsInserted++;
        }
      }

      // Synchronize auto-increment sequence with highest explicit article ID
      await tx.query(`
        SELECT setval('content.blogs_id_seq', COALESCE((SELECT MAX(id) FROM content.blogs), 1));
      `).catch(() => {});
    });

    console.log('[Migration] Transaction successfully committed.');
    console.log(`  - Categories migrated: ${catsInserted}`);
    console.log(`  - Authors migrated: ${authorsInserted}`);
    console.log(`  - Blogs migrated: ${blogsInserted}`);
    console.log(`  - Revisions recorded: ${revisionsInserted}`);

    // Verification check
    const verifyRes = await db.query(`SELECT COUNT(*)::int AS count FROM content.blogs;`);
    const dbCount = verifyRes.rows[0]?.count || 0;
    console.log(`\n[Migration Verification] Database blog count: ${dbCount} (Expected >= ${articles.length})`);

    // Write manifest
    const manifestDir = path.resolve('migrations/content');
    if (!fs.existsSync(manifestDir)) fs.mkdirSync(manifestDir, { recursive: true });
    const manifestPath = path.join(manifestDir, 'migration-manifest.json');
    const manifest = {
      timestamp: new Date().toISOString(),
      sourceFile: jsonSourcePath,
      sourceHash: jsonHash,
      sourceArticleCount: articles.length,
      migratedCount: blogsInserted,
      dbTotalCount: dbCount,
      status: 'COMPLETED'
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log(`[Migration] Manifest recorded at ${manifestPath}`);

    await close();
    console.log('\n====================================================================');
    console.log('  LOCAL MIGRATION COMPLETE: SUCCESS');
    console.log('====================================================================');
    process.exit(0);
  } catch (err) {
    console.error('[Migration] FATAL ERROR during migration transaction:', err.message);
    await close();
    process.exit(1);
  }
}

runMigration();
