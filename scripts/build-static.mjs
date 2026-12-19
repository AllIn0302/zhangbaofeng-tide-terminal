#!/usr/bin/env node
/**
 * 云端静态版构建：生成 GitHub Pages 用的 public 副本和最新快照。
 * 由 .github/workflows/deploy.yml 在 GitHub Actions 中每 5 分钟调用。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadConceptCache,
  loadInitialSnapshot,
  refreshSnapshot,
} from '../server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'public');
const out = path.join(root, 'docs');

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(source, out, { recursive: true });

const htmlPath = path.join(out, 'index.html');
let html = fs.readFileSync(htmlPath, 'utf8');
html = html.replace('<meta name="tide-static" content="false" />', '<meta name="tide-static" content="true" />');
fs.writeFileSync(htmlPath, html);

await loadConceptCache();
await loadInitialSnapshot();
const snapshot = await refreshSnapshot(true);
if (!snapshot?.meta?.latestTradeDate) throw new Error('快照为空：无法确定最新交易日');
if (!snapshot.zt?.length) throw new Error('快照里没有涨停池数据');

const dataDir = path.join(out, 'data');
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(path.join(dataDir, 'bootstrap.json'), JSON.stringify({ ok: true, data: snapshot }), 'utf8');
fs.writeFileSync(path.join(out, '.nojekyll'), '', 'utf8');

console.log(JSON.stringify({
  builtAt: new Date().toISOString(),
  latestTradeDate: snapshot.meta.latestTradeDate,
  generatedAt: snapshot.meta.generatedAt,
  zt: snapshot.zt.length,
  zb: snapshot.zb?.length || 0,
  dt: snapshot.dt?.length || 0,
  lists: (snapshot.hot?.lists || []).map((x) => `${x.name}:${x.items?.length || 0}`),
  bytes: fs.statSync(path.join(dataDir, 'bootstrap.json')).size,
}, null, 2));
