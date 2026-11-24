import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { normalizeBank } from '../public/modules/quiz/quiz-store.js';
import katex from 'katex';

const base = fileURLToPath(new URL('../public/modules/quiz/assets/', import.meta.url));
const files = [['kaoyan-math1.json', 'kaoyan-math1'], ['kaoyan-math2.json', 'kaoyan-math2'], ['kaoyan-english.json', 'kaoyan-english'], ['cet-english.json', 'cet-english']];
let totalErr = 0, totalMath = 0, totalDrop = 0;
const re = /\$\$([\s\S]+?)\$\$|\\\(([\s\S]+?)\\\)/g;

for (const [file, id] of files) {
  const raw = JSON.parse(readFileSync(base + file, 'utf8'));
  const { questions, errors } = normalizeBank(raw, id, raw.name);
  const singles = questions.filter(q => q.kind === 'single');
  const dropped = raw.questions.length - questions.length;
  totalDrop += dropped;
  console.log(file, 'in', raw.questions.length, 'out', questions.length, 'normErrors', errors.length, 'single', singles.length, 'subj', questions.filter(q => q.kind === 'subjective').length);
  if (errors.length) console.log('  norm errors:', errors.slice(0, 5));
  let mErr = 0, mCount = 0;
  for (const q of questions) {
    const texts = [q.stem, q.explanation, q.answer, ...(q.answers || []), ...(q.options || []).map(o => typeof o === 'string' ? o : o.text)].filter(t => typeof t === 'string');
    for (const t of texts) {
      for (const m of t.matchAll(re)) {
        const tex = m[1] ?? m[2];
        mCount++;
        try { katex.renderToString(tex, { throwOnError: true, displayMode: !!m[1], strict: 'ignore' }); }
        catch (e) { mErr++; console.log('  KATEX FAIL', id, '#' + q.no, ':', tex.slice(0, 80), '->', e.message.slice(0, 110)); }
      }
    }
    // leftover unsupported delimiters / commands
    for (const t of texts) {
      if (/\\textcircled|\\pmb|\\operatorname\*|\\oiint|\\\[|\\\]/.test(t)) console.log('  SUSPECT CMD', id, '#' + q.no);
    }
  }
  console.log('  math snippets', mCount, 'katex errors', mErr);
  totalErr += mErr; totalMath += mCount;
}
console.log('TOTAL math', totalMath, 'katexErrors', totalErr, 'droppedQuestions', totalDrop);
process.exit(totalErr || totalDrop ? 1 : 0);