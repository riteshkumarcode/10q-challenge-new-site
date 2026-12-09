#!/usr/bin/env node
/**
 * ==============================================================================
 * 10Q CHALLENGE LMS — FEATURE 13: MIGRATION DRY-RUN TOOLING
 * ==============================================================================
 * Non-destructive validator that inspects legacy JSON blog sources.
 * Validates IDs, slugs, required fields, version discrepancies, and content hashes.
 * ZERO WRITES to database or filesystem.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function runDryRun() {
  console.log('====================================================================');
  console.log('  10Q CHALLENGE LMS — FEATURE 13 CONTENT MIGRATION DRY-RUN AUDIT');
  console.log('====================================================================\n');

  const sources = [
    'data/blogs.json',
    'frontend/data/blogs.json'
  ];

  const results = [];
  const articleMapBySource = {};

  for (const src of sources) {
    const fullPath = path.resolve(src);
    console.log(`Checking legacy source: ${src}`);

    if (!fs.existsSync(fullPath)) {
      console.warn(`  [!] Source file not found: ${src}`);
      continue;
    }

    const raw = fs.readFileSync(fullPath, 'utf8');
    const fileHash = crypto.createHash('sha256').update(raw).digest('hex');

    let parsed = [];
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.error(`  [X] Failed to parse JSON in ${src}: ${e.message}`);
      continue;
    }

    if (!Array.isArray(parsed)) {
      console.error(`  [X] Root element in ${src} is not an array.`);
      continue;
    }

    console.log(`  - Total articles found: ${parsed.length}`);
    console.log(`  - Source file SHA-256: ${fileHash}`);

    const seenSlugs = new Set();
    const duplicateSlugs = [];
    const missingFields = [];
    const articles = [];

    parsed.forEach((art, idx) => {
      const artId = art.id ?? idx;
      const issues = [];

      if (!art.title) issues.push('missing title');
      if (!art.slug) issues.push('missing slug');
      if (!art.content) issues.push('missing content');
      if (!art.category) issues.push('missing category');
      if (!art.author) issues.push('missing author');

      if (art.slug) {
        if (seenSlugs.has(art.slug)) {
          duplicateSlugs.push(`Article ${artId}: "${art.slug}"`);
        } else {
          seenSlugs.add(art.slug);
        }
      }

      if (issues.length > 0) {
        missingFields.push(`Article ${artId}: ${issues.join(', ')}`);
      }

      const contentSha = crypto.createHash('sha256').update(art.content || '').digest('hex');
      articles.push({
        id: art.id,
        slug: art.slug,
        title: art.title,
        status: art.status || 'Draft',
        contentSha,
        updatedAt: art.updatedAt || art.createdAt
      });
    });

    articleMapBySource[src] = articles;

    results.push({
      source: src,
      count: parsed.length,
      validCount: parsed.length - missingFields.length,
      duplicateSlugs,
      missingFields,
      fileHash
    });

    console.log(`  - Valid articles: ${parsed.length - missingFields.length}`);
    if (duplicateSlugs.length > 0) {
      console.warn(`  - Duplicate slugs detected: ${duplicateSlugs.length}`);
    } else {
      console.log(`  - Duplicate slugs: 0 (PASSED)`);
    }
    if (missingFields.length > 0) {
      console.warn(`  - Articles with missing fields: ${missingFields.length}`);
    } else {
      console.log(`  - Missing fields: 0 (PASSED)`);
    }
    console.log('');
  }

  // Cross-file discrepancy analysis
  if (results.length >= 2) {
    console.log('--- Cross-Source Discrepancy Analysis ---');
    const src1 = sources[0];
    const src2 = sources[1];
    const arts1 = articleMapBySource[src1] || [];
    const arts2 = articleMapBySource[src2] || [];

    if (arts1.length !== arts2.length) {
      console.warn(`[!] Article count mismatch: ${src1} has ${arts1.length}, while ${src2} has ${arts2.length}`);
    } else {
      console.log(`[OK] Both sources contain identical article count: ${arts1.length}`);
    }

    let driftCount = 0;
    arts1.forEach((a1) => {
      const a2 = arts2.find((x) => x.slug === a1.slug || x.id === a1.id);
      if (!a2) {
        console.warn(`[!] Article id=${a1.id} slug="${a1.slug}" in ${src1} missing in ${src2}`);
        driftCount++;
      } else if (a1.contentSha !== a2.contentSha) {
        console.warn(`[!] Content hash drift on slug "${a1.slug}": ${a1.contentSha} vs ${a2.contentSha}`);
        driftCount++;
      }
    });

    if (driftCount === 0) {
      console.log('[OK] Cross-source content integrity: 100% matched across sources.');
    }
  }

  console.log('\n====================================================================');
  console.log('  DRY-RUN RESULT: VALIDATION COMPLETE — NO MODIFICATIONS MADE');
  console.log('====================================================================');
}

runDryRun();
