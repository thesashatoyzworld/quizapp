// Fence for the «Залёты ниши» agent. 17.12.2026 Sasha gave it full autonomy inside the app only:
// a pull request from a za/ branch merges itself when every changed file is inside ZONE and the
// preview passes (.github/workflows/zalety-agent.yml). This file, the workflow and the checks live
// outside ZONE on purpose: the agent cannot loosen its own fence.
//
//   git diff --name-only origin/master...HEAD | node quiz-app/scripts/zalety-agent/zone.mjs
import { pathToFileURL } from 'node:url';

export const ZONE = [
  'quiz-app/src/app/zalety/',
  'quiz-app/src/lib/zalety/',
  'quiz-app/src/app/api/cabinet/zalety/',
];

/** Changed files the agent may not touch. */
export function outside(files) {
  return files.filter((f) => f && !ZONE.some((z) => f.startsWith(z)));
}

/** The preview alias is built from the branch name; Vercel shortens long ones, so keep them short. */
export function branchProblem(branch) {
  if (!/^za\/[a-z0-9-]{1,20}$/.test(branch)) return 'ветка агента: za/ и до 20 символов a-z0-9-';
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const input = await new Promise((res) => { let s = ''; process.stdin.on('data', (d) => (s += d)); process.stdin.on('end', () => res(s)); });
  const files = input.split('\n').map((s) => s.trim()).filter(Boolean);
  const bad = outside(files);
  const branch = process.env.BRANCH ?? '';
  const bp = branch ? branchProblem(branch) : null;
  if (!files.length) { console.error('пустая правка'); process.exit(1); }
  if (bp) { console.error(bp); process.exit(1); }
  if (bad.length) { console.error('вне зоны агента:\n' + bad.join('\n')); process.exit(1); }
  console.log(`в зоне: ${files.length} файл(ов)`);
}
