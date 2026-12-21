// Hourly (.github/workflows/zalety-agent-rollback.yml): every agent change merged 2-26 hours ago and not
// judged yet gets a verdict from production; a bad one is reverted straight on master and Sasha is told.
// Verdicts are PR labels: za-ok / za-reverted / za-stuck. Reverts themselves (za/revert-…) are not judged.
//   GH_TOKEN, GITHUB_REPOSITORY, STUDIO_KEY;  PROD=https://world.thesashatoyz.com
import { execFileSync } from 'node:child_process';
import { outside } from './zone.mjs';

const PROD = process.env.PROD ?? 'https://world.thesashatoyz.com';
const KEY = process.env.STUDIO_KEY;
const repo = process.env.GITHUB_REPOSITORY;
const FORCE = Number(process.env.FORCE_BAD) || 0;   // manual test of the revert: this PR counts as bad
// with stdio 'inherit' execFileSync returns null: that is a pass, not a failure (17.12 a passed smoke read as failed)
const sh = (cmd, args, opts = {}) => String(execFileSync(cmd, args, { encoding: 'utf8', ...opts }) ?? '').trim();
const gh = (...args) => sh('gh', args);
const api = (body) => fetch(`${PROD}/api/zalety-agent/verdict`, {
  method: 'POST', headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then((r) => r.json());

for (const l of ['za-ok', 'za-reverted', 'za-stuck']) { try { gh('label', 'create', l, '-R', repo, '--force'); } catch { /* exists */ } }

const prs = JSON.parse(gh('pr', 'list', '-R', repo, '--state', 'merged', '--limit', '30',
  '--json', 'number,title,headRefName,mergedAt,mergeCommit,labels,url'));
const now = Date.now();
const due = prs.filter((p) => p.number === FORCE || (p.headRefName.startsWith('za/') && !p.headRefName.startsWith('za/revert-')
  && !p.labels.some((l) => l.name.startsWith('za-'))
  && now - Date.parse(p.mergedAt) >= 2 * 3600e3 && now - Date.parse(p.mergedAt) <= 26 * 3600e3));
if (!due.length) { console.log('нечего проверять'); process.exit(0); }

// the live app on real people, once per run
let smokeOk = true;
try {
  sh('node', ['scripts/zalety-agent/smoke.mjs'], { env: { ...process.env, BASE: PROD }, stdio: 'inherit' });
} catch { smokeOk = false; }

for (const p of due.sort((a, b) => Date.parse(b.mergedAt) - Date.parse(a.mergedAt))) {
  const v = await api({ from: p.mergedAt, hours: 2 });
  const reasons = [...(v.reasons ?? []), ...(smokeOk ? [] : ['проверка прода на людях или в браузере не прошла']),
    ...(p.number === FORCE ? ['проверка отката вручную'] : [])];
  console.log(`#${p.number} ${p.title}: ${reasons.length ? reasons.join('; ') : 'в норме'}`, JSON.stringify(v.now ?? {}));
  if (!reasons.length) { gh('pr', 'edit', String(p.number), '-R', repo, '--add-label', 'za-ok'); continue; }

  const sha = p.mergeCommit?.oid;
  let label = 'za-stuck';
  try {
    sh('git', ['fetch', 'origin', 'master']);
    sh('git', ['checkout', '-B', 'master', 'origin/master']);
    const files = sh('git', ['show', '--name-only', '--format=', sha]).split('\n').filter(Boolean).map((f) => f);
    if (outside(files).length) throw new Error('правка вне зоны, сам не откатываю');
    sh('git', ['revert', '--no-edit', sha]);
    sh('git', ['commit', '--amend', '-m', `Залёты: откат #${p.number} (агент, ${reasons.join('; ').slice(0, 200)})`]);
    sh('git', ['push', 'origin', 'HEAD:master']);
    label = 'za-reverted';
  } catch (e) {
    try { sh('git', ['revert', '--abort']); } catch { /* nothing to abort */ }
    reasons.push(`откат не прошёл: ${String(e.message).slice(0, 160)}`);
  }
  gh('pr', 'edit', String(p.number), '-R', repo, '--add-label', label);
  await api({ notify: label === 'za-reverted' ? 'reverted' : 'stuck', pr: p.number, title: p.title, reasons, url: p.url });
  smokeOk = true;   // one bad change explains the failed smoke; older ones are judged on their own numbers
}
