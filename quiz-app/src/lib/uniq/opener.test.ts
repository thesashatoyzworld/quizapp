import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b64uJson, buildOpenerUrl, forwardHash } from './opener';

const ctx = { free: true, plan: { w: 1, v: 2 }, ref: null, offer: '360', max: 2, name: 'Саша', src: null, cta: null, seller: 'danya' };

test('ctx is base64url UTF-8 JSON', () => {
  const s = b64uJson(ctx);
  assert.doesNotMatch(s, /[+/=]/);
  assert.deepEqual(JSON.parse(Buffer.from(s, 'base64url').toString('utf8')), ctx);
});

test('hash forwarding keeps tgWebApp params and drops stale t/ctx', () => {
  const url = buildOpenerUrl('a.b', ctx, '#tgWebAppData=x%3D1&tgWebAppVersion=8.0&t=old');
  assert.ok(url.startsWith('https://uniq.thesashatoyz.com/#t=a.b&ctx='));
  const p = new URLSearchParams(url.split('#')[1]);
  assert.equal(p.get('t'), 'a.b');
  assert.equal(p.getAll('t').length, 1);
  assert.equal(p.get('tgWebAppData'), 'x=1');
  assert.equal(p.get('tgWebAppVersion'), '8.0');
  assert.deepEqual(JSON.parse(Buffer.from(p.get('ctx')!, 'base64url').toString('utf8')).name, 'Саша');
});

test('launch params rebuilt from the WebApp when the hash lost them', () => {
  const rest = new URLSearchParams(forwardHash('', { initData: 'user=%7B%7D&hash=1', version: '7.0', platform: 'ios' }));
  assert.equal(rest.get('tgWebAppData'), 'user=%7B%7D&hash=1');
  assert.equal(rest.get('tgWebAppPlatform'), 'ios');
  assert.equal(forwardHash('', null), '');
  assert.equal(buildOpenerUrl('t', ctx, '').split('&').length, 2);
});
