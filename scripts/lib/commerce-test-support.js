// ==============================================================================
// 10Q CHALLENGE — shared support for the commerce / invoice HTTP suites
//
// * Expected amounts come from the authoritative PricingEngine (frontend/lib/commerce/pricing.ts)
//   reading the SAME data store as the server under test (DATA_STORE_DIR), never from literals.
// * The test course is COMMERCE_TEST_COURSE_ID, or the first purchasable course that is not a
//   testing-only course (TEST_ONLY_COURSE_IDS, default '1'), falling back to any purchasable one.
// * PayU reverse hash uses PayU's documented formula (five empty udf10..udf6 slots).
// * A local verify_payment stub (PAYU_VERIFY_STUB_PORT) answers the server's server-to-server
//   verification for transactions the suite registered — no request ever leaves the machine.
//   Start the server under test with PAYU_POST_SERVICE_URL pointing at this stub.
// ==============================================================================
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const frontendDir = path.resolve(__dirname, '..', '..', 'frontend');
const sha512 = (s) => crypto.createHash('sha512').update(s).digest('hex');

let pricing = null;
async function pricingEngine() {
  if (pricing) return pricing;
  if (!process.env.DATA_STORE_DIR) throw new Error('DATA_STORE_DIR must point at the data store of the server under test.');
  const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
  const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true });
  pricing = (await jiti.import(path.join(frontendDir, 'lib', 'commerce', 'pricing.ts'))).PricingEngine;
  return pricing;
}

async function resolveTestCourse() {
  const PE = await pricingEngine();
  const fs = require('fs');
  const candidates = [path.join(process.env.DATA_STORE_DIR, 'courses.json'), path.join(process.env.DATA_STORE_DIR, 'data', 'courses.json')];
  const file = candidates.find((p) => fs.existsSync(p));
  const courses = JSON.parse(fs.readFileSync(file, 'utf8'));
  const testOnly = new Set(String(process.env.TEST_ONLY_COURSE_IDS || '1').split(',').map((s) => s.trim()));
  const purchasable = courses.filter((c) => PE.isPurchasable(PE.getAuthoritativeCourse(String(c.id)) || c).purchasable);
  const chosen = process.env.COMMERCE_TEST_COURSE_ID
    ? courses.find((c) => String(c.id) === String(process.env.COMMERCE_TEST_COURSE_ID))
    : purchasable.find((c) => !testOnly.has(String(c.id))) || purchasable[0];
  if (!chosen) throw new Error('No purchasable course is available for the commerce tests.');
  const base = PE.calculatePrice(String(chosen.id), 0);
  return { id: String(chosen.id), slug: chosen.slug, title: chosen.title, expiryDate: chosen.expiryDate || null, price: base };
}

/** Authoritative expected order amounts for a course and a coupon discount in rupees. */
async function expectedOrder(courseId, couponDiscountRupees = 0) {
  const PE = await pricingEngine();
  return PE.calculatePrice(String(courseId), PE.toPaise(couponDiscountRupees));
}

/** PayU documented response (reverse) hash. */
function payuReverseHash(p, salt, key) {
  const seq = [salt, p.status, '', '', '', '', '', p.udf5 || '', p.udf4 || '', p.udf3 || '', p.udf2 || '', p.udf1 || '',
    p.email || '', p.firstname || '', p.productinfo || '', p.amount, p.txnid, key].join('|');
  return sha512(p.additionalCharges ? `${p.additionalCharges}|${seq}` : seq);
}

const registry = new Map(); // txnid -> { amount, udf1, udf2, mihpayid, status }
let stubServer = null;

/** Start the local verify_payment stub on PAYU_VERIFY_STUB_PORT (required). */
async function startVerifyStub() {
  const port = Number(process.env.PAYU_VERIFY_STUB_PORT);
  if (!port) return null;
  if (stubServer) return stubServer;
  stubServer = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
    const txnid = form.get('var1');
    const a = registry.get(txnid);
    const details = a
      ? { mihpayid: a.mihpayid, txnid, status: a.status || 'success', amt: a.amount, udf1: a.udf1, udf2: a.udf2, unmappedstatus: 'captured' }
      : { mihpayid: 'Not Found', status: 'Not Found' };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 1, msg: '1 out of 1 Transactions Fetched Successfully', transaction_details: { [txnid]: details } }));
  });
  await new Promise((r, j) => { stubServer.once('error', j); stubServer.listen(port, '127.0.0.1', r); });
  return stubServer;
}

function registerVerifiedTransaction(txnid, info) { registry.set(txnid, info); }
function stopVerifyStub() { if (stubServer) { stubServer.close(); stubServer = null; } }

module.exports = { resolveTestCourse, expectedOrder, payuReverseHash, startVerifyStub, registerVerifiedTransaction, stopVerifyStub };
