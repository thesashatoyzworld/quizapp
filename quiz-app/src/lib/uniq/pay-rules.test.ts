import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { parseUniqOrderId, isUniqOrderId, uniqRelay } from './pay-rules';
import { tgFromOrderId } from '../order-id';

test('order id built by the uniq server (pay.js prodamusLink): plan and Telegram id', () => {
  const id = `uniq_month_837634819_${(1765780000000).toString(36)}`;
  assert.deepEqual(parseUniqOrderId(id), { plan: 'month', uid: '837634819' });
  assert.equal(isUniqOrderId(id), true);
  assert.equal(tgFromOrderId(id), 837634819);
  assert.deepEqual(parseUniqOrderId('uniq_year2_123456_abc'), { plan: 'year2', uid: '123456' });
  for (const bad of ['uniq_', 'uniq_month', 'uniq_month_12_x', 'uniq_Month_123456_x', 'uniq_month_123456_', 'uniq_a_b_123456_x']) {
    assert.equal(parseUniqOrderId(bad), null, bad);
  }
});

test('routing: other order prefixes are never taken for the uniqualizer', () => {
  for (const other of [
    'uroven_t2_123456789', 'uroven_t1_web_abc', 'potok_sprosa_38145714', 'potok_sprosa_web_x1',
    'mkdengi_511780922', 'deal_mtr31ighuqj2_700694308_6d5xd5', 'bron360_123456_x', 'conn_123_premium_r',
    'sync_mk_1700000000000', '123456_result', '49564018', '',
  ]) {
    assert.equal(isUniqOrderId(other), false, other);
    assert.equal(parseUniqOrderId(other), null, other);
  }
  assert.equal(isUniqOrderId(undefined), false);
});

test('relay to the uniq server: {uid, rub, ref, plan} signed HMAC with UNIQ_SECRET (what pay.js checks)', () => {
  const { raw, signature } = uniqRelay({ uid: '901', rub: 490, ref: 'uniq_month_901_abc', plan: 'month' }, 'test-secret');
  assert.deepEqual(JSON.parse(raw), { uid: '901', rub: 490, ref: 'uniq_month_901_abc', plan: 'month' });
  assert.equal(signature, createHmac('sha256', 'test-secret').update(raw).digest('hex'));
  assert.throws(() => uniqRelay({ uid: '1', rub: 1, ref: 'x', plan: 'month' }, ''));
});
