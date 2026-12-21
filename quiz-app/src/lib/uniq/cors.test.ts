import { test } from 'node:test';
import assert from 'node:assert/strict';
import { uniqCorsHeaders, uniqPreflight, UNIQ_PAGE_ORIGIN } from './cors';

test('CORS only for the uniq page origin', () => {
  assert.deepEqual(uniqCorsHeaders('https://evil.example'), {});
  assert.deepEqual(uniqCorsHeaders(null), {});
  const h = uniqCorsHeaders(UNIQ_PAGE_ORIGIN);
  assert.equal(h['Access-Control-Allow-Origin'], UNIQ_PAGE_ORIGIN);
  assert.match(h['Access-Control-Allow-Headers'], /x-tg-init-data/);
  assert.match(h['Access-Control-Allow-Headers'], /authorization/);
  const pre = uniqPreflight(UNIQ_PAGE_ORIGIN, 'POST, OPTIONS');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'POST, OPTIONS');
});
