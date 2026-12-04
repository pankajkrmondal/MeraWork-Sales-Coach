// G3a live test: Build academy on a temporary product, through the API and worker.
// Run in backend\: set SC_TEST_EMAIL and SC_TEST_PW (a Super Admin of the organisation), then
//   node scripts/test-academy-live.mjs        → prints checks and PRODUCT_ID; then
//   node scripts/delete-test-product.mjs <PRODUCT_ID>
// Costs about $0.50–1.50 (Tier 3 outline, 2–3 lessons, their questions). API, worker and Redis must run (npm run dev).
const API = 'http://localhost:5100/api';
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? `  (${extra})` : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let token;
async function call(method, path, body, { form } = {}) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(form ? {} : { 'Content-Type': 'application/json' }) },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const DOC1 = `# Tasko overview

Tasko is a task board for small agencies. Teams plan client work on boards with columns, assign cards to people and set due dates.

## Who buys Tasko
Agency owners with 5 to 50 staff who lose track of client deadlines in email and spreadsheets.

## Key features
- Boards with columns for each stage of client work.
- Card due dates with reminders by email one day before.
- Client view: a read-only link a client can open to see progress without logging in.
- Time notes on cards, so the team can see how long each task took.

## Pricing
Tasko costs $6 per user per month, billed monthly. There is a 14-day free trial with no card. There is no free plan.
`;
const DOC2 = `# Tasko: common questions from buyers

## "We already use spreadsheets."
Spreadsheets do not remind anyone of a due date and clients cannot see progress. Tasko sends reminders and gives each client a read-only link.

## "Is our client data safe?"
Data is stored in the EU, encrypted at rest, and every user signs in with Google or Microsoft single sign-on.

## "Our team will not adopt another tool."
Setup takes under an hour: import a spreadsheet as a board. Most agencies move their first client in the first week.

## Proof
Brightline Studio, a 20-person agency, cut missed client deadlines from 9 a month to 1 in their first quarter with Tasko.
`;

async function waitRun(programId, { untilNot = ['queued', 'running'], onTick, timeoutMs = 20 * 60_000 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const { data } = await call('GET', `/admin/programs/${programId}/academy`);
    if (onTick) await onTick(data);
    if (data.run && !untilNot.includes(data.run.state)) return data;
    if (Date.now() - t0 > timeoutMs) throw new Error('Timed out waiting for the run');
    await sleep(3000);
  }
}

async function main() {
  const login = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: process.env.SC_TEST_EMAIL, password: process.env.SC_TEST_PW }),
  }).then((r) => r.json());
  token = login.token;
  check('login', !!token);

  // 1. Product with two small documents and a small course setting
  const created = await call('POST', '/admin/products', { name: `Academy Test ${Date.now()} (temp)` });
  const productId = created.data.product?.id;
  const programId = created.data.program?.id;
  console.log(`PRODUCT_ID=${productId}`);
  check('create product', created.status === 201 && !!programId);

  const saved = await call('PUT', `/admin/products/${productId}/settings`, {
    facts: { buyer_summary: 'Tasko is a task board for small agencies.', pricing_rule: 'Tasko costs $6 per user per month; 14-day free trial; no free plan; never offer discounts.', top_competitors: [] },
    course: { target_modules: '1', lessons_per_module: '2 to 3', exclude_paths: [], suggested_outline: ['Tasko for agencies: product, pricing and buyer questions'] },
  });
  check('save settings', saved.status === 200, saved.data.message);

  for (const [name, text] of [['tasko-overview.md', DOC1], ['tasko-questions.md', DOC2]]) {
    const form = new FormData();
    form.append('file', new Blob([text], { type: 'text/markdown' }), name);
    const up = await call('POST', `/admin/products/${productId}/documents`, null, { form });
    check(`upload ${name}`, up.status === 201 || up.status === 200, up.data.message);
  }
  for (let i = 0; i < 40; i += 1) {
    const { data } = await call('GET', `/admin/products/${productId}/documents`);
    if (data.documents?.length === 2 && data.documents.every((d) => d.chunks > 0)) break;
    await sleep(3000);
  }
  const docs = (await call('GET', `/admin/products/${productId}/documents`)).data.documents || [];
  check('documents indexed by the worker', docs.length === 2 && docs.every((d) => d.chunks > 0), docs.map((d) => d.chunks).join(','));

  // 2. Plan before anything: outline
  let st = (await call('GET', `/admin/programs/${programId}/academy`)).data;
  check('plan: outline first', st.plan.stage === 'outline' && st.plan.canRun && st.plan.estimate.total > 0, `$${st.plan.estimate.total}`);
  const stopIdle = await call('POST', `/admin/programs/${programId}/academy/stop`);
  check('stop refused when not running', stopIdle.status === 409);

  // 3. Run 1: outline, then stops at the outline approval
  let r = await call('POST', `/admin/programs/${programId}/academy`);
  check('start run 1', r.status === 202, r.data.message);
  const twice = await call('POST', `/admin/programs/${programId}/academy`);
  check('second start refused while queued/running', twice.status === 409, twice.data.message);
  st = await waitRun(programId);
  check('run 1 done (outline)', st.run.state === 'done' && !!st.run.result?.outline, `${st.run.result?.outline?.modules} modules, ${st.run.result?.outline?.lessons} lessons, $${st.run.cost_usd}`);
  check('plan: waits for outline approval, AI idle', st.plan.stage === 'approve_outline' && !st.plan.canRun && st.plan.waiting.outline > 0);
  const idle = await call('POST', `/admin/programs/${programId}/academy`);
  check('start refused while only approvals wait', idle.status === 409, idle.data.message);

  const ap = await call('POST', `/admin/programs/${programId}/outline/approve`);
  check('approve outline (as reviewer)', ap.status === 200, ap.data.message);

  // 4. Run 2: lessons; ask to stop during the first lesson
  st = (await call('GET', `/admin/programs/${programId}/academy`)).data;
  const lessonCount = st.plan.todo.lessons.length;
  check('plan: lessons to write', st.plan.stage === 'lessons' && lessonCount > 0, `${lessonCount} lessons, $${st.plan.estimate.total}`);
  r = await call('POST', `/admin/programs/${programId}/academy`);
  check('start run 2', r.status === 202, r.data.message);
  let stopSent = false;
  let sawProgress = false;
  st = await waitRun(programId, {
    onTick: async (d) => {
      if (d.run?.state === 'running' && d.run.progress?.phase === 'lessons') {
        sawProgress = sawProgress || !!d.run.progress.current;
        if (!stopSent && lessonCount > 1) {
          stopSent = (await call('POST', `/admin/programs/${programId}/academy/stop`)).status === 200;
        }
      }
    },
  });
  check('live progress seen while running', sawProgress);
  if (lessonCount > 1) {
    check('run 2 stopped on request', st.run.state === 'stopped' && /request/i.test(st.run.stop_reason || ''), `${st.run.result?.lessons?.written} written`);
    check('stopped before writing every lesson', (st.run.result?.lessons?.written || 0) < lessonCount);
    // Run 3: continues with the rest
    r = await call('POST', `/admin/programs/${programId}/academy`);
    check('start run 3 (continue)', r.status === 202, r.data.message);
    st = await waitRun(programId);
  }
  check('lessons run done', st.run.state === 'done', `${st.run.result?.lessons?.written} written, failed ${st.run.result?.lessons?.failed?.length}, $${st.run.cost_usd}`);
  check('plan: lessons wait for approval', st.plan.stage === 'review' && st.plan.waiting.lessons === lessonCount && st.plan.todo.lessons.length === 0, JSON.stringify(st.plan.waiting));

  // Edit one draft lesson by hand: a later build must not rewrite it
  const course = (await call('GET', `/admin/products/${productId}/course`)).data.program;
  const allLessons = course.modules.flatMap((m) => m.lessons);
  const edited = allLessons[0];
  const marker = `${edited.content_md}\n\nReviewer note kept: E2E-${Date.now()}`;
  await call('PATCH', `/admin/lessons/${edited.id}`, { content_md: marker });

  // 5. Approve lessons, publish modules (as reviewer), then run 4: questions
  for (const l of allLessons) await call('POST', `/admin/lessons/${l.id}/approve`);
  st = (await call('GET', `/admin/programs/${programId}/academy`)).data;
  check('plan: modules ready to publish', st.plan.waiting.publish.length === course.modules.length && !st.plan.canRun);
  for (const m of course.modules) {
    const p = await call('POST', `/admin/modules/${m.id}/publish`);
    check(`publish module ${m.sort_order}`, p.status === 200, p.data.message);
  }
  st = (await call('GET', `/admin/programs/${programId}/academy`)).data;
  check('plan: questions next', st.plan.stage === 'questions' && st.plan.todo.pools.length === allLessons.length, `${st.plan.todo.pools.length} lessons, $${st.plan.estimate.total}`);
  r = await call('POST', `/admin/programs/${programId}/academy`);
  check('start run 4', r.status === 202, r.data.message);
  st = await waitRun(programId);
  const q = st.run.result?.questions || {};
  check('questions run done', st.run.state === 'done' && q.written > 0, `${q.lessons} lessons: ${q.written} written, ${q.checked} checked, ${q.flagged} flagged, failed ${q.failed?.length}, $${st.run.cost_usd}`);
  check('plan: questions wait for approval', st.plan.stage === 'review' && st.plan.waiting.questions > 0 && !st.plan.canRun, JSON.stringify(st.plan.waiting));
  const after = (await call('GET', `/admin/products/${productId}/course`)).data.program.modules.flatMap((m) => m.lessons).find((l) => l.id === edited.id);
  check("reviewer's edited lesson kept", after.content_md === marker);

  // Nothing approved by the build itself
  const qs = (await call('GET', `/admin/modules/${course.modules[0].id}/questions`)).data;
  check('no question approved by the build', !qs.counts?.verified, JSON.stringify(qs.counts));

  const failed = results.filter((x) => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
}

main().catch((err) => {
  console.error('ERROR', err);
  process.exitCode = 1;
});
