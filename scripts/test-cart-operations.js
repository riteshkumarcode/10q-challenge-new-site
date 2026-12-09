#!/usr/bin/env node
// ==============================================================================
// 10Q CHALLENGE — CART STATE TRANSITION TESTS (Node, no browser)
//
//   node scripts/test-cart-operations.js
//
// 1. Unit-tests the pure transitions in frontend/contexts/cartOperations.ts.
// 2. Reproduces the enrol "empty cart" defect deterministically by replaying React's
//    batching semantics: state updates queued in one event are applied in order at
//    commit, while plain values read in the handler come from the render snapshot.
//    The legacy handler (clearCart() then addItem() checking the snapshot) ends with an
//    EMPTY cart when the course was already in it; the fixed action does not.
// 3. Guards the source so the stale pattern cannot silently return.
// The browser counterpart is scripts/test-enroll-cart-regression.js.
// ==============================================================================
const fs = require('fs');
const path = require('path');

const frontendDir = path.resolve(__dirname, '..', 'frontend');
const { createJiti } = require(path.join(frontendDir, 'node_modules', 'jiti'));
const jiti = createJiti(path.join(frontendDir, 'package.json'), { alias: { '@': frontendDir }, interopDefault: true });

let pass = 0;
let fail = 0;
const ok = (cond, name, detail = '') => {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  (${detail})` : ''}`); }
};
const ids = (list) => JSON.stringify(list.map((i) => i.courseId));

const course = (id, price) => ({ courseId: id, courseTitle: `Course ${id}`, courseSlug: `course-${id}`, price, originalPrice: price * 2, examTag: 'BITSAT' });
const A = course(1, 4999);
const B = course(2, 5999);

/** Minimal model of one React state hook within a single event: snapshot + update queue. */
function reactStateEvent(snapshot) {
  const queue = [];
  return {
    snapshot, // what a render closure sees (e.g. `items` in a component body)
    set: (update) => queue.push(update), // setItems(value | prev => next)
    commit: () => queue.reduce((state, u) => (typeof u === 'function' ? u(state) : u), snapshot),
  };
}

(async () => {
  const ops = await jiti.import(path.join(frontendDir, 'contexts', 'cartOperations.ts'));

  console.log('\n1. Pure transitions');
  ok(ids(ops.addCartLine([], A)) === '[1]', 'addCartLine: empty -> [A]');
  ok(ids(ops.addCartLine([A], A)) === '[1]', 'addCartLine: [A] + A -> [A] (no duplicate)');
  ok(ids(ops.addCartLine([A], B)) === '[1,2]', 'addCartLine: [A] + B -> [A, B]');
  const prev = [A];
  ops.addCartLine(prev, B);
  ok(prev.length === 1, 'addCartLine does not mutate the previous state');
  ok(ids(ops.singleCourseCart([], A)) === '[1]', 'singleCourseCart: empty -> [A]');
  ok(ids(ops.singleCourseCart([A], A)) === '[1]', 'singleCourseCart: [A] -> [A]');
  ok(ids(ops.singleCourseCart([A], B)) === '[2]', 'singleCourseCart: [A] -> [B]');
  ok(ids(ops.singleCourseCart([A, B], A)) === '[1]', 'singleCourseCart: [A, B] -> [A]');
  const updatedA = { ...A, price: 4499 };
  const r = ops.singleCourseCart([A], updatedA);
  ok(r[0].price === 4499 && r[0].courseId === 1 && r[0] !== updatedA, 'singleCourseCart keeps the latest course data/price (copied line)');
  let repeated = [];
  for (let i = 0; i < 5; i++) repeated = ops.singleCourseCart(repeated, A);
  ok(ids(repeated) === '[1]', 'singleCourseCart is idempotent across repeated clicks (no duplicates)');

  console.log('\n2. Stale-state defect (React batching model)');
  // Legacy addItem: `if (!items.some(...)) setItems(prev => [...prev, item])` — `items` is the snapshot.
  const legacyEnroll = (ev, item) => {
    ev.set([]); // clearCart()
    if (!ev.snapshot.some((i) => i.courseId === item.courseId)) ev.set((p) => [...p, item]); // addItem()
  };
  // Fixed path: one functional update (CartContext.enrollInCourse).
  const fixedEnroll = (ev, item) => ev.set((p) => ops.singleCourseCart(p, item));

  const scenarios = [
    ['empty cart -> enrol A', [], A, '[1]'],
    ['cart [A] -> enrol A again', [A], A, '[1]'],
    ['cart [A] -> enrol B', [A], B, '[2]'],
  ];
  for (const [name, start, item, expected] of scenarios) {
    const legacy = reactStateEvent(start); legacyEnroll(legacy, item);
    const fixed = reactStateEvent(start); fixedEnroll(fixed, item);
    const legacyOut = ids(legacy.commit());
    const fixedOut = ids(fixed.commit());
    if (name === 'cart [A] -> enrol A again') {
      ok(legacyOut === '[]', `legacy handler reproduces the defect: ${name} -> ${legacyOut} (empty checkout)`);
    }
    ok(fixedOut === expected, `fixed action: ${name} -> ${fixedOut}`, `expected ${expected}`);
  }
  // Repeated clicks in one event (before a re-render) with the fixed action.
  const burst = reactStateEvent([A]);
  for (let i = 0; i < 3; i++) fixedEnroll(burst, A);
  ok(ids(burst.commit()) === '[1]', 'fixed action: three clicks in one event -> [1] (no duplicates)');
  // The new addItem (functional dedupe) is also safe right after a clear in the same event.
  const clearThenAdd = reactStateEvent([A]);
  clearThenAdd.set([]);
  clearThenAdd.set((p) => ops.addCartLine(p, A));
  ok(ids(clearThenAdd.commit()) === '[1]', 'fixed addItem dedupes against latest state: clear + add A -> [1]');

  console.log('\n3. Source guards');
  const ctx = fs.readFileSync(path.join(frontendDir, 'contexts', 'CartContext.tsx'), 'utf8');
  const addItemBody = (ctx.match(/const addItem = \(item: CartItem\) => \{([\s\S]*?)\n  \};/) || [])[1] || '';
  ok(/setItems\(\(prev\) => addCartLine\(prev, item\)\)/.test(addItemBody) && !/items\.some/.test(addItemBody), 'CartContext.addItem uses a functional update (no render-snapshot check)');
  ok(/const enrollInCourse = \(item: CartItem\) => \{[\s\S]*?setItems\(\(prev\) => singleCourseCart\(prev, item\)\)/.test(ctx), 'CartContext.enrollInCourse is a single functional update');
  ok(/isHydrated: isLoaded/.test(ctx), 'CartContext exposes isHydrated');
  const card = fs.readFileSync(path.join(frontendDir, 'src', 'components', 'LegacyCourseCard.jsx'), 'utf8');
  ok(/cart\.enrollInCourse\(item\)/.test(card) && !/clearCart\(\)/.test(card), 'useEnrollCourse uses enrollInCourse (no clearCart + addItem sequence)');
  const checkout = fs.readFileSync(path.join(frontendDir, 'app', '(public)', 'checkout', 'page.tsx'), 'utf8');
  ok(checkout.indexOf('if (!isHydrated)') > -1 && checkout.indexOf('if (!isHydrated)') < checkout.indexOf('if (items.length === 0)'), 'checkout waits for the saved cart before showing the empty state');

  console.log(`\nResult: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('FATAL', e.message); process.exit(1); });
