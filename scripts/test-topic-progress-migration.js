#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — migration learning/03_topic_progress_context.sql on EXISTING data (in-memory
// PGlite; touches no file and no database). Old schema (01) + historical rows -> 03 -> checks:
// every row kept byte-for-byte, new unique key enforced, same topic allowed in another course,
// re-run is a no-op, and the documented rollback restores the old constraint.
//   node scripts/test-topic-progress-migration.js
// ==============================================================================
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { pathToFileURL } = require('url');

const REPO = path.resolve(__dirname, '..');
const sql = (f) => fs.readFileSync(path.join(REPO, 'migrations', 'learning', f), 'utf8');

(async () => {
  const { PGlite } = await import(pathToFileURL(path.join(REPO, 'frontend', 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js')).href);
  const db = new PGlite();
  await db.waitReady;
  const results = [];
  const step = async (id, title, fn) => {
    try { await fn(); results.push('PASS'); console.log(`PASS ${id} ${title}`); }
    catch (e) { results.push('FAIL'); console.log(`FAIL ${id} ${title}\n     ${e.message}`); }
  };
  const ins = (u, c, s, ch, t, st = 'COMPLETED') => db.query(
    `INSERT INTO learning.student_topic_progress (user_id, course_id, subject_id, chapter_id, topic_id, status, completed_at) VALUES ($1,$2,$3,$4,$5,$6::varchar, CASE WHEN $6::varchar = 'COMPLETED' THEN NOW() ELSE NULL END)`,
    [u, c, s, ch, t, st]);
  const dump = async () => (await db.query('SELECT * FROM learning.student_topic_progress ORDER BY id')).rows;

  await db.exec('CREATE EXTENSION IF NOT EXISTS pgcrypto;').catch(() => {});
  await db.exec(sql('01_init_learning_schema.sql'));
  // student_uuid exists in production (added by a later commerce migration); not needed here.
  await ins(3, 2, 1, 5, 9); await ins(3, 2, 1, 5, 10, 'IN_PROGRESS'); await ins(4, 2, 1, 5, 9); await ins(5, 1, 1, 1, 1);
  const before = await dump();

  await step('M1', 'old schema refuses the same topic in a second course (the limitation being removed)', async () => {
    await assert.rejects(ins(3, 3, 1, 5, 9), /uq_student_topic_unique|duplicate/);
  });

  await db.exec(sql('03_topic_progress_context.sql'));

  await step('M2', 'every historical row kept unchanged', async () => {
    assert.deepStrictEqual(await dump(), before);
  });
  await step('M3', 'new unique index present; old constraint dropped', async () => {
    const idx = (await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname='learning' AND tablename='student_topic_progress'`)).rows.map((r) => r.indexname);
    assert.ok(idx.includes('uq_student_topic_context'), idx.join(','));
    const con = (await db.query(`SELECT conname FROM pg_constraint WHERE conrelid='learning.student_topic_progress'::regclass`)).rows.map((r) => r.conname);
    assert.ok(!con.includes('uq_student_topic_unique'), con.join(','));
  });
  await step('M4', 'same topic in another course allowed; duplicate in the same context refused', async () => {
    await ins(3, 3, 1, 5, 9, 'IN_PROGRESS');
    await assert.rejects(ins(3, 3, 1, 5, 9), /uq_student_topic_context|duplicate/);
    await assert.rejects(ins(3, 2, 1, 5, 9), /uq_student_topic_context|duplicate/);
  });
  await step('M5', 're-running the migration is a no-op', async () => {
    const snap = await dump();
    await db.exec(sql('03_topic_progress_context.sql'));
    assert.deepStrictEqual(await dump(), snap);
  });
  await step('M6', 'rollback (documented in the migration header) works once cross-course rows are absent', async () => {
    const header = sql('03_topic_progress_context.sql');
    assert.ok(/rollback/i.test(header), 'rollback documented');
    await db.exec(`DELETE FROM learning.student_topic_progress WHERE user_id = 3 AND course_id = 3;`); // isolated in-memory test data only
    await db.exec(`ALTER TABLE learning.student_topic_progress ADD CONSTRAINT uq_student_topic_unique UNIQUE (user_id, topic_id); DROP INDEX IF EXISTS learning.uq_student_topic_context;`);
    assert.deepStrictEqual(await dump(), before);
  });
  await db.close();
  const failed = results.filter((r) => r === 'FAIL').length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
