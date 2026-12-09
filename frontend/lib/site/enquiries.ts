// ==============================================================================
// Contact enquiries — small, isolated persistent store on the EXISTING content
// PostgreSQL connection layer (lib/content/db.ts → production DATABASE_URL, PGlite
// in development). Creates only its own table, idempotently; touches nothing else.
// ==============================================================================

import crypto from 'crypto';
import { getContentDb } from '@/lib/content/db';
import type { ContactInput } from './contact-validation';

let ensured: Promise<void> | null = null;

const DDL = [
  `CREATE TABLE IF NOT EXISTS content.contact_enquiries (
      id BIGSERIAL PRIMARY KEY,
      reference VARCHAR(24) NOT NULL UNIQUE,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(254) NOT NULL,
      phone VARCHAR(20),
      topic VARCHAR(150),
      message TEXT NOT NULL,
      source_path VARCHAR(200),
      ip_hash CHAR(64),
      user_agent VARCHAR(300),
      status VARCHAR(20) NOT NULL DEFAULT 'NEW',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   );`,
  `CREATE INDEX IF NOT EXISTS idx_contact_enquiries_created ON content.contact_enquiries (created_at DESC);`,
];

async function ensureTable(): Promise<void> {
  if (!ensured) {
    ensured = (async () => {
      const db = await getContentDb();
      for (const sql of DDL) {
        try {
          await db.query(sql);
        } catch (err: any) {
          // Concurrent first creation by another worker: the object now exists.
          if (err?.code !== '23505' && err?.code !== '42P07') throw err;
        }
      }
    })().catch((err) => {
      ensured = null; // retry on the next request
      throw err;
    });
  }
  return ensured;
}

export function hashIp(ip: string): string {
  const pepper = process.env.JWT_SECRET || process.env.SESSION_SECRET || '10q-contact';
  return crypto.createHmac('sha256', pepper).update(ip || 'unknown').digest('hex');
}

export async function saveEnquiry(
  input: ContactInput,
  meta: { ip: string; userAgent: string; sourcePath: string | null }
): Promise<{ reference: string }> {
  await ensureTable();
  const db = await getContentDb();
  const reference = `ENQ-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  await db.query(
    `INSERT INTO content.contact_enquiries (reference, name, email, phone, topic, message, source_path, ip_hash, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9);`,
    [
      reference,
      input.name,
      input.email,
      input.phone || null,
      input.topic || null,
      input.message,
      meta.sourcePath ? meta.sourcePath.slice(0, 200) : null,
      hashIp(meta.ip),
      meta.userAgent ? meta.userAgent.slice(0, 300) : null,
    ]
  );
  return { reference };
}

export const ENQUIRY_STATUSES = ['NEW', 'IN_PROGRESS', 'CLOSED'] as const;
export type EnquiryStatus = (typeof ENQUIRY_STATUSES)[number];

export async function listEnquiries(limit: number, offset: number, filters: { status?: string; search?: string } = {}) {
  await ensureTable();
  const db = await getContentDb();
  const where: string[] = [];
  const params: any[] = [];
  if (filters.status && (ENQUIRY_STATUSES as readonly string[]).includes(filters.status)) {
    params.push(filters.status);
    where.push(`status = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search.toLowerCase()}%`);
    const p = `$${params.length}`;
    where.push(`(LOWER(name) LIKE ${p} OR LOWER(email) LIKE ${p} OR LOWER(reference) LIKE ${p} OR LOWER(COALESCE(topic, '')) LIKE ${p})`);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.query(
    `SELECT id, reference, name, email, phone, topic, message, source_path, status, created_at
       FROM content.contact_enquiries ${clause} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2};`,
    [...params, limit, offset]
  );
  const total = await db.query(`SELECT COUNT(*)::int AS n FROM content.contact_enquiries ${clause};`, params);
  return { items: rows.rows, total: Number(total.rows[0]?.n || 0) };
}

/** Updates an enquiry's handling status. Returns the previous status, or null if not found. */
export async function updateEnquiryStatus(id: number, status: EnquiryStatus): Promise<{ before: string } | null> {
  await ensureTable();
  const db = await getContentDb();
  const existing = await db.query('SELECT status FROM content.contact_enquiries WHERE id = $1', [id]);
  if (!existing.rows[0]) return null;
  await db.query('UPDATE content.contact_enquiries SET status = $1 WHERE id = $2', [status, id]);
  return { before: String(existing.rows[0].status) };
}
