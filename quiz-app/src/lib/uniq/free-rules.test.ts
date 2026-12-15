import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FREE_PLAN_DEFAULT, boughtFrom, clampFreePlan, freeWeekMax, uniqPlan } from './access';

test('free plan defaults keep the launch plan', () => {
  assert.deepEqual(FREE_PLAN_DEFAULT, { perWeek: 1, versions: 2, friendBonus: 1, friendCap: 4, requireChannel: true });
  assert.equal(freeWeekMax(FREE_PLAN_DEFAULT), 5);
  assert.deepEqual(uniqPlan('free', 3, undefined, FREE_PLAN_DEFAULT), { w: 4, v: 2 });
});

test('free plan settings change the signed plan', () => {
  const f = { perWeek: 2, versions: 3, friendBonus: 2, friendCap: 3, requireChannel: false };
  assert.deepEqual(uniqPlan('free', 0, undefined, f), { w: 2, v: 3 });
  assert.deepEqual(uniqPlan('free', 9, undefined, f), { w: 8, v: 3 });
  assert.deepEqual(uniqPlan('free', 5, undefined, { ...f, friendBonus: 0 }), { w: 2, v: 3 });
});

test('clampFreePlan: ranges, defaults for missing, w never 0', () => {
  assert.deepEqual(clampFreePlan({ perWeek: 0, versions: 9, friendBonus: -1, friendCap: 99 }), { perWeek: 1, versions: 5, friendBonus: 0, friendCap: 10, requireChannel: true });
  assert.deepEqual(clampFreePlan(null), FREE_PLAN_DEFAULT);
  assert.deepEqual(clampFreePlan({ requireChannel: false, by: 'danya' } as never), { ...FREE_PLAN_DEFAULT, requireChannel: false });
  assert.ok(uniqPlan('free', 0, undefined, { perWeek: 0 } as never).w >= 1);
});

test('boughtFrom: facts for the offer on the uniq page', () => {
  assert.deepEqual(boughtFrom({}), { uroven: 0, potok: false, r360: false });
  assert.deepEqual(boughtFrom({ uroven: 1, potok: 1 }), { uroven: 1, potok: true, r360: false });
  assert.deepEqual(boughtFrom({ bron360: 1 }), { uroven: 0, potok: false, r360: true });
});
