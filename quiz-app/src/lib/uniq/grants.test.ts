import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickActive, nextUntil, summarize, DAY_MS, type GrantEvent } from './grant-rules';
import { uniqPlan, clampPaidPlan } from './access';
import { signUniqAdminToken, verifyUniqToken } from './token';

const NOW = 1_800_000_000_000;
const g = (at: string, untilMs: number, rub = 490, uid = 7): GrantEvent => ({ type: 'uniq_grant', at, meta: { uid, untilMs, days: 30, rub, by: 'danya' } });
const r = (at: string, uid = 7): GrantEvent => ({ type: 'uniq_revoke', at, meta: { uid, by: 'danya' } });

test('active grant: latest unexpired, revoke after it cancels', () => {
  assert.equal(pickActive([], NOW), null);
  assert.equal(pickActive([g('2026-12-01 10:00:00', NOW - 1)], NOW), null);
  assert.equal(pickActive([g('2026-12-01 10:00:00', NOW + DAY_MS)], NOW)?.untilMs, NOW + DAY_MS);
  assert.equal(pickActive([g('2026-12-01 10:00:00', NOW + DAY_MS), r('2026-12-02 10:00:00')], NOW), null);
  // grant after a revoke is active again
  assert.ok(pickActive([g('2026-12-01 10:00:00', NOW + DAY_MS), r('2026-12-02 10:00:00'), g('2026-12-03 10:00:00', NOW + 2 * DAY_MS)], NOW));
  // latest unexpired grant wins even if the newest grant has already expired
  assert.equal(pickActive([g('2026-12-01 10:00:00', NOW + DAY_MS), g('2026-12-03 10:00:00', NOW - 5)], NOW)?.untilMs, NOW + DAY_MS);
});

test('next grant extends the current one', () => {
  assert.equal(nextUntil(null, 30, NOW), NOW + 30 * DAY_MS);
  const cur = pickActive([g('2026-12-01 10:00:00', NOW + 5 * DAY_MS)], NOW);
  assert.equal(nextUntil(cur, 30, NOW), NOW + 35 * DAY_MS);
});

test('paid list summary', () => {
  const rows = summarize([
    { ...g('2026-12-01 10:00:00', NOW + DAY_MS, 490, 1), uid: 1 },
    { ...g('2026-11-01 10:00:00', NOW - DAY_MS, 490, 1), uid: 1 },
    { ...g('2026-12-02 10:00:00', NOW + DAY_MS, 490, 2), uid: 2 },
    { ...r('2026-12-03 10:00:00', 2), uid: 2 },
  ], NOW);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((x) => [x.uid, x.active, x.revoked, x.rubTotal, x.grants]), [[2, false, true, 490, 1], [1, true, false, 980, 2]]);
});

test('plans per contract', () => {
  assert.deepEqual(uniqPlan('course'), { w: 0, v: 5, p: 1 });
  assert.deepEqual(uniqPlan('grant', 0, { d: 3, v: 4 }), { w: 0, v: 4, d: 3, p: 1 });
  assert.deepEqual(uniqPlan('free', 2), { w: 3, v: 2 });
  assert.deepEqual(clampPaidPlan({ d: 0, v: 9 }), { d: 1, v: 5 });
  assert.deepEqual(clampPaidPlan({ d: 50, v: 0 }), { d: 20, v: 1 });
  assert.deepEqual(clampPaidPlan({ d: 'x' as never }), { d: 5, v: 5 });
  assert.deepEqual(clampPaidPlan(null), { d: 5, v: 5 });
});

test('admin token', () => {
  const t = signUniqAdminToken('s', 1000);
  const d = verifyUniqToken(t, 's', 1001);
  assert.equal(d?.uid, 'mcp');
  assert.equal(d?.adm, 1);
  assert.equal(verifyUniqToken(t, 's', 1000 + 301), null);
});
