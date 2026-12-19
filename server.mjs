#!/usr/bin/env node
/**
 * Zhang Baofeng · 短线情绪终端
 * 本地数据服务：多源抓取、标准化、缓存与降级。
 * 仅依赖 Node.js 内置模块。建议 Node.js 20+。
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const SNAPSHOT_FILE = path.join(DATA_DIR, 'snapshot.json');
const CONCEPT_CACHE_FILE = path.join(DATA_DIR, 'concept-cache.json');
const PORT = Number(process.env.PORT || 4780);
// 默认监听所有网卡，手机连接同一 Wi-Fi 后可直接访问；只想本机访问可设 HOST=127.0.0.1。
const HOST = process.env.HOST || '0.0.0.0';
const IS_CLOUD = Boolean(process.env.RENDER) || Boolean(process.env.RENDER_EXTERNAL_URL);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EASTMONEY_UT = '7eea3edcaed734bea9cbfc24409ed989';
const TTL_LIVE_MS = 15000;
const TTL_IDLE_MS = 300000;
// 历史日期的池子不会变化；保持几分钟缓存，避免 10 日统计每分钟都重复抓上游。
const POOL_CACHE_MS = 5 * 60 * 1000;
const CONCEPT_TTL_MS = 10 * 60 * 1000;
const CONCEPT_CONCURRENCY = 6;
const TEN_DAY_CACHE_MS = 5 * 60 * 1000;
const TENCENT_RANK_URL = 'https://proxy.finance.qq.com/cgi/cgi-bin/rank/hs/getBoardRankList';

const INDEX_DEFS = [
  { secid: '1.000001', code: '000001', symbol: 'SH000001', name: '上证指数', short: '上证' },
  { secid: '0.399001', code: '399001', symbol: 'SZ399001', name: '深证成指', short: '深证' },
  { secid: '0.399006', code: '399006', symbol: 'SZ399006', name: '创业板指', short: '创业板' },
  { secid: '1.000688', code: '000688', symbol: 'SH000688', name: '科创50', short: '科创50' },
  { secid: '0.899050', code: '899050', symbol: 'BJ899050', name: '北证50', short: '北证50' },
];

// 同花顺公开行情里对应这几个指数的内部代码（北证50暂无公开的同花顺指数行情，会走腾讯/新浪兜底）。
const THS_INDEX_CODES = { SH000001: '1A0001', SZ399001: '399001', SZ399006: '399006', SH000688: '1B0688' };

const HOT_DEFS = [
  { key: 'ths_h1', short: '同花顺1H', name: '同花顺人气 · 1小时', src: '同花顺', defaultWeight: 10, color: '#e76445' },
  { key: 'ths_24h', short: '同花顺24H', name: '同花顺人气 · 24小时', src: '同花顺', defaultWeight: 40, color: '#e9a23b' },
  { key: 'em', short: '东财人气', name: '东方财富人气榜', src: '东方财富', defaultWeight: 40, color: '#377fc4' },
  { key: 'xq', short: '雪球热股', name: '雪球热股榜', src: '雪球', defaultWeight: 10, color: '#158c7a' },
];

/* ----------------------------- 基础工具 ----------------------------- */

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const nowIso = () => new Date().toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function shanghaiParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(fmt.formatToParts(d).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  };
}

function dateKeyFromParts(p) {
  return `${p.year}${String(p.month).padStart(2, '0')}${String(p.day).padStart(2, '0')}`;
}

function todayKey(d = new Date()) {
  return dateKeyFromParts(shanghaiParts(d));
}

function addDaysKey(key, delta) {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  const t = new Date(Date.UTC(y, m - 1, d + delta, 12, 0, 0));
  return `${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}`;
}

function weekdayOfKey(key) {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  return new Date(Date.UTC(y, m - 1, d, 12)).getUTCDay();
}

function isWeekendKey(key) {
  const w = weekdayOfKey(key);
  return w === 0 || w === 6;
}

function isoFromKey(key) {
  return `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}`;
}

function keyFromIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[1]}${m[2]}${m[3]}` : '';
}

function marketPhase(d = new Date()) {
  const p = shanghaiParts(d);
  const key = dateKeyFromParts(p);
  const dow = weekdayOfKey(key);
  const mins = p.hour * 60 + p.minute;
  if (dow === 0 || dow === 6) {
    return { code: 'weekend', label: '周末休市', isLive: false };
  }
  if (mins < 9 * 60 + 15) return { code: 'preopen', label: '未开盘', isLive: false };
  if (mins < 9 * 60 + 30) return { code: 'auction', label: '集合竞价', isLive: true };
  if (mins <= 11 * 60 + 30) return { code: 'trading', label: '交易中', isLive: true };
  if (mins < 13 * 60) return { code: 'lunch', label: '午间休市', isLive: false };
  if (mins <= 15 * 60 + 5) return { code: 'trading', label: '交易中', isLive: true };
  return { code: 'closed', label: '已收盘', isLive: false };
}

function parseTimeNumber(v) {
  const n = num(v);
  return n > 0 ? Math.round(n) : null;
}

function hhmmssFromNumber(v) {
  if (!v) return '';
  const s = String(Math.round(Number(v))).padStart(6, '0');
  return `${s.slice(0, 2)}:${s.slice(2, 4)}:${s.slice(4, 6)}`;
}

function symbolFromCode(code, exchangeHint) {
  const c = String(code || '').replace(/\D/g, '').padStart(6, '0').slice(-6);
  if (exchangeHint === 'SH' || exchangeHint === 'SZ' || exchangeHint === 'BJ') return exchangeHint + c;
  if (/^(4|8|92)/.test(c)) return 'BJ' + c;
  if (/^6/.test(c)) return 'SH' + c;
  return 'SZ' + c;
}

function code6FromSymbol(sym) {
  const m = /^(?:SH|SZ|BJ)?(\d{6})$/i.exec(String(sym || '').trim());
  return m ? m[1] : '';
}

function secidFromSymbol(sym) {
  const s = String(sym || '').toUpperCase();
  if (s.startsWith('SH')) return `1.${s.slice(2)}`;
  if (s.startsWith('SZ')) return `0.${s.slice(2)}`;
  if (s.startsWith('BJ')) return `0.${s.slice(2)}`;
  return '';
}

function cleanName(n) {
  return String(n || '').replace(/\s+/g, '').trim();
}

/* ----------------------------- 网络请求 ----------------------------- */

async function fetchJson(url, opts = {}) {
  const { method = 'GET', headers = {}, body, timeout = 9000, redirect = 'follow' } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timeout')), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        'User-Agent': UA,
        Accept: 'application/json,text/plain,*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.6',
        ...headers,
      },
      body,
      signal: ctrl.signal,
      redirect,
    });
    if (!res.ok) {
      let sample = '';
      try {
        sample = (await res.text()).replace(/\s+/g, ' ').slice(0, 120);
      } catch {}
      throw new Error(`HTTP ${res.status}${sample ? ` · ${sample}` : ''}`);
    }
    const text = await res.text();
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ''));
    } catch {
      throw new Error(`上游返回非 JSON：${text.replace(/\s+/g, ' ').slice(0, 100)}`);
    }
  } catch (err) {
    if (err?.name === 'AbortError' || String(err?.message || '').includes('timeout')) {
      throw new Error(`请求超时（${Math.round(timeout / 100) / 10}s）`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= items.length) break;
      try {
        results[idx] = { ok: true, value: await fn(items[idx], idx) };
      } catch (error) {
        results[idx] = { ok: false, error };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

/* ----------------------------- 东方财富行情 ----------------------------- */

async function emFetchPool(dateKey, kind) {
  const map = {
    ZT: { path: 'getTopicZTPool', sort: 'fbt:asc' },
    ZB: { path: 'getTopicZBPool', sort: 'zdp:desc' },
    DT: { path: 'getTopicDTPool', sort: 'fund:asc' },
  };
  const cfg = map[kind];
  const base = `https://push2ex.eastmoney.com/${cfg.path}?ut=${EASTMONEY_UT}&dpt=wz.ztzt&Pageindex=0&pagesize=300&sort=${encodeURIComponent(cfg.sort)}&date=${dateKey}`;
  let lastErr = new Error('涨停池返回结构异常');
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const j = await fetchJson(`${base}&_=${Date.now() + attempt}`, { headers: { Referer: 'https://quote.eastmoney.com/' }, timeout: 10000 });
      if (!j || !j.data || !Array.isArray(j.data.pool)) throw new Error('涨停池返回结构异常');
      const tc = Number(j.data.tc);
      // 上游偶发返回不完整的分页结果（tc 大于实际 pool 长度）；此时重试，不把残缺样本写进快照。
      if (Number.isFinite(tc) && tc > j.data.pool.length) throw new Error(`涨停池返回不完整：${j.data.pool.length}/${tc}`);
      return j.data;
    } catch (err) {
      lastErr = err;
      if (attempt < 2) await sleep(250 * (attempt + 1));
    }
  }
  throw lastErr;
}

function normZtRow(r) {
  const code = String(r.c || '').padStart(6, '0');
  const symbol = r.m === 1 ? `SH${code}` : r.m === 0 && !/^(4|8|92)/.test(code) ? `SZ${code}` : symbolFromCode(code);
  const lbc = Math.max(1, num(r.lbc) || 1);
  const zttj = r.zttj || {};
  const highDays = zttj.days && zttj.ct ? `${zttj.days}天${zttj.ct}板` : lbc > 1 ? `${lbc}连板` : '首板';
  const fbt = parseTimeNumber(r.fbt);
  const lbt = parseTimeNumber(r.lbt);
  const zbc = Math.max(0, num(r.zbc));
  return {
    code,
    symbol,
    name: cleanName(r.n),
    pct: round2(num(r.zdp)),
    price: round2(num(r.p) / 1000),
    amount: num(r.amount),
    totalCap: num(r.tshare),
    floatCap: num(r.ltsz),
    turnover: round2(num(r.hs)),
    lbc,
    highDays,
    firstLimit: fbt,
    lastLimit: lbt,
    fund: num(r.fund),
    zbc,
    isOneWord: fbt !== null && fbt <= 92500 && zbc === 0,
    reopened: (fbt !== null && lbt !== null && lbt > fbt) || zbc > 0,
    industry: cleanName(r.hybk),
    concepts: [],
    reason: cleanName(r.hybk) || '—',
    stats: { days: num(zttj.days), count: num(zttj.ct) },
  };
}

function normZbRow(r) {
  const code = String(r.c || '').padStart(6, '0');
  return {
    code,
    symbol: r.m === 1 ? `SH${code}` : r.m === 0 && !/^(4|8|92)/.test(code) ? `SZ${code}` : symbolFromCode(code),
    name: cleanName(r.n),
    pct: round2(num(r.zdp)),
    price: round2(num(r.p) / 1000),
    amount: num(r.amount),
    totalCap: num(r.tshare),
    floatCap: num(r.ltsz),
    turnover: round2(num(r.hs)),
    firstLimit: parseTimeNumber(r.fbt),
    zbc: Math.max(0, num(r.zbc)),
    industry: cleanName(r.hybk),
    amplitude: round2(num(r.zf)),
  };
}

function normDtRow(r) {
  const code = String(r.c || '').padStart(6, '0');
  return {
    code,
    symbol: r.m === 1 ? `SH${code}` : r.m === 0 && !/^(4|8|92)/.test(code) ? `SZ${code}` : symbolFromCode(code),
    name: cleanName(r.n),
    pct: round2(num(r.zdp)),
    price: round2(num(r.p) / 1000),
    amount: num(r.amount),
    totalCap: num(r.tshare),
    floatCap: num(r.ltsz),
    turnover: round2(num(r.hs)),
    lastLimit: parseTimeNumber(r.lbt),
    days: Math.max(1, num(r.days) || 1),
    industry: cleanName(r.hybk),
    fund: num(r.fund),
  };
}

const poolCache = new Map(); // dateKey -> { at, data }

async function fetchPools(dateKey, { fresh = false } = {}) {
  const cached = poolCache.get(dateKey);
  if (!fresh && cached && Date.now() - cached.at < POOL_CACHE_MS) return cached.data;
  const [ztRaw, zbRaw, dtRaw] = await Promise.all([
    emFetchPool(dateKey, 'ZT'),
    emFetchPool(dateKey, 'ZB'),
    emFetchPool(dateKey, 'DT'),
  ]);
  // 上游偶发同一代码重复返回，按证券代码保序去重。
  const uniqueByCode = (arr) => {
    const seen = new Set();
    return arr.filter((x) => {
      if (!x.code || seen.has(x.code)) return false;
      seen.add(x.code);
      return true;
    });
  };
  const data = {
    date: dateKey,
    zt: uniqueByCode((ztRaw.pool || []).map(normZtRow)),
    zb: uniqueByCode((zbRaw.pool || []).map(normZbRow)),
    dt: uniqueByCode((dtRaw.pool || []).map(normDtRow)),
  };
  poolCache.set(dateKey, { at: Date.now(), data });
  return data;
}

function normalizeQuoteDiff(diff) {
  const arr = Array.isArray(diff) ? diff : diff && typeof diff === 'object' ? Object.values(diff) : [];
  const out = [];
  for (const x of arr) {
    const code = String(x?.f12 || '').padStart(6, '0');
    if (!/^\d{6}$/.test(code)) continue;
    const rawPrice = x.f2;
    const rawPct = x.f3;
    const price = rawPrice === '-' || rawPrice == null || rawPrice === '' ? null : num(rawPrice);
    const pct = rawPct === '-' || rawPct == null || rawPct === '' ? null : round2(num(rawPct));
    out.push({
      code,
      name: cleanName(x.f14),
      price,
      pct,
      change: x.f4 === '-' || x.f4 == null ? null : round2(num(x.f4)),
      amount: x.f6 == null ? null : num(x.f6),
    });
  }
  return out;
}

// 腾讯批量快照兜底：Render 等海外节点连不上 push2 行情时，用同一套简单字段算溢价/晋级。
async function fetchTencentSimpleQuotes(symbols) {
  const unique = [...new Set(symbols.map((s) => String(s || '').toUpperCase()).filter((s) => /^(SH|SZ|BJ)\d{6}$/.test(s)))];
  const out = new Map();
  if (!unique.length) return out;
  const chunks = [];
  for (let i = 0; i < unique.length; i += 60) chunks.push(unique.slice(i, i + 60));
  const results = await mapLimit(chunks, 2, async (chunk) => {
    const q = chunk.map((s) => `s_${s.toLowerCase()}`).join(',');
    const res = await fetch(`https://qt.gtimg.cn/q=${q}`, {
      headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) throw new Error(`腾讯行情 HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    let text;
    try { text = new TextDecoder('gbk').decode(buf); } catch { text = buf.toString('utf8'); }
    const rows = new Map();
    for (const m of text.matchAll(/v_s_([a-z]{2}\d{6})="([^"]*)"/gi)) {
      const p = m[2].split('~');
      const price = Number(p[3]);
      if (!Number.isFinite(price) || price <= 0) continue;
      rows.set(m[1].slice(-6), {
        code: m[1].slice(-6),
        symbol: m[1].toUpperCase(),
        name: cleanName(p[1]),
        price,
        pct: Number.isFinite(Number(p[5])) ? round2(Number(p[5])) : null,
        change: Number.isFinite(Number(p[4])) ? round2(Number(p[4])) : null,
        amount: Number.isFinite(Number(p[7])) ? num(p[7]) * 10000 : null,
      });
    }
    return rows;
  });
  for (const r of results) {
    if (!r.ok) continue;
    for (const [code, q] of r.value) out.set(code, q);
  }
  return out;
}

async function fetchQuotes(symbols) {
  const unique = [...new Set(symbols.map((s) => String(s || '').toUpperCase()).filter((s) => /^(SH|SZ|BJ)\d{6}$/.test(s)))];
  if (!unique.length) return new Map();
  let cloudFallbackError = '';
  if (IS_CLOUD) {
    try {
      const tq = await fetchTencentSimpleQuotes(unique);
      if (tq.size) return tq;
    } catch (err) {
      cloudFallbackError = `腾讯行情 ${err?.message || err}`;
    }
  }
  const map = new Map();
  const chunks = [];
  for (let i = 0; i < unique.length; i += 75) chunks.push(unique.slice(i, i + 75));
  const results = await mapLimit(chunks, 2, async (chunk) => {
    const secids = chunk.map(secidFromSymbol).filter(Boolean).join(',');
    const url = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f6,f12,f14&secids=${encodeURIComponent(secids)}`;
    const j = await fetchJson(url, { headers: { Referer: 'https://guba.eastmoney.com/' }, timeout: 9000 });
    if (!j || !j.data) throw new Error('行情接口返回结构异常');
    return normalizeQuoteDiff(j.data.diff);
  });
  for (const r of results) {
    if (r.ok) r.value.forEach((x) => map.set(x.code, x));
  }
  if (map.size < unique.length) {
    const missing = unique.filter((s) => !map.has(s.slice(-6)));
    try {
      const tq = await fetchTencentSimpleQuotes(missing);
      for (const [code, q] of tq) if (!map.has(code)) map.set(code, q);
    } catch {}
  }
  if (!map.size) {
    const errors = [...results.map((r) => r.error?.message || '').filter(Boolean), cloudFallbackError].filter(Boolean);
    throw new Error(errors.join('；') || '行情接口无有效数据');
  }
  return map;
}

/* ----------------------------- 概念 / 题材 ----------------------------- */

const NOISE_EXACT = new Set(
  `东方财富热股 题材股 风险提示 久不分红 破增发价股 破净股 超跌股 超跌反弹 破发股 融资融券 深股通 沪股通 标准普尔
   MSCI中国 富时罗素 标普道琼斯A股 机构重仓 基金重仓 QFII重仓 社保重仓 养老金 信托重仓 券商重仓 证金持股 汇金持股
   养老金持股 券商持股 保险持股 基金增仓 基金减仓 私募新进 私募重仓 股权分散 转债标的 AB股 AH股 B股 GDR 创业板综
   深成500 上证50 上证180 上证380 中证500 沪深300 央视50 中证1000 深证100R 次新股 新股与次新股 百日新高 高市净率
   低市净率 高市盈率 低市盈率 高股息 低价股 百元股 小盘股 中盘股 大盘股 小盘价值 小盘成长 中盘价值 中盘成长 大盘价值
   大盘成长 专精特新 独角兽 注册制次新股 昨日首板 融资标的 融券标的`.split(/\s+/)
);

function isNoiseConcept(name) {
  if (!name) return true;
  if (NOISE_EXACT.has(name)) return true;
  if (/^(昨日|近期|最近|202\d)/.test(name)) return true;
  if (/(预增|预减|预盈|预亏|首亏|续亏|扭亏|中报|年报|季报|高换手|高振幅|减持受限|股权质押|送转|_含)/.test(name)) return true;
  if (/板块$/.test(name)) return true;
  return false;
}

let conceptCache = new Map(); // "date|code" -> { at, list }
let conceptCacheDirty = false;

async function loadConceptCache() {
  try {
    const raw = JSON.parse(await fsp.readFile(CONCEPT_CACHE_FILE, 'utf8'));
    for (const [k, v] of Object.entries(raw || {})) {
      if (v && Array.isArray(v.list)) conceptCache.set(k, v);
    }
  } catch {
    // 首次启动尚无缓存
  }
}

async function persistConceptCache() {
  if (!conceptCacheDirty) return;
  conceptCacheDirty = false;
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(CONCEPT_CACHE_FILE, JSON.stringify(Object.fromEntries(conceptCache)), 'utf8');
  } catch (err) {
    console.warn('[concept cache] 写入失败：', err.message);
  }
}

async function fetchConceptList(stock) {
  const market = stock.symbol.startsWith('SH') ? 1 : 0;
  const url = `https://push2.eastmoney.com/api/qt/slist/get?spt=3&fltt=1&invt=2&fields=f12,f13,f14,f3&secid=${market}.${stock.code}&pn=1&pz=50&po=1&wbp2u=%7C0%7C0%7C0%7C0&fid=f3&_=${Date.now()}`;
  const j = await fetchJson(url, { headers: { Referer: 'https://quote.eastmoney.com/' }, timeout: 8000 });
  const diff = j?.data?.diff;
  if (!diff) throw new Error('概念接口返回结构异常');
  const arr = Object.values(diff)
    .map((x) => ({ name: cleanName(x.f14), pct: round2(num(x.f3) / 100) }))
    .filter((x) => !isNoiseConcept(x.name));
  arr.sort((a, b) => b.pct - a.pct);
  return arr;
}

async function enrichZtConcepts(dateKey, ztRows, { latestDate = '' } = {}) {
  const now = Date.now();
  const records = new Map();
  const needFetch = [];
  for (const row of ztRows) {
    const key = `${dateKey}|${row.code}`;
    const rec = conceptCache.get(key);
    const isHistorical = latestDate && dateKey < latestDate;
    if (rec && (isHistorical || now - rec.at < CONCEPT_TTL_MS)) {
      records.set(row.code, rec.list);
    } else {
      needFetch.push(row);
    }
  }
  let fetched = 0;
  let failed = 0;
  const results = await mapLimit(needFetch, CONCEPT_CONCURRENCY, async (row) => {
    try {
      const list = await fetchConceptList(row);
      fetched++;
      conceptCache.set(`${dateKey}|${row.code}`, { at: Date.now(), list });
      conceptCacheDirty = true;
      records.set(row.code, list);
    } catch (err) {
      failed++;
      const rec = conceptCache.get(`${dateKey}|${row.code}`);
      if (rec) records.set(row.code, rec.list);
    }
  });
  void results;
  const rows = ztRows.map((row) => {
    const list = records.get(row.code) || [];
    return {
      ...row,
      concepts: list,
      reason: list.length ? list.slice(0, 3).map((x) => x.name).join(' · ') : row.industry || '—',
    };
  });
  return {
    rows,
    fetched,
    failed,
    cacheHits: ztRows.length - needFetch.length,
    total: ztRows.length,
    covered: ztRows.filter((r) => (records.get(r.code) || []).length > 0).length,
  };
}

async function fetchPlates() {
  const url = 'https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/plate?type=concept';
  const j = await fetchJson(url, {
    headers: { Referer: 'https://dq.10jqka.com.cn/', Accept: 'application/json, text/plain, */*' },
    timeout: 9000,
  });
  if (!j || j.status_code !== 0 || !j.data || !Array.isArray(j.data.plate_list)) {
    throw new Error(`同花顺概念榜异常：${j?.status_msg || j?.status_code || '无数据'}`);
  }
  return j.data.plate_list.map((p, i) => ({
    code: String(p.code || ''),
    name: cleanName(p.name),
    rank: num(p.order) || i + 1,
    pct: round2(num(p.rise_and_fall)),
    heat: num(p.rate),
    rankChange: num(p.hot_rank_chg),
    hotTag: String(p.hot_tag || ''),
    tag: String(p.tag || ''),
    etfName: String(p.etf_name || ''),
    etfPct: p.etf_rise_and_fall == null ? null : round2(num(p.etf_rise_and_fall)),
  })).sort((a, b) => a.rank - b.rank);
}

/* ----------------------------- 热榜数据 ----------------------------- */

async function fetchThsHot(type) {
  const url = `https://dq.10jqka.com.cn/fuyao/hot_list_data/out/hot_list/v1/stock?stock_type=a&type=${type}&list_type=normal`;
  const j = await fetchJson(url, {
    headers: { Referer: 'https://dq.10jqka.com.cn/', Accept: 'application/json, text/plain, */*' },
    timeout: 9000,
  });
  if (!j || j.status_code !== 0 || !j.data || !Array.isArray(j.data.stock_list)) {
    throw new Error(`同花顺热股榜异常：${j?.status_msg || j?.status_code || '无数据'}`);
  }
  return j.data.stock_list
    .filter((x) => x && x.code)
    .map((x, i) => {
      const code = String(x.code).padStart(6, '0');
      const hint = x.market === 17 ? 'SH' : x.market === 33 ? 'SZ' : undefined;
      const symbol = symbolFromCode(code, hint);
      return {
        rank: num(x.order) || i + 1,
        code,
        symbol,
        name: cleanName(x.name),
        pct: round2(num(x.rise_and_fall)),
        price: null,
        heat: num(x.rate),
        rankChange: num(x.hot_rank_chg),
        concepts: (Array.isArray(x.tag?.concept_tag) ? x.tag.concept_tag : []).map((name) => ({ name: cleanName(name) })),
        popularity: String(x.tag?.popularity_tag || '').replace(/\n/g, ''),
      };
    })
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 100);
}

async function fetchEmHotRank() {
  const payload = {
    appId: 'appId01',
    globalId: crypto.randomUUID(),
    marketType: '',
    pageNo: 1,
    pageSize: 100,
  };
  const j = await fetchJson('https://emappdata.eastmoney.com/stockrank/getAllCurrentList', {
    method: 'POST',
    headers: { Referer: 'https://guba.eastmoney.com/rank/', 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeout: 9000,
  });
  if (!j || j.status !== 0 || !Array.isArray(j.data) || !j.data.length) {
    throw new Error(`东财人气榜异常：${j?.message || j?.status || '无数据'}`);
  }
  return j.data.sort((a, b) => num(a.rk) - num(b.rk)).slice(0, 100);
}

let xqCookies = new Map();

function parseSetCookies(res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const line of list) {
    const first = line.split(';')[0];
    const idx = first.indexOf('=');
    if (idx < 1) continue;
    const k = first.slice(0, idx).trim();
    const v = first.slice(idx + 1).trim();
    if (!v) xqCookies.delete(k);
    else xqCookies.set(k, v);
  }
}

function xqCookieHeader() {
  return [...xqCookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

async function acquireXqCookies() {
  xqCookies = new Map();
  let url = 'https://xueqiu.com/';
  for (let i = 0; i < 4; i++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(url, {
        redirect: 'manual',
        headers: {
          'User-Agent': UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
        },
        signal: ctrl.signal,
      });
      parseSetCookies(res);
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.arrayBuffer().catch(() => {});
        url = new URL(loc, url).toString();
        continue;
      }
      await res.arrayBuffer().catch(() => {});
      break;
    } finally {
      clearTimeout(timer);
    }
  }
  if (!xqCookies.has('xq_a_token')) throw new Error('未能取得雪球匿名访问 Cookie');
}

async function fetchXqHot() {
  if (!xqCookies.has('xq_a_token')) await acquireXqCookies();
  const request = async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch('https://stock.xueqiu.com/v5/stock/hot_stock/list.json?size=8&_type=12&type=12', {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json',
          Referer: 'https://www.xueqiu.com/',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: xqCookieHeader(),
        },
        signal: ctrl.signal,
      });
      const text = await res.text();
      let j = null;
      try {
        j = JSON.parse(text);
      } catch {}
      return { status: res.status, j, text };
    } finally {
      clearTimeout(timer);
    }
  };
  let result = await request();
  if (result.status !== 200 || !result.j || result.j.error_code) {
    await acquireXqCookies();
    result = await request();
  }
  if (result.status !== 200 || !result.j || result.j.error_code || !Array.isArray(result.j.data?.items)) {
    throw new Error(`雪球热股榜异常：${result.j?.error_description || `HTTP ${result.status}`}`);
  }
  const items = result.j.data.items.filter((x) => /^(SH|SZ|BJ)\d{6}$/.test(String(x.code || '')));
  return items.slice(0, 8).map((x, i) => {
    const symbol = String(x.code).toUpperCase();
    const code = symbol.slice(2);
    return {
      rank: i + 1,
      code,
      symbol,
      name: cleanName(x.name),
      pct: round2(num(x.percent)),
      price: x.current == null ? null : round2(num(x.current)),
      heat: x.value == null ? null : num(x.value),
      rankChange: num(x.rank_change),
      concepts: [],
      popularity: '',
    };
  });
}

async function buildHotLists(prevLists = []) {
  const prevByKey = new Map((prevLists || []).map((l) => [l.key, l]));
  const status = {};
  const [h1r, h24r, emr, xqr] = await Promise.allSettled([
    fetchThsHot('hour'),
    fetchThsHot('day'),
    fetchEmHotRank(),
    fetchXqHot(),
  ]);

  let emItems = null;
  let emError = '';
  if (emr.status === 'fulfilled') {
    try {
      const rankRows = emr.value;
      const symbols = rankRows.map((x) => String(x.sc || '').toUpperCase());
      const quotes = await fetchQuotes(symbols);
      emItems = rankRows
        .map((x, i) => {
          const symbol = String(x.sc || '').toUpperCase();
          const code = symbol.slice(2);
          const q = quotes.get(code);
          if (!q) return null;
          return {
            rank: num(x.rk) || i + 1,
            code,
            symbol,
            name: q.name || code,
            pct: q.pct,
            price: q.price,
            heat: null,
            rankChange: null,
            concepts: [],
            popularity: '',
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.rank - b.rank)
        .slice(0, 100);
      status.em = { status: 'ok', error: '' };
    } catch (err) {
      emError = err?.message || String(err);
    }
  } else {
    emError = emr.reason?.message || String(emr.reason || '未知错误');
  }

  const raw = {
    ths_h1: { items: h1r.status === 'fulfilled' ? h1r.value : null, error: h1r.status === 'rejected' ? h1r.reason?.message : '' },
    ths_24h: { items: h24r.status === 'fulfilled' ? h24r.value : null, error: h24r.status === 'rejected' ? h24r.reason?.message : '' },
    em: { items: emItems, error: emItems ? '' : emError || '东财人气榜抓取失败' },
    xq: { items: xqr.status === 'fulfilled' ? xqr.value : null, error: xqr.status === 'rejected' ? xqr.reason?.message : '' },
  };

  const lists = [];
  for (const def of HOT_DEFS) {
    const r = raw[def.key];
    if (Array.isArray(r.items) && r.items.length) {
      lists.push({ ...def, items: r.items });
      status[def.key] = { status: 'ok', error: '' };
    } else if (prevByKey.has(def.key)) {
      const prev = prevByKey.get(def.key);
      lists.push({ ...def, items: prev.items || [] });
      status[def.key] = { status: 'stale', error: r.error || '本次抓取失败，沿用上次快照' };
    } else {
      status[def.key] = { status: 'error', error: r.error || '无数据' };
    }
  }
  return { lists, status };
}

/* ----------------------------- 指数与交易日历 ----------------------------- */

async function fetchKline(def) {
  const url = `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${def.secid}&klt=101&fqt=1&lmt=90&end=20500101&fields1=f1,f2,f3,f4,f5,f6&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61`;
  const j = await fetchJson(url, { headers: { Referer: 'https://quote.eastmoney.com/' }, timeout: 10000 });
  const rows = j?.data?.klines;
  if (!Array.isArray(rows)) throw new Error('指数 K 线返回结构异常');
  return rows.map((line) => {
    const p = String(line).split(',');
    return {
      date: p[0],
      open: num(p[1]),
      close: num(p[2]),
      high: num(p[3]),
      low: num(p[4]),
      amount: num(p[6]),
      pct: round2(num(p[8])),
    };
  }).filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x.date));
}

// 东方财富部分指数接口会拒绝海外机房 IP；Render 上改用腾讯/新浪的公开接口兜底。
function parseTencentKline(rows) {
  if (!Array.isArray(rows)) return [];
  const parse = (v) => {
    const n = Number(v);
    return v !== '' && v != null && Number.isFinite(n) ? n : null;
  };
  const bars = [];
  let prevClose = null;
  for (const row of rows) {
    if (!Array.isArray(row) || !/^\d{4}-\d{2}-\d{2}$/.test(String(row[0]))) continue;
    const close = parse(row[2]);
    if (close == null) continue;
    bars.push({
      date: String(row[0]),
      open: parse(row[1]) ?? close,
      close,
      high: parse(row[3]) ?? close,
      low: parse(row[4]) ?? close,
      amount: null,
      pct: prevClose ? round2((close - prevClose) / prevClose * 100) : null,
    });
    prevClose = close;
  }
  return bars;
}

async function fetchSinaIndexKline(symbol, datalen = 90) {
  const url = `https://quotes.sina.cn/cn/api/jsonp_v2.php/var%20_x=/CN_MarketDataService.getKLineData?symbol=${encodeURIComponent(symbol)}&scale=240&ma=no&datalen=${datalen}`;
  const text = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://finance.sina.com.cn/' },
    signal: AbortSignal.timeout(9000),
  }).then((r) => { if (!r.ok) throw new Error(`Sina HTTP ${r.status}`); return r.text(); });
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  let rows;
  try { rows = JSON.parse(text.slice(start, end + 1)); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  const bars = [];
  let prevClose = null;
  for (const row of rows) {
    const close = Number(row?.close);
    if (!row?.day || !Number.isFinite(close)) continue;
    bars.push({
      date: row.day,
      open: Number(row.open) || close,
      close,
      high: Number(row.high) || close,
      low: Number(row.low) || close,
      amount: null,
      pct: prevClose ? round2((close - prevClose) / prevClose * 100) : null,
    });
    prevClose = close;
  }
  return bars;
}

function parseJsonpPayload(text) {
  const start = String(text).indexOf('(');
  const end = String(text).lastIndexOf(')');
  if (start < 0 || end < start) throw new Error('同花顺返回非 JSONP');
  return JSON.parse(String(text).slice(start + 1, end));
}

async function fillIndicesFromThs(indices) {
  const headers = { 'User-Agent': UA, Referer: 'https://stockpage.10jqka.com.cn/' };
  await Promise.all(indices.map(async (idx) => {
    const code = THS_INDEX_CODES[String(idx.symbol || '').toUpperCase()];
    if (!code) return;
    const [qRes, kRes] = await Promise.allSettled([
      fetch(`https://d.10jqka.com.cn/v2/realhead/zs_${code}/last.js`, { headers, signal: AbortSignal.timeout(9000) })
        .then((r) => { if (!r.ok) throw new Error(`THS HTTP ${r.status}`); return r.text(); })
        .then(parseJsonpPayload),
      fetch(`https://d.10jqka.com.cn/v6/line/zs_${code}/01/last.js`, { headers, signal: AbortSignal.timeout(9000) })
        .then((r) => { if (!r.ok) throw new Error(`THS HTTP ${r.status}`); return r.text(); })
        .then(parseJsonpPayload),
    ]);
    if (qRes.status === 'fulfilled') {
      const it = qRes.value?.items || {};
      const price = Number(it['10']);
      if (Number.isFinite(price) && price > 0) {
        idx.price = price;
        idx.pct = Number.isFinite(Number(it['199112'])) ? round2(Number(it['199112'])) : idx.pct;
        idx.change = Number.isFinite(Number(it['264648'])) ? round2(Number(it['264648'])) : idx.change;
        idx.amount = Number.isFinite(Number(it['19'])) ? Number(it['19']) : idx.amount;
        if (it.name) idx.name = String(it.name);
      }
    }
    if (kRes.status === 'fulfilled') {
      const rows = String(kRes.value?.data || '').split(';').filter(Boolean);
      const bars = [];
      let prevClose = null;
      for (const row of rows) {
        const p = row.split(',');
        if (!/^\d{8}$/.test(p[0])) continue;
        const close = num(p[4]);
        if (!close) continue;
        bars.push({
          date: isoFromKey(p[0]),
          open: num(p[1]),
          close,
          high: num(p[2]),
          low: num(p[3]),
          amount: num(p[6]),
          pct: prevClose ? round2((close - prevClose) / prevClose * 100) : null,
        });
        prevClose = close;
      }
      if (bars.length) {
        const recent = bars.slice(-90);
        idx.bars = recent.slice(-16);
        idx.dates = recent.map((x) => x.date);
        idx.spark = idx.bars.map((x) => x.close);
        idx.klineOk = true;
        if (idx.price == null) idx.price = recent[recent.length - 1].close;
        if (idx.pct == null && recent.length > 1) {
          const last = recent[recent.length - 1];
          const prev = recent[recent.length - 2];
          if (prev.close) idx.pct = round2((last.close - prev.close) / prev.close * 100);
        }
        if (idx.change == null && recent.length > 1) idx.change = round2(recent[recent.length - 1].close - recent[recent.length - 2].close);
      }
    }
  }));
}

async function fillIndicesFromTencent(indices) {
  const symbols = indices.map((x) => String(x.symbol || '').toLowerCase());
  const parseNum = (v) => {
    const n = Number(v);
    return v !== '' && v != null && Number.isFinite(n) ? n : null;
  };
  const quotePromise = (async () => {
    const url = `https://qt.gtimg.cn/q=${symbols.map((s) => 's_' + s).join(',')}`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://gu.qq.com/' }, signal: AbortSignal.timeout(9000) });
    if (!res.ok) throw new Error(`Tencent HTTP ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    let text;
    try { text = new TextDecoder('gbk').decode(buf); } catch { text = buf.toString('utf8'); }
    const map = new Map();
    for (const m of text.matchAll(/v_s_(\w+)="([^"]*)"/g)) {
      const p = m[2].split('~');
      const price = parseNum(p[3]);
      if (price == null) continue;
      map.set(m[1].toLowerCase(), {
        name: cleanName(p[1]) || null,
        price,
        change: parseNum(p[4]),
        pct: parseNum(p[5]),
        amount: parseNum(p[7]) == null ? null : parseNum(p[7]) * 10000,
      });
    }
    return map;
  })();
  const results = await Promise.allSettled([
    quotePromise,
    ...symbols.map((sym) => fetchJson(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,,,90,qfq`, {
      headers: { Referer: 'https://gu.qq.com/' }, timeout: 9000,
    })),
  ]);
  const quotes = results[0].status === 'fulfilled' ? results[0].value : new Map();
  for (let i = 0; i < indices.length; i++) {
    const idx = indices[i];
    const q = quotes.get(symbols[i]);
    if (q && idx.price == null) {
      idx.price = q.price;
      if (q.pct != null) idx.pct = round2(q.pct);
      if (q.change != null) idx.change = round2(q.change);
      if (q.amount != null) idx.amount = q.amount;
      if (q.name) idx.name = q.name;
    }
    let bars = [];
    const kr = results[i + 1];
    if (kr.status === 'fulfilled') {
      const d = kr.value?.data?.[symbols[i]];
      bars = parseTencentKline(d?.day || d?.qfqday);
    }
    if (bars.length < 2) {
      try { bars = await fetchSinaIndexKline(symbols[i]); } catch {}
    }
    if (!idx.bars?.length && bars.length) {
      idx.bars = bars.slice(-16);
      idx.dates = bars.map((b) => b.date);
      idx.spark = bars.slice(-16).map((b) => b.close);
      idx.klineOk = true;
    }
    if (idx.price == null && idx.bars?.length) idx.price = idx.bars[idx.bars.length - 1].close;
    if (idx.pct == null && idx.bars?.length > 1) {
      const last = idx.bars[idx.bars.length - 1];
      const prev = idx.bars[idx.bars.length - 2];
      if (prev.close) idx.pct = round2((last.close - prev.close) / prev.close * 100);
    }
  }
}

async function loadIndices() {
  const secids = INDEX_DEFS.map((x) => x.secid).join(',');
  const realtimeUrl = `https://push2.eastmoney.com/api/qt/ulist.np/get?fltt=2&invt=2&fields=f2,f3,f4,f6,f12,f14&secids=${encodeURIComponent(secids)}`;
  const [realRes, ...klineSettled] = await Promise.allSettled([
    fetchJson(realtimeUrl, { headers: { Referer: 'https://quote.eastmoney.com/' }, timeout: 9000 }),
    ...INDEX_DEFS.map((d) => fetchKline(d)),
  ]);
  const quoteMap = new Map();
  if (realRes.status === 'fulfilled') {
    const diff = realRes.value?.data?.diff;
    const arr = Array.isArray(diff) ? diff : diff && typeof diff === 'object' ? Object.values(diff) : [];
    for (const x of arr) quoteMap.set(String(x.f12 || '').padStart(6, '0'), x);
  }
  const indices = INDEX_DEFS.map((def, i) => {
    const k = klineSettled[i];
    const bars = k.status === 'fulfilled' ? k.value : [];
    const q = quoteMap.get(def.code);
    const lastBar = bars.length ? bars[bars.length - 1] : null;
    const prevBar = bars.length > 1 ? bars[bars.length - 2] : null;
    let pct = q && q.f3 != null && q.f3 !== '-' ? round2(num(q.f3)) : lastBar?.pct ?? null;
    let price = q && q.f2 != null && q.f2 !== '-' ? num(q.f2) : lastBar?.close ?? null;
    if (pct == null && lastBar && prevBar && prevBar.close) pct = round2((lastBar.close - prevBar.close) / prevBar.close * 100);
    return {
      ...def,
      name: q?.f14 || def.name,
      price,
      pct,
      change: q && q.f4 != null && q.f4 !== '-' ? round2(num(q.f4)) : (lastBar && prevBar ? round2(lastBar.close - prevBar.close) : null),
      amount: q && q.f6 != null && q.f6 !== '-' ? num(q.f6) : lastBar?.amount ?? null,
      bars: bars.slice(-16),
      dates: bars.map((b) => b.date),
      spark: bars.slice(-16).map((b) => b.close),
      klineOk: bars.length > 0,
    };
  });
  if (indices.some((x) => x.price == null || !x.klineOk)) {
    try { await fillIndicesFromThs(indices); } catch {}
  }
  if (indices.some((x) => x.price == null || !x.klineOk)) {
    try { await fillIndicesFromTencent(indices); } catch {}
  }
  const allDates = [...new Set(indices.flatMap((x) => x.dates))].sort();
  const calendarDates = [...new Set(indices.flatMap((x) => x.dates.map(keyFromIso)).filter(Boolean))].sort();
  return { indices, calendarDates, allDates };
}

/* ----------------------------- 历史与接力 ----------------------------- */

function summarizePools(pools) {
  const zt = pools.zt || [];
  const zb = pools.zb || [];
  const dt = pools.dt || [];
  const ztCount = zt.length;
  const zbCount = zb.length;
  return {
    date: pools.date,
    ztCount,
    zbCount,
    dtCount: dt.length,
    sealRate: ztCount + zbCount > 0 ? Math.round(ztCount / (ztCount + zbCount) * 1000) / 10 : null,
    maxLbc: ztCount ? Math.max(...zt.map((x) => x.lbc || 0)) : 0,
    lianCount: zt.filter((x) => (x.lbc || 0) >= 2).length,
    yiziCount: zt.filter((x) => x.isOneWord).length,
    fundTotal: zt.reduce((s, x) => s + (x.fund || 0), 0),
  };
}

async function resolveCalendar(latestFromIndex, prevSnapshot) {
  if (Array.isArray(latestFromIndex) && latestFromIndex.length) {
    return { calendarDates: latestFromIndex, latestTradeDate: latestFromIndex[latestFromIndex.length - 1] };
  }
  if (prevSnapshot?.meta?.calendarDates?.length) {
    return { calendarDates: prevSnapshot.meta.calendarDates, latestTradeDate: prevSnapshot.meta.latestTradeDate };
  }
  // 兜底：向前寻找最近有涨停数据的交易日
  const today = todayKey();
  for (let i = 0; i < 16; i++) {
    const k = addDaysKey(today, -i);
    if (isWeekendKey(k)) continue;
    try {
      const raw = await emFetchPool(k, 'ZT');
      if (Array.isArray(raw.pool) && raw.pool.length) return { calendarDates: [k], latestTradeDate: k };
    } catch {}
  }
  return { calendarDates: [], latestTradeDate: prevSnapshot?.meta?.latestTradeDate || todayKey() };
}

async function buildHistoryWindow(calendarDates, latestTradeDate, latestPools, count = 10) {
  const dates = calendarDates.filter((d) => d <= latestTradeDate).slice(-count);
  if (!dates.length) return { history: [], pools: [], dates: [], missingDates: [] };
  const results = await mapLimit(dates, 2, async (d) => {
    if (d === latestTradeDate) {
      return { date: d, zt: latestPools.zt || [], zb: latestPools.zb || [], dt: latestPools.dt || [] };
    }
    return fetchPools(d);
  });
  const history = [];
  const pools = [];
  const missingDates = [];
  results.forEach((r, i) => {
    if (r.ok && r.value) {
      history.push(summarizePools(r.value));
      pools.push({ ...r.value, date: dates[i] });
    } else {
      missingDates.push(dates[i]);
    }
  });
  return { history, pools, dates, missingDates };
}

async function buildPreviousPerformance(calendarDates, latestTradeDate, currentZt, currentDt = []) {
  const prior = calendarDates.filter((d) => d < latestTradeDate);
  const prevDate = prior.length ? prior[prior.length - 1] : addDaysKey(latestTradeDate, -1);
  try {
    const prev = await fetchPools(prevDate);
    const prevZt = prev.zt || [];
    const prevZb = prev.zb || [];
    const symbols = [...new Set([...prevZt, ...prevZb].map((x) => x.symbol))];
    let qmap = new Map();
    let quoteError = '';
    try {
      qmap = await fetchQuotes(symbols);
    } catch (err) {
      quoteError = err?.message || String(err);
    }
    const validPcts = prevZt.map((x) => qmap.get(x.code)?.pct).filter((v) => v != null && Number.isFinite(v));
    const pctOf = (x) => {
      const v = qmap.get(x.code)?.pct;
      return v != null && Number.isFinite(v) ? v : null;
    };
    const lastValid = (list) => list.map(pctOf).filter((v) => v != null);
    const average = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
    const avgPct = validPcts.length ? validPcts.reduce((a, b) => a + b, 0) / validPcts.length : null;
    const upCount = validPcts.filter((v) => v > 0).length;
    const downCount = validPcts.filter((v) => v < 0).length;
    const flatCount = validPcts.length - upCount - downCount;
    const currentCodes = new Set((currentZt || []).map((x) => x.code));
    const currentDtCodes = new Set((currentDt || []).map((x) => x.code));
    const prevFirst = prevZt.filter((x) => (x.lbc || 1) === 1);
    const prevLian = prevZt.filter((x) => (x.lbc || 1) >= 2);
    const promoted = prevZt.filter((x) => currentCodes.has(x.code)).length;
    const firstBoardPromoted = prevFirst.filter((x) => currentCodes.has(x.code)).length;
    const lianPromoted = prevLian.filter((x) => currentCodes.has(x.code)).length;
    const firstValid = lastValid(prevFirst);
    const lianValid = lastValid(prevLian);
    const zbValid = lastValid(prevZb);
    const ztLimitDown = prevZt.filter((x) => currentDtCodes.has(x.code)).length;
    const ztBigLoss = validPcts.filter((v) => v <= -7).length;
    const ztBroken = prevZt.length - promoted;
    const zbRed = zbValid.filter((v) => v > 0).length;
    const zbRepair = prevZb.filter((x) => currentCodes.has(x.code)).length;
    const maxLbc = prevZt.length ? Math.max(...prevZt.map((x) => x.lbc || 0)) : 0;
    const topBoardRow = prevZt.filter((x) => (x.lbc || 0) === maxLbc).sort((a, b) => (b.fund || 0) - (a.fund || 0))[0] || null;
    return {
      date: prevDate,
      prevCount: prevZt.length,
      validQuoteCount: validPcts.length,
      avgPct: avgPct == null ? null : round2(avgPct),
      upCount,
      downCount,
      flatCount,
      redRate: validPcts.length ? round2(upCount / validPcts.length * 100) : null,
      promoted,
      promotionRate: prevZt.length ? round2(promoted / prevZt.length * 100) : null,
      firstBoardBase: prevFirst.length,
      firstBoardPromoted,
      firstBoardPromotionRate: prevFirst.length ? round2(firstBoardPromoted / prevFirst.length * 100) : null,
      lianBase: prevLian.length,
      lianPromoted,
      lianPromotionRate: prevLian.length ? round2(lianPromoted / prevLian.length * 100) : null,
      firstBoardAvgPct: firstValid.length ? round2(average(firstValid)) : null,
      lianAvgPct: lianValid.length ? round2(average(lianValid)) : null,
      prevLimitDownCount: ztLimitDown,
      prevBigLossCount: ztBigLoss,
      brokenCount: ztBroken,
      brokenRate: prevZt.length ? round2(ztBroken / prevZt.length * 100) : null,
      prevZbCount: prevZb.length,
      prevZbValidCount: zbValid.length,
      prevZbAvgPct: zbValid.length ? round2(average(zbValid)) : null,
      prevZbRedRate: zbValid.length ? round2(zbRed / zbValid.length * 100) : null,
      prevZbRepairCount: zbRepair,
      prevZbRepairRate: prevZb.length ? round2(zbRepair / prevZb.length * 100) : null,
      highestBoard: topBoardRow ? {
        code: topBoardRow.code,
        name: topBoardRow.name,
        lbc: topBoardRow.lbc || 0,
        pct: pctOf(topBoardRow) == null ? null : round2(pctOf(topBoardRow)),
        promoted: currentCodes.has(topBoardRow.code),
        limitDown: currentDtCodes.has(topBoardRow.code),
      } : null,
      quoteError: quoteError || '',
      sample: prevZt.slice(0, 10).map((x) => x.name),
    };
  } catch (err) {
    return { date: prevDate, error: err?.message || String(err), prevCount: 0, avgPct: null, promotionRate: null };
  }
}

/* ----------------------------- 市场广度与十日复盘 ----------------------------- */

async function fetchMarketBreadth() {
  const url = `https://push2ex.eastmoney.com/getTopicZDFenBu?ut=${EASTMONEY_UT}&dpt=wz.ztzt`;
  const j = await fetchJson(url, { headers: { Referer: 'https://quote.eastmoney.com/' }, timeout: 10000 });
  const raw = j?.data?.fenbu;
  if (!Array.isArray(raw) || !raw.length) throw new Error('涨跌分布返回结构异常');
  const byBucket = new Map();
  for (const row of raw) {
    for (const [k, v] of Object.entries(row || {})) {
      const bucket = Number(k);
      const count = num(v);
      if (!Number.isInteger(bucket)) continue;
      byBucket.set(bucket, (byBucket.get(bucket) || 0) + count);
    }
  }
  let up = 0, down = 0, flat = 0, bigUp = 0, bigDown = 0, total = 0;
  for (const [bucket, count] of byBucket) {
    total += count;
    if (bucket > 0) up += count;
    else if (bucket < 0) down += count;
    else flat += count;
    if (bucket >= 7) bigUp += count;
    if (bucket <= -7) bigDown += count;
  }
  if (!total) throw new Error('涨跌分布为空');
  return {
    date: String(j?.data?.qdate || ''),
    up, down, flat, total,
    upRatio: round2(up / total * 100),
    bigUp, bigDown,
    distribution: [...byBucket.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([bucket, count]) => ({ bucket, count })),
  };
}

let tencentMarketCache = { at: 0, rows: [] };

async function fetchTencentMarketRows() {
  if (tencentMarketCache.rows.length && Date.now() - tencentMarketCache.at < TEN_DAY_CACHE_MS) return tencentMarketCache.rows;
  const getPage = async (offset) => {
    const qs = new URLSearchParams({
      _appver: '11.17.0', board_code: 'aStock', sort_type: 'price',
      direct: 'down', offset: String(offset), count: '200',
    });
    const j = await fetchJson(`${TENCENT_RANK_URL}?${qs}`, {
      headers: { Referer: 'https://stockapp.finance.qq.com/' }, timeout: 20000,
    });
    if (Number(j?.code) !== 0 || !j?.data || !Array.isArray(j.data.rank_list)) {
      throw new Error(`腾讯全市场榜单返回异常：${j?.msg || '无数据'}`);
    }
    return j.data;
  };
  const first = await getPage(0);
  const total = Number(first.total) || 0;
  if (!total) throw new Error('腾讯全市场榜单为空');
  const rows = new Map((first.rank_list || []).map((x) => [String(x.code), x]));
  const offsets = [];
  for (let offset = 200; offset < total; offset += 200) offsets.push(offset);
  const pages = await mapLimit(offsets, 4, async (offset) => getPage(offset));
  for (const p of pages) {
    if (!p.ok) throw p.error || new Error('腾讯全市场榜单分页失败');
    for (const x of p.value?.rank_list || []) rows.set(String(x.code), x);
  }
  if (rows.size < total) throw new Error(`腾讯全市场榜单未取齐（${rows.size}/${total}）`);
  tencentMarketCache = { at: Date.now(), rows: [...rows.values()] };
  return tencentMarketCache.rows;
}

async function fetchTencentStockBars(code, count = 30) {
  const symbol = String(code || '').toLowerCase();
  const url = `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${encodeURIComponent(symbol + ',day,,,' + count + ',qfq')}`;
  const j = await fetchJson(url, { headers: { Referer: 'https://gu.qq.com/' }, timeout: 10000 });
  const d = j?.data?.[symbol];
  const rows = Array.isArray(d?.qfqday) && d.qfqday.length ? d.qfqday : d?.day;
  if (!Array.isArray(rows)) throw new Error('个股日K返回结构异常');
  return rows;
}

let listingAgeCache = { date: '', map: new Map() };

async function fetchListingAge(symbol, latestTradeDate) {
  if (listingAgeCache.date !== latestTradeDate) listingAgeCache = { date: latestTradeDate, map: new Map() };
  const key = String(symbol || '').toLowerCase();
  if (listingAgeCache.map.has(key)) return listingAgeCache.map.get(key);
  let bars = null;
  let lastErr = null;
  try {
    const sb = await fetchSinaIndexKline(key, 30);
    if (sb.length) bars = sb;
  } catch (err) {
    lastErr = err;
  }
  if (!bars) {
    try {
      const tr = await fetchTencentStockBars(symbol, 30);
      if (tr.length) bars = tr.map((x) => ({ date: x[0], close: Number(x[2]) }));
    } catch (err) {
      lastErr = err;
    }
  }
  if (!bars?.length) throw lastErr || new Error('日K为空，无法判断上市天数');
  const closes = bars.map((b) => Number(b.close)).filter((v) => Number.isFinite(v));
  if (!closes.length) throw lastErr || new Error('日K收盘价为空');
  const value = {
    tradingDays: closes.length,
    closes,
    spark: closes.slice(-10),
  };
  listingAgeCache.map.set(key, value);
  return value;
}

async function buildTenDayGainers(rows, windowDates, latestTradeDate) {
  const finite = (v) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : null);
  const candidates = rows
    .filter((r) => /^(sh|sz|bj)\d{6}$/.test(String(r.code || '')) && r.state !== 'S' && finite(r.zdf_d10) != null && finite(r.zxj) > 0)
    .map((r) => ({
      code: String(r.code).slice(-6),
      symbol: String(r.code).toUpperCase(),
      name: cleanName(r.name),
      price: finite(r.zxj),
      pct: finite(r.zdf),
      pct5d: finite(r.zdf_d5),
      pct10d: finite(r.zdf_d10),
      pct20d: finite(r.zdf_d20),
      pct60d: finite(r.zdf_d60),
      pct52w: finite(r.zdf_w52),
      turnoverPct: finite(r.hsl),
      isST: /ST|退/.test(String(r.name || '').toUpperCase()),
    }))
    .sort((a, b) => b.pct10d - a.pct10d);

  const sameNum = (a, b) => a != null && b != null && Math.abs(a - b) < 0.0001;
  // 上市不足 20 个交易日的票，20日 / 60日 / 52周涨幅都只能从上市日起算，数值相同。
  // 只把这些和自己排名靠前的候选送去查日K，避免对全市场 5000 多只逐一请求。
  const suspects = new Set(candidates
    .filter((c) => sameNum(c.pct20d, c.pct60d) || sameNum(c.pct20d, c.pct52w))
    .map((c) => c.code));
  const toCheck = candidates.filter((c, i) => i < 30 || suspects.has(c.code));
  const excludedUnknown = [];
  const checked = await mapLimit(toCheck, 3, async (c) => {
    try { return { c, ...(await fetchListingAge(c.symbol, latestTradeDate)) }; }
    catch (err) { return { c, error: err?.message || String(err) }; }
  });
  const checkedByCode = new Map();
  for (const r of checked) {
    if (!r.ok) {
      excludedUnknown.push({ error: r.error?.message || '日K获取失败' });
      continue;
    }
    if (r.value.error) {
      excludedUnknown.push({ code: r.value.c.code, error: r.value.error });
      continue;
    }
    checkedByCode.set(r.value.c.code, r.value);
  }

  const excludedShort = [];
  const adjustedShort = [];
  const scored = [];
  for (const c of candidates) {
    const rec = checkedByCode.get(c.code);
    if (!rec) {
      // 没送检的票：不在原始涨幅前列，也不是短历史嫌疑票，原始 zdf_d10 可直接使用。
      scored.push({ ...c, rawPct10d: c.pct10d, adjustedForIpo: false, effectiveDays: 10 });
      continue;
    }
    const days = rec.tradingDays;
    if (days < 7) {
      excludedShort.push({ code: c.code, name: c.name, rawPct10d: c.pct10d, tradingDays: days });
      continue;
    }
    if (days < 15) {
      // 10日窗口会碰到上市最初5个交易日：以第5个交易日收盘价为基准，删去此前涨幅后重算。
      const base = rec.closes[4];
      const last = rec.closes[rec.closes.length - 1];
      if (!(base > 0) || !Number.isFinite(last)) {
        excludedUnknown.push({ code: c.code, error: '上市后基准收盘价为空' });
        continue;
      }
      const adjusted = round2((last / base - 1) * 100);
      const item = {
        ...c,
        pct10d: adjusted,
        rawPct10d: c.pct10d,
        adjustedForIpo: true,
        effectiveDays: days - 5,
        listingDaysSeen: days,
        spark: rec.spark,
      };
      scored.push(item);
      adjustedShort.push({
        code: item.code, name: item.name, pct10d: item.pct10d, rawPct10d: item.rawPct10d,
        effectiveDays: item.effectiveDays, listingDaysSeen: item.listingDaysSeen,
      });
      continue;
    }
    scored.push({
      ...c,
      rawPct10d: c.pct10d,
      adjustedForIpo: false,
      effectiveDays: 10,
      listingDaysSeen: days < 30 ? days : null,
      spark: rec.spark,
    });
  }
  scored.sort((a, b) => b.pct10d - a.pct10d || b.effectiveDays - a.effectiveDays || b.pct5d - a.pct5d);
  const top = scored.slice(0, 10).map((x, i) => ({ ...x, rank: i + 1 }));
  adjustedShort.sort((a, b) => b.pct10d - a.pct10d);
  return {
    asOf: latestTradeDate,
    windowStart: windowDates[0] || latestTradeDate,
    windowEnd: latestTradeDate,
    windowDates,
    topGainers: top,
    adjustedShortCount: adjustedShort.length,
    adjustedShort: adjustedShort.slice(0, 12),
    excludedShortCount: excludedShort.length,
    excludedShort: excludedShort.slice(0, 6),
    excludedUnknownCount: excludedUnknown.length,
    excludedUnknown: excludedUnknown.slice(0, 3),
    checkedCount: toCheck.length,
    scanned: rows.length,
    computedAt: new Date().toISOString(),
  };
}

function buildTurnoverConcentration(rows) {
  const list = rows
    .map((r) => ({
      code: String(r.code || '').slice(-6),
      name: cleanName(r.name),
      turnover: num(r.turnover),
      pct: num(r.zdf),
    }))
    .filter((x) => x.code && x.turnover > 0)
    .sort((a, b) => b.turnover - a.turnover);
  const total = list.reduce((sum, x) => sum + x.turnover, 0);
  if (!total) return null;
  const share = (n) => round2(list.slice(0, n).reduce((sum, x) => sum + x.turnover, 0) / total * 100);
  return {
    totalTurnoverWan: Math.round(total),
    top5Share: share(5),
    top10Share: share(10),
    top20Share: share(20),
    top: list.slice(0, 8).map((x) => ({ ...x, share: round2(x.turnover / total * 100) })),
  };
}

function buildMarketStyle(rows, currentZt) {
  const boardOf = (code) => {
    const c = String(code || '').replace(/^(sh|sz|bj)/i, '');
    if (/^(4|8|92)/.test(c)) return '北交所';
    if (/^68[89]/.test(c)) return '科创板';
    if (/^(300|301)/.test(c)) return '创业板';
    return '沪深主板';
  };
  const boards = new Map();
  for (const r of rows) {
    const pct = Number(r.zdf);
    if (!Number.isFinite(pct)) continue;
    const name = boardOf(r.code);
    let b = boards.get(name);
    if (!b) { b = { name, count: 0, up: 0, down: 0, sumPct: 0, turnover: 0 }; boards.set(name, b); }
    b.count++;
    b.sumPct += pct;
    if (pct > 0) b.up++;
    else if (pct < 0) b.down++;
    b.turnover += num(r.turnover);
  }
  const totalTurnover = [...boards.values()].reduce((sum, b) => sum + b.turnover, 0) || 1;
  const ordered = ['沪深主板', '创业板', '科创板', '北交所'];
  const boardList = ordered.map((name) => boards.get(name)).filter(Boolean).map((b) => ({
    name: b.name,
    count: b.count,
    avgPct: round2(b.sumPct / b.count),
    upRatio: round2(b.up / b.count * 100),
    amountShare: round2(b.turnover / totalTurnover * 100),
  }));
  const limit20cm = (currentZt || []).filter((x) => Number(x.pct) >= 19.5).length;
  const zt = currentZt || [];
  const lian = zt.filter((x) => (x.lbc || 1) >= 2).length;
  return { boards: boardList, limit20cm, firstBoardCount: zt.length - lian, lianCount: lian };
}

function buildTenDayCohesion(pools, latestDate, pct10ByCode) {
  const byCode = new Map();
  const bySector = new Map();
  const orderedPools = [...pools].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  for (let pIdx = 0; pIdx < orderedPools.length; pIdx++) {
    const p = orderedPools[pIdx];
    for (const r of p.zt || []) {
      if (!r.code) continue;
      let item = byCode.get(r.code);
      if (!item) {
        item = { code: r.code, symbol: r.symbol || '', name: r.name || r.code, industry: r.industry || '',
          limitDays: 0, limitDates: [], maxLbc: 0, todayLbc: null, isToday: false };
        byCode.set(r.code, item);
      }
      item.limitDays++;
      item.limitDates.push(p.date);
      item.maxLbc = Math.max(item.maxLbc, r.lbc || 1);
      if (p.date === latestDate) {
        item.isToday = true;
        item.todayLbc = r.lbc || 1;
        if (r.industry) item.industry = r.industry;
        if (r.name) item.name = r.name;
      }
      if (r.industry) {
        let sector = bySector.get(r.industry);
        if (!sector) { sector = { name: r.industry, hits: 0, stocks: new Set(), dayHits: Array(orderedPools.length).fill(0) }; bySector.set(r.industry, sector); }
        sector.hits++;
        sector.stocks.add(r.code);
        sector.dayHits[pIdx]++;
      }
    }
  }
  const all = [...byCode.values()].map((x) => ({ ...x, pct10d: pct10ByCode?.get(x.code) ?? null }));
  all.sort((a, b) => b.limitDays - a.limitDays || b.maxLbc - a.maxLbc || (b.pct10d ?? -Infinity) - (a.pct10d ?? -Infinity));
  const leaders = all.slice(0, 10).map((x, i) => ({ ...x, rank: i + 1 }));
  const totalHits = all.reduce((s, x) => s + x.limitDays, 0);
  const top10Hits = leaders.reduce((s, x) => s + x.limitDays, 0);
  const sumRange = (arr, start, end) => arr.slice(start, end).reduce((sum, x) => sum + x, 0);
  const sectors = [...bySector.values()]
    .map((s) => {
      const len = s.dayHits.length;
      const hits3 = sumRange(s.dayHits, Math.max(0, len - 3), len);
      const hits5 = sumRange(s.dayHits, Math.max(0, len - 5), len);
      const prior3 = sumRange(s.dayHits, Math.max(0, len - 6), Math.max(0, len - 3));
      let streak = 0;
      for (let i = len - 1; i >= 0 && s.dayHits[i] > 0; i--) streak++;
      return {
        name: s.name, hits: s.hits, hits3, hits5, stocks: s.stocks.size, streak,
        trend: hits3 > prior3 ? '升温' : hits3 < prior3 ? '降温' : '平稳',
        delta3: hits3 - prior3,
      };
    })
    .sort((a, b) => b.hits - a.hits || b.stocks - a.stocks)
    .slice(0, 8);
  return {
    leaders,
    sectors,
    totalHits,
    top10Hits,
    concentration: totalHits ? round2(top10Hits / totalHits * 100) : null,
  };
}

/* ----------------------------- 汇总快照 ----------------------------- */

let snapshot = null;
let snapshotLoadedAt = 0;
let lastAttemptAt = 0;
let pendingRefresh = null;

function sourceEntry(id, name, status, detail = '') {
  return { id, name, status, detail };
}

function withSource(base, status, detail = '') {
  return { ...base, status, detail };
}

async function buildSnapshot(prev = null) {
  const startedAt = new Date();
  const errors = [];
  const sourceStatus = {};
  let idxBundle = null;
  try {
    idxBundle = await loadIndices();
    sourceStatus.index = { status: idxBundle.indices.some((x) => x.price != null) ? 'ok' : 'stale', detail: '' };
  } catch (err) {
    idxBundle = null;
    sourceStatus.index = { status: prev ? 'stale' : 'error', detail: err?.message || String(err) };
    errors.push(`指数与交易日历：${err?.message || err}`);
  }
  const indices = idxBundle?.indices || prev?.indices || [];
  const resolved = await resolveCalendar(idxBundle?.calendarDates, prev);
  const calendarDates = idxBundle?.calendarDates?.length ? idxBundle.calendarDates : resolved.calendarDates;
  const latestTradeDate = idxBundle?.calendarDates?.length
    ? idxBundle.calendarDates[idxBundle.calendarDates.length - 1]
    : resolved.latestTradeDate;
  const priorDates = calendarDates.filter((d) => d < latestTradeDate);
  const prevTradeDate = priorDates.length ? priorDates[priorDates.length - 1] : addDaysKey(latestTradeDate, -1);

  // 最新交易日的三张池
  let pools = null;
  try {
    pools = await fetchPools(latestTradeDate, { fresh: true });
    sourceStatus.pools = { status: 'ok', detail: `涨停 ${pools.zt.length} · 炸板 ${pools.zb.length} · 跌停 ${pools.dt.length}` };
  } catch (err) {
    sourceStatus.pools = { status: prev ? 'stale' : 'error', detail: err?.message || String(err) };
    errors.push(`涨停池：${err?.message || err}`);
    if (prev) {
      pools = {
        date: prevTradeDate,
        zt: (prev.zt || []).map((x) => ({ ...x, concepts: x.concepts || [] })),
        zb: prev.zb || [],
        dt: prev.dt || [],
      };
    } else {
      pools = { date: latestTradeDate, zt: [], zb: [], dt: [] };
    }
  }

  // 概念标签（涨停原因）
  let zt = pools.zt || [];
  let conceptStats = { fetched: 0, failed: 0, cacheHits: 0, total: zt.length, covered: 0 };
  try {
    const enriched = await enrichZtConcepts(latestTradeDate, zt, { latestDate: latestTradeDate });
    zt = enriched.rows;
    conceptStats = {
      fetched: enriched.fetched,
      failed: enriched.failed,
      cacheHits: enriched.cacheHits,
      total: enriched.total,
      covered: enriched.covered,
    };
    sourceStatus.concepts = {
      status: enriched.failed > 0 ? (enriched.covered ? 'partial' : 'error') : 'ok',
      detail: `覆盖 ${enriched.covered}/${enriched.total} 只`,
    };
  } catch (err) {
    sourceStatus.concepts = { status: 'error', detail: err?.message || String(err) };
    errors.push(`概念标签：${err?.message || err}`);
  }

  // 四份人气/热股榜单
  let hot = { lists: [] };
  try {
    const built = await buildHotLists(prev?.hot?.lists || []);
    hot = { lists: built.lists };
    for (const def of HOT_DEFS) {
      const st = built.status[def.key] || { status: 'error', error: '无数据' };
      sourceStatus[`hot_${def.key}`] = {
        status: st.status === 'ok' ? 'ok' : st.status === 'stale' ? 'stale' : 'error',
        detail: st.error || `${built.lists.find((l) => l.key === def.key)?.items?.length || 0} 只`,
      };
      if (st.status !== 'ok') errors.push(`${def.name}：${st.error || '抓取失败'}`);
    }
  } catch (err) {
    sourceStatus.hot = { status: prev ? 'stale' : 'error', detail: err?.message || String(err) };
    errors.push(`热榜：${err?.message || err}`);
    hot = { lists: prev?.hot?.lists || [] };
  }

  // 概念板块热榜
  let plates = [];
  try {
    plates = await fetchPlates();
    sourceStatus.plates = { status: plates.length ? 'ok' : 'error', detail: `${plates.length} 个概念` };
    if (!plates.length) throw new Error('无数据');
  } catch (err) {
    sourceStatus.plates = { status: prev?.plates?.length ? 'stale' : 'error', detail: err?.message || String(err) };
    plates = prev?.plates || [];
    errors.push(`概念热榜：${err?.message || err}`);
  }

  // 历史（最近十个交易日；同时供 10 日抱团统计使用）
  let history = [];
  let recentPools = [];
  try {
    const win = await buildHistoryWindow(calendarDates, latestTradeDate, { ...pools, zt }, 10);
    history = win.history;
    recentPools = win.pools;
    if (history.length) sourceStatus.history = { status: win.missingDates.length ? 'partial' : 'ok', detail: `${history.length} 个交易日` };
  } catch (err) {
    history = prev?.history || [];
    sourceStatus.history = { status: history.length ? 'stale' : 'error', detail: err?.message || String(err) };
  }

  // 昨日涨停今日表现
  let previousPerformance = null;
  try {
    previousPerformance = await buildPreviousPerformance(calendarDates, latestTradeDate, zt, pools.dt || []);
    const prevOk = previousPerformance && previousPerformance.prevCount && previousPerformance.validQuoteCount > 0;
    sourceStatus.previous = {
      status: prevOk ? (previousPerformance.validQuoteCount === previousPerformance.prevCount && !previousPerformance.quoteError ? 'ok' : 'partial') : 'error',
      detail: previousPerformance?.error || previousPerformance?.quoteError || `${previousPerformance?.validQuoteCount || 0}/${previousPerformance?.prevCount || 0} 只已取到行情`,
    };
  } catch (err) {
    sourceStatus.previous = { status: 'error', detail: err?.message || String(err) };
    previousPerformance = prev?.previousPerformance || null;
    errors.push(`昨日涨停表现：${err?.message || err}`);
  }

  // 全市场涨跌家数（东财涨跌分布，push2ex 域名在海外节点可用）
  let breadth = null;
  try {
    breadth = await fetchMarketBreadth();
    sourceStatus.breadth = {
      status: 'ok',
      detail: `上涨 ${breadth.up} · 下跌 ${breadth.down} · 平盘 ${breadth.flat}`,
    };
  } catch (err) {
    breadth = prev?.breadth || null;
    sourceStatus.breadth = { status: breadth ? 'stale' : 'error', detail: err?.message || String(err) };
    errors.push(`市场涨跌家数：${err?.message || err}`);
  }

  // 近十日涨幅榜（腾讯全市场 zdf_d10）与涨停抱团
  const windowDates = calendarDates.slice(-10);
  const prevTenDay = prev?.tenDay && prev.tenDay.asOf === latestTradeDate ? prev.tenDay : null;
  let tenDay = prevTenDay
    ? { ...prevTenDay, windowDates: prevTenDay.windowDates?.length ? prevTenDay.windowDates : windowDates }
    : { asOf: latestTradeDate, windowStart: windowDates[0] || latestTradeDate, windowEnd: latestTradeDate,
        windowDates, topGainers: [], adjustedShortCount: 0, adjustedShort: [], excludedShortCount: 0, excludedShort: [], scanned: 0 };
  let tencentRows = null;
  try {
    tencentRows = await fetchTencentMarketRows();
    const fresh = await buildTenDayGainers(tencentRows, windowDates, latestTradeDate);
    tenDay = { ...tenDay, ...fresh };
    tenDay.liquidity = buildTurnoverConcentration(tencentRows);
    tenDay.style = buildMarketStyle(tencentRows, zt);
    const unknownCount = fresh.excludedUnknownCount || 0;
    sourceStatus.tenDay = {
      status: fresh.topGainers.length === 10 && !unknownCount ? 'ok' : fresh.topGainers.length ? 'partial' : 'error',
      detail: `扫描 ${fresh.scanned} 只 · 上市初5日数据剔除并重算 ${fresh.adjustedShortCount} 只 · 有效不足2日 ${fresh.excludedShortCount} 只${unknownCount ? ` · ${unknownCount} 只日K核验失败` : ''}`,
    };
    if (unknownCount) errors.push(`10日涨幅榜：${unknownCount} 只候选的日K核验失败${fresh.excludedUnknown?.[0]?.error ? `（${fresh.excludedUnknown[0].error}）` : ''}`);
  } catch (err) {
    sourceStatus.tenDay = {
      status: tenDay.topGainers?.length ? 'stale' : 'error',
      detail: err?.message || String(err),
    };
    errors.push(`10日涨幅榜：${err?.message || err}`);
  }
  try {
    if (!recentPools.length) throw new Error('近10日涨停池暂无可用样本');
    const pct10ByCode = new Map();
    for (const r of tencentRows || []) {
      const pct = Number(r.zdf_d10);
      if (Number.isFinite(pct)) pct10ByCode.set(String(r.code).slice(-6), pct);
    }
    tenDay.cohesion = buildTenDayCohesion(recentPools, latestTradeDate, pct10ByCode);
    sourceStatus.cohesion = {
      status: 'ok',
      detail: `${tenDay.cohesion.leaders.length} 只 · 涨停样本 ${tenDay.cohesion.totalHits} 次`,
    };
  } catch (err) {
    tenDay.cohesion = tenDay.cohesion || prevTenDay?.cohesion || null;
    sourceStatus.cohesion = { status: tenDay.cohesion ? 'stale' : 'error', detail: err?.message || String(err) };
    errors.push(`10日涨停抱团：${err?.message || err}`);
  }

  const sources = [
    withSource({ id: 'index', name: '主要指数与交易日历' }, sourceStatus.index?.status || 'error', sourceStatus.index?.detail || ''),
    withSource({ id: 'pools', name: '东财涨停 / 炸板 / 跌停池' }, sourceStatus.pools?.status || 'error', sourceStatus.pools?.detail || ''),
    withSource({ id: 'concepts', name: '东财个股概念' }, sourceStatus.concepts?.status || 'error', sourceStatus.concepts?.detail || ''),
    withSource({ id: 'ths_h1', name: '同花顺热股 · 1小时' }, sourceStatus.hot_ths_h1?.status || 'error', sourceStatus.hot_ths_h1?.detail || ''),
    withSource({ id: 'ths_24h', name: '同花顺热股 · 24小时' }, sourceStatus.hot_ths_24h?.status || 'error', sourceStatus.hot_ths_24h?.detail || ''),
    withSource({ id: 'em_hot', name: '东方财富人气榜' }, sourceStatus.hot_em?.status || 'error', sourceStatus.hot_em?.detail || ''),
    withSource({ id: 'xq_hot', name: '雪球热股榜' }, sourceStatus.hot_xq?.status || 'error', sourceStatus.hot_xq?.detail || ''),
    withSource({ id: 'plates', name: '同花顺概念热榜' }, sourceStatus.plates?.status || 'error', sourceStatus.plates?.detail || ''),
    withSource({ id: 'history', name: '近10日涨停情绪轨迹' }, sourceStatus.history?.status || 'error', sourceStatus.history?.detail || ''),
    withSource({ id: 'previous', name: '昨日涨停接力表现' }, sourceStatus.previous?.status || 'error', sourceStatus.previous?.detail || ''),
    withSource({ id: 'breadth', name: '全市场涨跌家数' }, sourceStatus.breadth?.status || 'error', sourceStatus.breadth?.detail || ''),
    withSource({ id: 'tenDay', name: '近10日涨幅榜（腾讯全市场）' }, sourceStatus.tenDay?.status || 'error', sourceStatus.tenDay?.detail || ''),
    withSource({ id: 'cohesion', name: '近10日涨停抱团' }, sourceStatus.cohesion?.status || 'error', sourceStatus.cohesion?.detail || ''),
  ];

  const monthDay = `${latestTradeDate.slice(4, 6)}-${latestTradeDate.slice(6, 8)}`;
  const meta = {
    version: '1.3.0',
    generatedAt: startedAt.toISOString(),
    latestTradeDate,
    prevTradeDate,
    calendarDates: calendarDates.slice(-90),
    archiveStartDate: calendarDates[0] || latestTradeDate,
    market: marketPhase(startedAt),
    sources,
    warnings: errors,
    dataLabel: `${monthDay} 收盘`,
    conceptStats,
  };

  return {
    meta,
    indices,
    zt: zt.map((x) => ({ ...x, limitUp: true })),
    zb: pools.zb || [],
    dt: pools.dt || [],
    hot,
    plates,
    previousPerformance,
    history,
    breadth,
    tenDay,
  };
}

async function loadInitialSnapshot() {
  try {
    const raw = await fsp.readFile(SNAPSHOT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.meta && Array.isArray(parsed.zt)) {
      snapshot = parsed;
      snapshotLoadedAt = Date.now();
      lastAttemptAt = Date.parse(parsed.meta.generatedAt) || 0;
      return true;
    }
  } catch {}
  return false;
}

async function saveSnapshot(data) {
  try {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    await fsp.writeFile(SNAPSHOT_FILE, JSON.stringify(data), 'utf8');
  } catch (err) {
    console.warn('[snapshot] 写入失败：', err.message);
  }
}

function ttlNow() {
  return marketPhase().isLive ? TTL_LIVE_MS : TTL_IDLE_MS;
}

async function refreshSnapshot(force = false) {
  const now = Date.now();
  // 公网访问时避免恶意或误触发的连续强制刷新打爆上游；5 秒内重复 force 会自动降级为普通请求。
  if (force && now - lastAttemptAt < 5000) force = false;
  if (!force && snapshot && now - lastAttemptAt < ttlNow() && now > lastAttemptAt) return snapshot;
  if (pendingRefresh) return pendingRefresh;
  pendingRefresh = (async () => {
    lastAttemptAt = Date.now();
    try {
      const next = await buildSnapshot(snapshot);
      snapshot = next;
      await saveSnapshot(next);
      await persistConceptCache();
      return next;
    } catch (err) {
      console.error('[refresh] 全量刷新失败：', err);
      if (snapshot) {
        snapshot.meta.warnings = [...(snapshot.meta.warnings || []), `刷新失败，继续展示上次快照：${err.message}`];
        return snapshot;
      }
      throw err;
    } finally {
      pendingRefresh = null;
    }
  })();
  return pendingRefresh;
}

async function getDayBundle(dateKey) {
  if (!/^\d{8}$/.test(dateKey)) throw Object.assign(new Error('日期格式应为 YYYYMMDD'), { statusCode: 400 });
  if (!snapshot?.meta?.latestTradeDate) await refreshSnapshot(false);
  const meta = snapshot.meta;
  if (dateKey > meta.latestTradeDate) {
    throw Object.assign(new Error('所选日期晚于最新可用交易日'), { statusCode: 400 });
  }
  const known = Array.isArray(meta.calendarDates) && meta.calendarDates.includes(dateKey);
  if (!known && meta.archiveStartDate && dateKey >= meta.archiveStartDate) {
    return {
      date: dateKey,
      nonTrading: true,
      zt: [],
      zb: [],
      dt: [],
      note: '该日期不是交易日，请选择交易日。',
    };
  }
  if (dateKey === meta.latestTradeDate) {
    return {
      date: dateKey,
      nonTrading: false,
      zt: snapshot.zt || [],
      zb: snapshot.zb || [],
      dt: snapshot.dt || [],
      isLatest: true,
    };
  }
  let pools;
  try {
    pools = await fetchPools(dateKey);
  } catch (err) {
    throw Object.assign(new Error(`历史交易日数据获取失败：${err.message}`), { statusCode: 502 });
  }
  let zt = pools.zt || [];
  let ztEnriched = zt;
  try {
    const enriched = await enrichZtConcepts(dateKey, zt, { latestDate: meta.latestTradeDate });
    ztEnriched = enriched.rows;
    await persistConceptCache();
  } catch {}
  return {
    date: dateKey,
    nonTrading: false,
    isLatest: false,
    zt: ztEnriched,
    zb: pools.zb || [],
    dt: pools.dt || [],
  };
}

/* ----------------------------- HTTP 服务 ----------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  const req = res.req;
  const acceptsGzip = req && /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
  if (acceptsGzip && body.length > 1024) {
    const gz = zlib.gzipSync(Buffer.from(body), { level: 6 });
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Encoding': 'gzip',
      'Content-Length': gz.length,
      'Vary': 'Accept-Encoding',
      'Cache-Control': 'no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(gz);
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

async function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  try {
    rel = decodeURIComponent(rel);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  const abs = path.resolve(PUBLIC_DIR, '.' + rel);
  if (abs !== PUBLIC_DIR && !abs.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let stat;
  try {
    stat = await fsp.stat(abs);
    if (!stat.isFile()) throw new Error('not file');
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 · 未找到资源');
    return;
  }
  const ext = path.extname(abs).toLowerCase();
  const body = await fsp.readFile(abs);
  const compressible = ['.html', '.css', '.js', '.mjs', '.json', '.svg'].includes(ext);
  const acceptsGzip = /\bgzip\b/i.test(req.headers['accept-encoding'] || '');
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Content-Length': body.length,
    'Cache-Control': ['.html', '.css', '.js'].includes(ext) ? 'no-cache' : 'public, max-age=3600',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  };
  if (ext === '.html') {
    headers['Content-Security-Policy'] =
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self' data:; base-uri 'self'; form-action 'self'";
  }
  if (compressible && acceptsGzip && body.length > 512) {
    const gz = zlib.gzipSync(body, { level: 8 });
    res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length, 'Vary': 'Accept-Encoding' });
    if (req.method === 'HEAD') return res.end();
    return res.end(gz);
  }
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  res.end(body);
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || '127.0.0.1'}`);
  const p = url.pathname;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  try {
    if (p === '/api/health' || p === '/api/status') {
      return sendJson(res, 200, {
        ok: true,
        service: 'tide-terminal',
        version: '1.3.0',
        generatedAt: snapshot?.meta?.generatedAt || null,
        latestTradeDate: snapshot?.meta?.latestTradeDate || null,
        snapshotAgeSeconds: snapshot ? Math.round((Date.now() - Date.parse(snapshot.meta.generatedAt)) / 1000) : null,
        refreshing: Boolean(pendingRefresh),
      });
    }
    if (p === '/api/bootstrap') {
      const force = url.searchParams.get('force') === '1';
      const data = await refreshSnapshot(force);
      return sendJson(res, 200, { ok: true, data });
    }
    if (p === '/api/day') {
      const iso = url.searchParams.get('date') || '';
      const key = /^\d{8}$/.test(iso) ? iso : keyFromIso(iso);
      if (!key) return sendJson(res, 400, { ok: false, error: '缺少或无效的 date 参数，应为 YYYY-MM-DD 或 YYYYMMDD' });
      const data = await getDayBundle(key);
      return sendJson(res, 200, { ok: true, data });
    }
    if (p === '/api/watch') {
      const raw = url.searchParams.get('symbols') || '';
      const symbols = raw.split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^(SH|SZ|BJ)\d{6}$/.test(s)).slice(0, 80);
      if (!symbols.length) return sendJson(res, 200, { ok: true, data: [] });
      const q = await fetchQuotes(symbols);
      const data = [...q.values()].map((x) => ({
        ...x,
        symbol: [...symbols].find((s) => s.endsWith(x.code)) || symbolFromCode(x.code),
      }));
      return sendJson(res, 200, { ok: true, data });
    }
    return await serveStatic(req, res, p);
  } catch (err) {
    console.error(`[http] ${p}`, err);
    if (p.startsWith('/api/')) return sendJson(res, err.statusCode || 500, { ok: false, error: err?.message || String(err) });
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('500 · 服务暂时不可用');
  }
}

async function main() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await loadConceptCache();
  await loadInitialSnapshot();
  if (!snapshot || Date.now() - Date.parse(snapshot.meta.generatedAt) > ttlNow()) {
    try {
      await refreshSnapshot(true);
    } catch (err) {
      console.error('[startup] 首次数据抓取失败：', err.message);
    }
  }
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      console.error('[unhandled]', err);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  server.listen(PORT, HOST, () => {
    console.log(`\n  Zhang Baofeng · 短线情绪终端`);
    if (HOST === '0.0.0.0' || HOST === '::') {
      console.log(`  本机： http://127.0.0.1:${PORT}`);
      const lan = [];
      for (const addrs of Object.values(os.networkInterfaces())) {
        for (const addr of addrs || []) {
          if (addr.family === 'IPv4' && !addr.internal) lan.push(addr.address);
        }
      }
      for (const ip of [...new Set(lan)]) console.log(`  手机（同一 Wi-Fi）： http://${ip}:${PORT}`);
    } else {
      console.log(`  ➜  http://${HOST}:${PORT}`);
    }
    console.log('');
    console.log(`  最新交易日：${snapshot?.meta?.latestTradeDate || '—'}  |  自动刷新：交易时段 15s / 非交易时段 5min\n`);
  });
  // 保持快照预热：本地/隧道场景下没有访客时也在后台刷新。
  // Render 等按流量计费的云主机不能空转抓取，云端由页面请求按需刷新，省出站流量。
  const cloudHosted = Boolean(process.env.RENDER) || Boolean(process.env.RENDER_EXTERNAL_URL);
  if (!cloudHosted && process.env.TIDE_NO_WARM !== '1') {
    const keepWarm = setInterval(() => {
      if (pendingRefresh || !snapshot) return;
      if (Date.now() - lastAttemptAt < 15000) return;
      const ttl = ttlNow();
      const age = Date.now() - Date.parse(snapshot.meta.generatedAt);
      const threshold = ttl > 60000 ? ttl - 60000 : ttl * 0.8;
      if (age >= threshold) refreshSnapshot(true).catch(() => {});
    }, 5000);
    if (typeof keepWarm.unref === 'function') keepWarm.unref();
  }
  const shutdown = () => {
    persistConceptCache().finally(() => server.close(() => process.exit(0)));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { main, refreshSnapshot, buildSnapshot, snapshot, loadInitialSnapshot, loadConceptCache };
