// Waits for Vercel to finish the preview of a commit and prints its branch alias for the smoke.
//   node wait-preview.mjs <sha> <branch>   (GH_TOKEN, GITHUB_REPOSITORY, GITHUB_OUTPUT from Actions)
import { appendFileSync } from 'node:fs';

const [sha, branch] = process.argv.slice(2);
const repo = process.env.GITHUB_REPOSITORY;
const headers = { authorization: `Bearer ${process.env.GH_TOKEN}`, accept: 'application/vnd.github+json' };
const slug = branch.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const url = `https://quizapp-git-${slug}-sasha-toyzs-projects.vercel.app`;

const until = Date.now() + 15 * 60_000;
for (;;) {
  const r = await fetch(`https://api.github.com/repos/${repo}/commits/${sha}/statuses?per_page=50`, { headers });
  const all = r.ok ? await r.json() : [];
  const last = all.find((s) => s.context === 'Vercel');        // newest first
  if (last?.state === 'success') break;
  if (last && ['failure', 'error'].includes(last.state)) { console.error('Vercel не собрал превью:', last.target_url); process.exit(1); }
  if (Date.now() > until) { console.error('превью не дождались за 15 минут'); process.exit(1); }
  await new Promise((res) => setTimeout(res, 15_000));
}
// the alias can lag the status for a few seconds
await new Promise((res) => setTimeout(res, 20_000));
console.log('превью', url);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `url=${url}\n`);
