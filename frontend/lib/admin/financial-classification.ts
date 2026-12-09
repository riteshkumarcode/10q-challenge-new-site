// ==============================================================================
// 10Q CHALLENGE — test-order classification for financial reports (Phase 3.1C)
//
// An order is a TEST order when its billing e-mail snapshot belongs to an owner-designated test
// identity (identity-policy.json, via isDesignatedTestRecord). Classification is read-only: no
// order, payment or refund record is changed, re-labelled or removed.
//
// Two views are reported side by side and must never be confused:
//   - GATEWAY RECONCILIATION totals include EVERY record (test orders included). They are what the
//     payment gateway actually processed and must match the gateway statement, so test orders are
//     never removed from them.
//   - GENUINE COMMERCIAL figures exclude test orders. They are what the business earned from real
//     customers.
// For every split: genuine + test === reconciliation total (count and amount, to the paisa).
// ==============================================================================
import { isDesignatedTestRecord } from '@/lib/identity/test-data';

export type OrderClassification = 'GENUINE' | 'TEST';

export const TEST_ORDER_REPORTING_NOTE =
  'Test orders are orders billed to an owner-designated test identity. They are preserved unchanged and stay in the ' +
  'gateway reconciliation totals (which must match the gateway statement); genuine commercial figures exclude them.';

const paise = (v: unknown) => Math.round(Number(v || 0) * 100);
const rupees = (p: number) => p / 100;

/** Classify an order (or a payment/refund row joined to its order) by its billing e-mail snapshot. */
export function classifyOrder(row: { billing_email?: unknown; billingEmail?: unknown } | null | undefined): OrderClassification {
  return isDesignatedTestRecord(row) ? 'TEST' : 'GENUINE';
}

export interface FinancialSplit {
  reconciliation: { count: number; amount: number };
  genuine: { count: number; amount: number };
  test: { count: number; amount: number };
}

/**
 * Split rows into genuine vs test. The reconciliation total is summed independently over ALL rows
 * and checked against genuine + test, so a classification error can never alter or hide money.
 */
export function splitByClassification<T extends { billing_email?: unknown; billingEmail?: unknown }>(rows: T[], amountOf: (row: T) => unknown): FinancialSplit {
  let allCount = 0, allPaise = 0, gCount = 0, gPaise = 0, tCount = 0, tPaise = 0;
  for (const r of rows) {
    const p = paise(amountOf(r));
    allCount++; allPaise += p;
    if (classifyOrder(r) === 'TEST') { tCount++; tPaise += p; } else { gCount++; gPaise += p; }
  }
  if (gCount + tCount !== allCount || gPaise + tPaise !== allPaise) {
    throw new Error('[financial-classification] genuine + test does not equal the reconciliation total');
  }
  return {
    reconciliation: { count: allCount, amount: rupees(allPaise) },
    genuine: { count: gCount, amount: rupees(gPaise) },
    test: { count: tCount, amount: rupees(tPaise) },
  };
}
