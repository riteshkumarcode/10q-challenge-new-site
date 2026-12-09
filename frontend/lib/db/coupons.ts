// ==============================================================================
// 10Q CHALLENGE — administrator coupon management (Phase 4.3: single source of truth)
//
// Owner direction D-8 option A / P9: PostgreSQL commerce.coupons is the ONLY coupon store.
// Checkout and redemption (lib/commerce/coupon-service.ts) already read commerce.coupons and
// commerce.coupon_redemptions; this module now reads and writes the same table for the admin
// screens (app/api/admin/coupons/*). The previous design kept an admin list in coupons.json and
// mirrored writes into PostgreSQL, which let the two drift:
//   * expiryDate was never copied to commerce.coupons.expires_at (an "expired" coupon stayed
//     redeemable at checkout);
//   * renaming a code created a second PostgreSQL row and left the old code active;
//   * the admin "used" counter was the JSON value (seeded 42 / 78 / 115), not real redemptions.
// coupons.json is no longer read or written. Existing files are left untouched on disk (never
// deleted) and are not copied into a new production data store (scripts/init-content-store.js).
//
// Response shape is unchanged for the admin UI, except that `id` is now the coupon's UUID and
// `usedCount` is the real commerce.coupons.times_redeemed. Every mutation is already recorded in
// admin_activity_logs by requireAdmin (CREATE_COUPON / UPDATE_COUPON / DELETE_COUPON).
// ==============================================================================
import { getCommerceDb } from '@/lib/commerce/db';

export interface CouponRecord {
  id: string;
  code: string;
  discountType: 'PERCENTAGE' | 'FLAT';
  discountValue: number;
  minOrderAmount: number;
  maxDiscount?: number;
  expiryDate?: string;
  usageLimit?: number;
  usedCount: number;
  perStudentLimit: number;
  description?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isCouponId = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v);

const num = (v: any): number => (v === null || v === undefined ? 0 : Number(v));
const iso = (v: any): string | undefined => (v ? new Date(v).toISOString() : undefined);

function rowToCoupon(r: any): CouponRecord {
  return {
    id: String(r.id),
    code: String(r.code),
    discountType: r.discount_type,
    discountValue: num(r.discount_value),
    minOrderAmount: num(r.minimum_order_amount),
    maxDiscount: r.maximum_discount_amount === null || r.maximum_discount_amount === undefined ? undefined : Number(r.maximum_discount_amount),
    expiryDate: iso(r.expires_at),
    usageLimit: r.total_redemption_limit === null || r.total_redemption_limit === undefined ? undefined : Number(r.total_redemption_limit),
    usedCount: num(r.times_redeemed),
    perStudentLimit: num(r.per_student_redemption_limit),
    description: r.description ?? '',
    isActive: Boolean(r.is_active),
    createdAt: iso(r.created_at) as string,
    updatedAt: iso(r.updated_at) as string,
  };
}

type CouponInput = {
  code?: string;
  discountType?: 'PERCENTAGE' | 'FLAT';
  discountValue?: number;
  minOrderAmount?: number;
  maxDiscount?: number | null;
  expiryDate?: string | null;
  usageLimit?: number | null;
  description?: string;
  isActive?: boolean;
};

/** Validates the merged values; returns an error message or null. */
function validate(v: { code: string; discountType: any; discountValue: number; minOrderAmount: number; maxDiscount: number | null; usageLimit: number | null; expiresAt: Date | null }): string | null {
  if (!v.code) return 'Coupon code is required.';
  if (v.code.length > 64) return 'Coupon code cannot exceed 64 characters.';
  if (v.discountType !== 'PERCENTAGE' && v.discountType !== 'FLAT') return 'Discount type must be PERCENTAGE or FLAT.';
  if (!Number.isFinite(v.discountValue) || v.discountValue <= 0) return 'A positive discount value is required.';
  if (v.discountType === 'PERCENTAGE' && v.discountValue > 100) return 'Percentage discount cannot exceed 100%.';
  if (!Number.isFinite(v.minOrderAmount) || v.minOrderAmount < 0) return 'Minimum order amount cannot be negative.';
  if (v.maxDiscount !== null && (!Number.isFinite(v.maxDiscount) || v.maxDiscount <= 0)) return 'Maximum discount must be a positive amount.';
  if (v.usageLimit !== null && (!Number.isInteger(v.usageLimit) || v.usageLimit <= 0)) return 'Usage limit must be a positive whole number.';
  if (v.expiresAt !== null && Number.isNaN(v.expiresAt.getTime())) return 'Expiry date is invalid.';
  return null;
}

const optNumber = (v: any): number | null => (v === undefined || v === null || v === '' || Number(v) === 0 ? null : Number(v));
const optDate = (v: any): Date | null => (v === undefined || v === null || v === '' ? null : new Date(v));

export async function getAdminCoupons(search?: string): Promise<CouponRecord[]> {
  const db = await getCommerceDb();
  const q = String(search || '').trim();
  const res = q
    ? await db.query(`SELECT * FROM commerce.coupons WHERE code ILIKE $1 OR COALESCE(description, '') ILIKE $1 ORDER BY created_at DESC, code`, [`%${q.replace(/[\\%_]/g, (m) => '\\' + m)}%`])
    : await db.query(`SELECT * FROM commerce.coupons ORDER BY created_at DESC, code`);
  return res.rows.map(rowToCoupon);
}

export async function getCouponById(id: string): Promise<CouponRecord | null> {
  if (!isCouponId(id)) return null;
  const db = await getCommerceDb();
  const res = await db.query(`SELECT * FROM commerce.coupons WHERE id = $1`, [id]);
  return res.rows[0] ? rowToCoupon(res.rows[0]) : null;
}

export async function createCoupon(data: CouponInput, _user = 'Administrator'): Promise<{ success: boolean; coupon?: CouponRecord; error?: string }> {
  const v = {
    code: String(data?.code || '').toUpperCase().trim(),
    discountType: data?.discountType,
    discountValue: Number(data?.discountValue),
    minOrderAmount: Number(data?.minOrderAmount) || 0,
    maxDiscount: optNumber(data?.maxDiscount),
    usageLimit: optNumber(data?.usageLimit),
    expiresAt: optDate(data?.expiryDate),
  };
  const err = validate(v);
  if (err) return { success: false, error: err };
  const db = await getCommerceDb();
  const res = await db.query(
    `INSERT INTO commerce.coupons (
       code, description, discount_type, discount_value, minimum_order_amount,
       maximum_discount_amount, total_redemption_limit, per_student_redemption_limit,
       applicable_courses, expires_at, is_active, times_redeemed
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, '[]'::jsonb, $8, $9, 0)
     ON CONFLICT (code) DO NOTHING
     RETURNING *`,
    [v.code, String(data?.description || '').trim() || null, v.discountType, v.discountValue, v.minOrderAmount, v.maxDiscount, v.usageLimit, v.expiresAt, data?.isActive !== undefined ? Boolean(data.isActive) : true],
  );
  if (!res.rows[0]) return { success: false, error: `Coupon code '${v.code}' already exists.` };
  return { success: true, coupon: rowToCoupon(res.rows[0]) };
}

export async function updateCoupon(id: string, data: CouponInput, _user = 'Administrator'): Promise<{ success: boolean; coupon?: CouponRecord; error?: string }> {
  if (!isCouponId(id)) return { success: false, error: 'Coupon not found.' };
  const db = await getCommerceDb();
  return db.transaction(async (tx: any) => {
    const cur = (await tx.query(`SELECT * FROM commerce.coupons WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!cur) return { success: false, error: 'Coupon not found.' };
    const has = (k: keyof CouponInput) => data && Object.prototype.hasOwnProperty.call(data, k) && (data as any)[k] !== undefined;
    const v = {
      code: has('code') ? String(data.code).toUpperCase().trim() : String(cur.code),
      discountType: has('discountType') ? data.discountType : cur.discount_type,
      discountValue: has('discountValue') ? Number(data.discountValue) : num(cur.discount_value),
      minOrderAmount: has('minOrderAmount') ? Number(data.minOrderAmount) || 0 : num(cur.minimum_order_amount),
      maxDiscount: has('maxDiscount') ? optNumber(data.maxDiscount) : (cur.maximum_discount_amount === null ? null : Number(cur.maximum_discount_amount)),
      usageLimit: has('usageLimit') ? optNumber(data.usageLimit) : (cur.total_redemption_limit === null ? null : Number(cur.total_redemption_limit)),
      expiresAt: has('expiryDate') ? optDate(data.expiryDate) : (cur.expires_at ? new Date(cur.expires_at) : null),
    };
    const err = validate(v);
    if (err) return { success: false, error: err };
    if (v.code !== String(cur.code)) {
      const taken = (await tx.query(`SELECT 1 FROM commerce.coupons WHERE UPPER(code) = $1 AND id <> $2`, [v.code, id])).rows[0];
      if (taken) return { success: false, error: `Coupon code '${v.code}' is already taken.` };
    }
    const res = await tx.query(
      `UPDATE commerce.coupons SET
         code = $2, description = $3, discount_type = $4, discount_value = $5, minimum_order_amount = $6,
         maximum_discount_amount = $7, total_redemption_limit = $8, expires_at = $9, is_active = $10, updated_at = NOW()
       WHERE id = $1 RETURNING *`,
      [id, v.code, has('description') ? String(data.description).trim() || null : cur.description, v.discountType, v.discountValue, v.minOrderAmount, v.maxDiscount, v.usageLimit, v.expiresAt, has('isActive') ? Boolean(data.isActive) : Boolean(cur.is_active)],
    );
    return { success: true, coupon: rowToCoupon(res.rows[0]) };
  });
}

/**
 * A coupon that was never reserved or redeemed is deleted. A coupon with redemption history is
 * kept (financial record; coupon_redemptions references it) and deactivated instead.
 */
export async function deleteCoupon(id: string): Promise<{ success: boolean; coupon?: CouponRecord; retained?: boolean; error?: string }> {
  if (!isCouponId(id)) return { success: false, error: 'Coupon not found.' };
  const db = await getCommerceDb();
  return db.transaction(async (tx: any) => {
    const cur = (await tx.query(`SELECT * FROM commerce.coupons WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!cur) return { success: false, error: 'Coupon not found.' };
    const used = Number((await tx.query(`SELECT COUNT(*)::int AS c FROM commerce.coupon_redemptions WHERE coupon_id = $1`, [id])).rows[0].c);
    if (used > 0 || num(cur.times_redeemed) > 0) {
      const res = await tx.query(`UPDATE commerce.coupons SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING *`, [id]);
      return { success: true, retained: true, coupon: rowToCoupon(res.rows[0]) };
    }
    await tx.query(`DELETE FROM commerce.coupons WHERE id = $1`, [id]);
    return { success: true, retained: false, coupon: rowToCoupon(cur) };
  });
}
