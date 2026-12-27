// Smoke of a «Залёты ниши» preview before the agent's change merges itself.
//   BASE=https://…vercel.app STUDIO_KEY=… node scripts/zalety-agent/smoke.mjs
// 1) the page answers, 2) the API asks for a login instead of failing, 3) real people (12 random ones with a
// niche) get their week of hits from the preview's code and data, 4) the page runs in a browser without errors.
const BASE = (process.env.BASE ?? '').replace(/\/$/, '');
const KEY = process.env.STUDIO_KEY ?? '';
if (!BASE || !KEY) { console.error('нужны BASE и STUDIO_KEY'); process.exit(1); }
const problems = [];

const page = await fetch(`${BASE}/zalety`);
const html = await page.text();
if (page.status !== 200 || !html.includes('<script')) problems.push(`/zalety ответил ${page.status}`);

const api = await fetch(`${BASE}/api/cabinet/zalety`);
if (api.status !== 401) problems.push(`/api/cabinet/zalety без входа ответил ${api.status}, ждали 401`);

const check = await fetch(`${BASE}/api/zalety-agent/check?n=12`, { headers: { authorization: `Bearer ${KEY}` } });
const data = await check.json().catch(() => null);
if (!data?.ok) problems.push(`проверка на людях: ${check.status} ${JSON.stringify(data?.problems ?? data).slice(0, 600)}`);
else console.log(`люди: ${data.checked.length} проверено, неделя ${data.week}, ниш ${data.niches}`);

try {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const tab = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.goto(`${BASE}/zalety`, { waitUntil: 'networkidle', timeout: 60_000 });
  await tab.waitForTimeout(3000);
  if (errors.length) problems.push('ошибки на странице: ' + errors.join(' | ').slice(0, 600));
  await browser.close();
} catch (e) {
  problems.push('браузер не прогнался: ' + String(e?.message ?? e).slice(0, 300));
}

if (problems.length) { console.error('НЕ ПРОШЛО:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('превью в порядке');
