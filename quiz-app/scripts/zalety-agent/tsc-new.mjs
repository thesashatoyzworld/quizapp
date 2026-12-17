// The project has old type errors outside the app, so the fence fails only on errors a change brings:
//   node tsc-new.mjs base.txt head.txt   (outputs of `tsc --noEmit` on master and on the change)
import { readFileSync } from 'node:fs';

const norm = (file) => {
  const out = new Map();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^(\S+?)\(\d+,\d+\): error (TS\d+): (.*)$/);
    if (!m) continue;
    const k = `${m[1]} ${m[2]} ${m[3]}`;           // without the position: lines move
    out.set(k, (out.get(k) ?? 0) + 1);
  }
  return out;
};
const [base, head] = process.argv.slice(2).map(norm);
const fresh = [...head].filter(([k, n]) => n > (base.get(k) ?? 0)).map(([k]) => k);
if (fresh.length) { console.error('новые ошибки типов:\n' + fresh.join('\n')); process.exit(1); }
console.log('новых ошибок типов нет');
