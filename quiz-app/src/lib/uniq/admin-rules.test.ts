import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canUseUniqTools, ddmm, formatStats, grantBlocked, parseUserRef, replyBlocked, revenue, splitRevenue, REPLY_MAX_PER_DAY } from './admin-rules';

test('only Studio actors use uniq tools', () => {
  assert.equal(canUseUniqTools('danya'), true);
  assert.equal(canUseUniqTools('sasha'), true);
  assert.equal(canUseUniqTools('guest'), false);
  assert.equal(canUseUniqTools(null), false);
});

test('user refs', () => {
  assert.deepEqual(parseUserRef('788334680'), { id: 788334680 });
  assert.deepEqual(parseUserRef(' @Some_user '), { username: 'Some_user' });
  assert.deepEqual(parseUserRef('some_user'), { username: 'some_user' });
  assert.equal(parseUserRef('12'), null);
  assert.equal(parseUserRef('@a b'), null);
  assert.equal(parseUserRef(''), null);
});

test('reply rules: contact or grant, 5 a day, text bounds', () => {
  const ok = { contact: true, grant: false, repliesToday: 0, text: 'привет' };
  assert.equal(replyBlocked(ok), null);
  assert.equal(replyBlocked({ ...ok, contact: false, grant: true }), null);
  assert.match(replyBlocked({ ...ok, contact: false })!, /писать первым нельзя/);
  assert.equal(replyBlocked({ ...ok, repliesToday: REPLY_MAX_PER_DAY - 1 }), null);
  assert.match(replyBlocked({ ...ok, repliesToday: REPLY_MAX_PER_DAY })!, /лимит/);
  assert.match(replyBlocked({ ...ok, text: '   ' })!, /пустой/);
  assert.match(replyBlocked({ ...ok, text: 'x'.repeat(3001) })!, /длиннее/);
});

test('grant bounds', () => {
  assert.equal(grantBlocked(30, 490), null);
  assert.equal(grantBlocked(1, 0), null);
  assert.ok(grantBlocked(0, 490));
  assert.ok(grantBlocked(367, 490));
  assert.ok(grantBlocked(1.5, 490));
  assert.ok(grantBlocked(30, -1));
  assert.ok(grantBlocked(30, 100_001));
});

test('revenue split 50/50', () => {
  assert.deepEqual(splitRevenue(490), { danya: 245, sasha: 245 });
  assert.deepEqual(splitRevenue(491), { danya: 246, sasha: 245 });
  const r = revenue([{ at: '2026-12-01 10:00:00', rub: 490 }, { at: '2026-11-30 23:00:00', rub: 490 }], '2026-12');
  assert.equal(r.total, 980);
  assert.equal(r.thisMonth, 490);
  assert.deepEqual(r.monthSplit, { danya: 245, sasha: 245 });
});

test('dates and stats text', () => {
  assert.equal(ddmm(Date.UTC(2026, 11, 31, 22, 0)), '01.01');
  assert.equal(ddmm(Date.UTC(2026, 0, 5, 12, 0), true), '05.01.2026');
  const t = formatStats({ queue: { length: 2, running: true }, days: [{ date: '2026-12-14', jobs: 50, users: 40, versions: 120, procSec: 3600, maxWaitSec: 30, rejects: { week: 3, big: 0 }, free: { opened: 100, subscribed: 60, uploaded: 30, downloaded: 25 } }] });
  assert.match(t, /в очереди 2/);
  assert.match(t, /2026-12-14: роликов 50/);
  assert.match(t, /отказы: week 3/);
  assert.doesNotMatch(t, /big/);
  assert.match(formatStats({}), /За 0 дн/);
});
