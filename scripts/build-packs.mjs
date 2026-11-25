#!/usr/bin/env node
// build-packs.mjs — 自有服务器资源包构建器（零 npm 依赖，Node ≥ 22）
// 用法：node scripts/build-packs.mjs --quiz ./my-quizzes --vocab ./my-vocab --kb ./my-kb --out ./dist-packs
// 产出：packs-manifest.json（轻量目录）+ packs/<id>.json（独立包）+ search-index.json（BM25 倒排索引）
// 支持三类资源包：quiz（题库）/ vocab（词书）/ kb（知识库）。
import fs from 'node:fs/promises';
import path from 'node:path';

function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const quizDir = argOf('quiz', '');
const vocabDir = argOf('vocab', '');
const kbDir = argOf('kb', '');
const outDir = path.resolve(argOf('out', './dist-packs'));

if (!quizDir && !vocabDir && !kbDir) {
  process.stderr.write('用法：node scripts/build-packs.mjs --quiz <题库目录> --vocab <词书目录> --kb <知识库目录> --out <输出目录>\n');
  process.exit(1);
}

const slug = name => String(name).toLowerCase().replace(/\.json$|\.md$|\.txt$/i, '').replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '') || 'pack';

function tokenize(text) {
  const tokens = (String(text).toLowerCase().match(/[a-z0-9]+/g) || []);
  const cjkRuns = String(text).match(/[一-鿿]+/g) || [];
  for (const run of cjkRuns) {
    if (run.length === 1) tokens.push(run);
    for (let i = 0; i < run.length - 1; i++) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

function chunkText(text, max = 1200) {
  const paras = String(text).replace(/\r\n?/g, '\n')
    .split(/\n[^\S\n]*\n(?:[^\S\n]*\n)*/).map(t => t.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  for (const p of paras) {
    if (buf && buf.length + p.length > max) { chunks.push(buf); buf = ''; }
    buf = buf ? buf + '\n\n' + p : p;
    while (buf.length > max * 2) { chunks.push(buf.slice(0, max)); buf = buf.slice(max); }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

async function listFiles(dir, exts) {
  if (!dir) return [];
  const entries = await fs.readdir(path.resolve(dir), { withFileTypes: true });
  return entries.filter(e => e.isFile() && exts.some(ext => e.name.toLowerCase().endsWith(ext))).map(e => e.name).sort();
}

const packs = [];
const searchIndex = {};
await fs.mkdir(path.join(outDir, 'packs'), { recursive: true });

for (const file of await listFiles(quizDir, ['.json'])) {
  const raw = JSON.parse(await fs.readFile(path.resolve(quizDir, file), 'utf8'));
  const questions = Array.isArray(raw) ? raw : raw?.questions || raw?.items || raw?.data;
  if (!Array.isArray(questions) || !questions.length) {
    process.stderr.write(`[build-packs] 跳过 ${file}：不是题目数组或 {questions:[...]}。\n`);
    continue;
  }
  const id = slug(file);
  const name = String((!Array.isArray(raw) && (raw.name || raw.title)) || file.replace(/\.json$/i, ''));
  const dest = path.join(outDir, 'packs', id + '.json');
  await fs.writeFile(dest, JSON.stringify(raw));
  packs.push({ id, kind: 'quiz', name, file: id + '.json', count: questions.length, sizeBytes: (await fs.stat(dest)).size, desc: `${questions.length} 题` });
}

for (const file of await listFiles(vocabDir, ['.json'])) {
  const raw = JSON.parse(await fs.readFile(path.resolve(vocabDir, file), 'utf8'));
  const words = Array.isArray(raw) ? raw : raw?.words || raw?.entries || raw?.data;
  if (!Array.isArray(words) || !words.length || !words.some(w => w && typeof w.word === 'string' && w.word.trim())) {
    process.stderr.write(`[build-packs] 跳过 ${file}：不是词条数组或 {words:[{word,...}]}。\n`);
    continue;
  }
  const id = slug(file);
  const name = String((!Array.isArray(raw) && (raw.name || raw.title)) || file.replace(/\.json$/i, ''));
  const dest = path.join(outDir, 'packs', 'vocab-' + id + '.json');
  await fs.writeFile(dest, JSON.stringify(raw));
  packs.push({ id, kind: 'vocab', name, file: 'vocab-' + id + '.json', count: words.length, sizeBytes: (await fs.stat(dest)).size, desc: `${words.length} 词` });
}

for (const file of await listFiles(kbDir, ['.md', '.txt'])) {
  const text = await fs.readFile(path.resolve(kbDir, file), 'utf8');
  const id = slug(file);
  const parts = chunkText(text);
  if (!parts.length) {
    process.stderr.write(`[build-packs] 跳过 ${file}：没有正文内容。\n`);
    continue;
  }
  const chunks = parts.map((t, i) => ({ id: `${id}-${i}`, title: file, text: t, source: file, loc: `第 ${i + 1} 段` }));
  const dest = path.join(outDir, 'packs', 'kb-' + id + '.json');
  await fs.writeFile(dest, JSON.stringify({ id, name: file, chunks }));
  packs.push({ id, kind: 'kb', name: file, file: 'kb-' + id + '.json', chunkCount: chunks.length, sizeBytes: (await fs.stat(dest)).size });

  const docs = chunks.map(c => {
    const tokens = tokenize(c.text);
    const tf = {};
    for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
    return { id: c.id, len: tokens.length, tf };
  });
  const df = {};
  for (const d of docs) for (const t of Object.keys(d.tf)) df[t] = (df[t] || 0) + 1;
  searchIndex[id] = { avgdl: docs.reduce((s, d) => s + d.len, 0) / (docs.length || 1), df, docs };
}

const manifest = { app: 'esh-packs', version: 1, generatedAt: new Date().toISOString(), packs };
await fs.writeFile(path.join(outDir, 'packs-manifest.json'), JSON.stringify(manifest, null, 2));
await fs.writeFile(path.join(outDir, 'search-index.json'), JSON.stringify(searchIndex));
process.stderr.write(`[build-packs] ✓ ${packs.length} 个包 → ${outDir}（packs-manifest.json / packs/ / search-index.json）\n`);