import {
  HOT_META,
  DEFAULT_WEIGHTS,
  WEIGHT_PRESETS,
  computeModel,
  computeWeightsSummary,
  themeSignal,
  escapeHtml as esc,
  fmtPct,
  fmtPlainPct,
  pctClass,
  fmtPrice,
  fmtMoney,
  fmtHeat,
  fmtTime,
  keyFromIso,
  isoFromKey,
  fmtDateKey,
  fmtGenerated,
  fmtGeneratedDate,
  weekdayFromKey,
  clamp,
  MODEL_VERSION,
} from './model.js';
import { icon, logoMark } from './icons.js';

// GitHub Pages 上由 GitHub Actions 定时生成 data/bootstrap.json；本地仍走实时 API。
const STATIC_MODE = document.querySelector('meta[name="tide-static"]')?.content === 'true';
function staticDataUrl(rel) { return new URL(`data/${rel}`, location.href).href; }

/* ==========================================================================
   State & persistence
   ========================================================================== */

const LS = {
  theme: 'tide.theme.v1',
  weights: 'tide.weights.v1',
  watch: 'tide.watchlist.v1',
  auto: 'tide.auto.v1',
  alerts: 'tide.alerts.v1',
};

function readStored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStored(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function loadStoredWeights() {
  const fallback = { ...DEFAULT_WEIGHTS };
  try {
    const raw = JSON.parse(readStored(LS.weights) || 'null');
    if (!raw || typeof raw !== 'object') return fallback;
    const out = {};
    for (const m of HOT_META) out[m.key] = clamp(Number(raw[m.key] ?? m.defaultWeight), 0, 100);
    if (!Number.isFinite(Number(raw.ths_h1)) && !Number.isFinite(Number(raw.ths_24h)) && !Number.isFinite(Number(raw.em)) && !Number.isFinite(Number(raw.xq))) {
      return fallback;
    }
    return out;
  } catch {
    return fallback;
  }
}

function loadStoredWatchlist() {
  try {
    const raw = JSON.parse(readStored(LS.watch) || '[]');
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (!item) continue;
      const code = typeof item === 'string' ? item : String(item.code || '');
      if (!/^\d{6}$/.test(code) || seen.has(code)) continue;
      seen.add(code);
      out.push({
        code,
        symbol: String(item.symbol || ''),
        name: String(item.name || code),
      });
    }
    return out;
  } catch {
    return [];
  }
}

function savedTheme() {
  const t = readStored(LS.theme);
  return t === 'dark' ? 'dark' : 'light';
}

const VIEW_META = {
  overview: { eyebrow: 'MARKET OVERVIEW', title: '市场全景', sub: '一屏看懂情绪温度、赚钱效应与主线方向' },
  limitup: { eyebrow: 'LIMIT-UP LADDER', title: '涨停梯队', sub: '封板质量、连板高度、涨停原因与历史回看' },
  hot: { eyebrow: 'HOT RANKING', title: '人气热榜', sub: '同花顺、东方财富、雪球四榜合一，自定义你的热度权重' },
  radar: { eyebrow: 'RESONANCE RADAR', title: '共振雷达', sub: '涨停 × 人气，多榜共振与分歧一网打尽' },
  themes: { eyebrow: 'THEME MAP', title: '主线题材', sub: '把概念热度、涨停家数与热榜人气放进同一张地图' },
  decade: { eyebrow: 'TEN-DAY REVIEW', title: '十日复盘', sub: '近10日涨幅前十、涨停抱团与承接体检' },
  watchlist: { eyebrow: 'MY WATCHLIST', title: '自选观察', sub: '把值得跟踪的标的放进同一个视野' },
  method: { eyebrow: 'METHODOLOGY', title: '数据与方法', sub: '数据口径、指标定义与更新机制，全部透明可查' },
};

const state = {
  data: null,
  view: 'overview',
  theme: savedTheme(),
  weights: loadStoredWeights(),
  watchlist: loadStoredWatchlist(),
  watchQuotes: new Map(),
  auto: readStored(LS.auto) !== '0',
  alerts: readStored(LS.alerts) !== '0',
  lastDelta: null,
  loading: false,
  nextRefreshAt: 0,
  modal: null,
  drawerCode: null,
  searchQuery: '',
  searchIndex: 0,
  searchResultCodes: [],
  mobileShown: 20,
  limit: {
    date: null, // null 代表最新交易日
    pool: 'zt',
    filter: 'all',
    query: '',
    sortKey: 'lbc',
    sortDir: -1,
    day: null,
    cache: {},
    loading: false,
    error: '',
    requestToken: 0,
  },
  hot: {
    source: 'comp',
    filter: 'all',
    query: '',
    sortKey: 'score',
    sortDir: -1,
  },
  radar: {
    tab: 'double',
    scope: 'strong',
    query: '',
    sortKey: 'score',
    sortDir: -1,
  },
  themes: {
    query: '',
    filter: 'all',
    sortKey: 'limitCount',
    sortDir: -1,
  },
};

let M = null;
const mobileCardsMedia = window.matchMedia('(max-width: 820px)');
function useMobileCards() { return mobileCardsMedia.matches; }

/* ==========================================================================
   Small helpers
   ========================================================================== */

function shanghaiNow() {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(new Date()).filter((x) => x.type !== 'literal').map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute), s: Number(p.second) };
}

function currentPhase() {
  const p = shanghaiNow();
  const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  const mins = p.h * 60 + p.min;
  if (dow === 0 || dow === 6) return { code: 'weekend', label: '周末休市', isLive: false };
  if (mins < 9 * 60 + 15) return { code: 'preopen', label: '未开盘', isLive: false };
  if (mins < 9 * 60 + 30) return { code: 'auction', label: '集合竞价', isLive: true };
  if (mins <= 11 * 60 + 30) return { code: 'trading', label: '交易中', isLive: true };
  if (mins < 13 * 60) return { code: 'lunch', label: '午间休市', isLive: false };
  if (mins <= 15 * 60 + 5) return { code: 'trading', label: '交易中', isLive: true };
  return { code: 'closed', label: '已收盘', isLive: false };
}

function isTradingNow() { return currentPhase().isLive; }

function refreshInterval() { return STATIC_MODE ? 300000 : (isTradingNow() ? 30000 : 300000); }

function isWatched(code) {
  return state.watchlist.some((w) => w.code === code);
}

function isCustomWeights() {
  return HOT_META.some((m) => Math.round(Number(state.weights[m.key] ?? 0)) !== m.defaultWeight);
}

function closeSidebar() {
  document.body.classList.remove('sidebar-open');
}

function syncBodyLock() {
  document.body.classList.toggle('no-scroll', Boolean(state.modal || state.drawerCode));
}

function parseHash() {
  const h = location.hash.replace(/^#\/?/, '').split('?')[0];
  return VIEW_META[h] ? h : 'overview';
}

function refreshModel() {
  M = computeModel(state.data, state.weights);
}

function resolveStock(code) {
  if (!M) return null;
  const found = M.allByCode.get(code);
  if (found) return found;
  const q = state.watchQuotes.get(code);
  const w = state.watchlist.find((x) => x.code === code);
  if (!q && !w) return null;
  return {
    code,
    symbol: w?.symbol || q?.symbol || '',
    name: q?.name || w?.name || code,
    pct: q?.pct ?? null,
    price: q?.price ?? null,
    isHot: false,
    limitUp: false,
    isBroken: false,
    isLimitDown: false,
    appear: 0,
    concepts: [],
    ranks: {},
    pcts: {},
    metas: {},
  };
}

function showToast(message, type = 'info') {
  const root = document.getElementById('toastRoot');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 240);
  }, 3600);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function starButton(code, extra = '') {
  const on = isWatched(code);
  return `<button type="button" class="star-btn ${on ? 'on' : ''} ${extra}" data-action="toggle-watch" data-code="${esc(code)}" aria-label="${on ? '移出自选' : '加入自选'}" aria-pressed="${on}" title="${on ? '移出自选观察' : '加入自选观察'}">${icon('star', 15)}</button>`;
}

function stockNameButton(code, name) {
  return `<button type="button" class="stock-name" data-action="open-stock" data-code="${esc(code)}">${esc(name)}</button>`;
}

function stockBadges(stock, context = 'hot') {
  if (!stock) return '';
  const bits = [];
  if (stock.isLimitDown) {
    bits.push(`<span class="badge green">跌停${stock.days > 1 ? ' ' + stock.days + '天' : ''}</span>`);
  } else if (stock.limitUp) {
    if (context === 'ladder') {
      bits.push(`<span class="badge ${stock.lbc >= 2 ? 'red' : 'neutral'}">${esc(stock.lbc >= 2 ? (stock.highDays || stock.lbc + '连板') : '首板')}</span>`);
    } else if (context === 'hot' || context === 'radar') {
      bits.push(`<span class="badge red">${stock.lbc >= 2 ? esc(stock.highDays || stock.lbc + '连板') : '涨停'}</span>`);
    } else {
      bits.push(`<span class="badge ${stock.lbc >= 2 ? 'red' : 'neutral'}">${esc(stock.highDays || '首板')}</span>`);
    }
    if (stock.isOneWord) bits.push('<span class="badge blue">一字</span>');
    if ((stock.zbc || 0) > 0) bits.push(`<span class="badge amber">炸${stock.zbc}次</span>`);
  } else if (stock.isBroken) {
    bits.push(`<span class="badge amber">炸板${stock.zbc ? ' ' + stock.zbc + '次' : ''}</span>`);
  }
  if (context === 'radar' && M.nLists > 1 && stock.appear >= M.nLists) bits.push('<span class="badge gold">全榜</span>');
  return bits.join('');
}

function dotGrid(appear) {
  let s = '<span class="dot-grid" aria-label="在榜 ' + appear + ' 个">';
  for (const meta of HOT_META) {
    const on = (M.lists.find((l) => l.key === meta.key) && appear > 0);
    // 点阵只表达广度；具体哪几张榜见 srank-grid。
  }
  const n = Math.max(1, M.nLists);
  for (let i = 0; i < M.nLists; i++) s += `<i class="${i < appear ? 'on' : ''}"></i>`;
  s += '</span>';
  return s;
}

function sourceRankGrid(stock) {
  return `<div class="srank-grid">${HOT_META.map((m) => {
    const r = stock.ranks?.[m.key];
    const hasList = M.listByKey?.has(m.key);
    return `<span class="srank ${r ? 'on' : 'miss'}" style="--c:${m.color}" title="${esc(m.name)}${r ? ' · 第 ' + r + ' 名' : (hasList ? ' · 未上榜' : ' · 本次未获取')}"><small>${m.tiny}</small><b>${r ?? '—'}</b></span>`;
  }).join('')}</div>`;
}

function scoreBar(score) {
  const safe = clamp(Number(score) || 0, 0, 100);
  return `<div class="score-cell"><div class="score-track"><i class="score-fill" style="width:${Math.max(3, safe)}%"></i></div><b>${safe.toFixed(1)}</b></div>`;
}

function conceptNames(stock, max = 3) {
  if (!stock || !Array.isArray(stock.concepts) || !stock.concepts.length) return stock?.industry || '—';
  return stock.concepts.slice(0, max).map((c) => c.name).join(' · ');
}

function conceptInline(stock) {
  const list = stock?.concepts || [];
  if (!list.length) return '<span class="concept-inline muted">—</span>';
  const names = list.slice(0, 3).map((c) => c.name);
  const title = list.slice(0, 10).map((c) => c.name).join(' / ');
  const extra = list.length > 3 ? `<span class="muted"> +${list.length - 3}</span>` : '';
  return `<span class="concept-inline" title="${esc(title)}">${esc(names.join(' · '))}${extra}</span>`;
}

function sortRows(rows, key, dir) {
  return rows.slice().sort((a, b) => {
    let av = a[key];
    let bv = b[key];
    if (key === 'name') {
      av = a.name || '';
      bv = b.name || '';
    }
    if (av == null && bv == null) return 0;
    if (av == null) return 1;
    if (bv == null) return -1;
    if (typeof av === 'string' || typeof bv === 'string') return String(av).localeCompare(String(bv), 'zh') * dir;
    return (Number(av) - Number(bv)) * dir;
  });
}

function rerenderViewKeepFocus(inputId) {
  const old = document.getElementById(inputId);
  const start = old?.selectionStart;
  const end = old?.selectionEnd;
  renderView();
  const el = document.getElementById(inputId);
  if (el) {
    el.focus({ preventScroll: true });
    if (start != null && typeof el.setSelectionRange === 'function') {
      try { el.setSelectionRange(start, end); } catch {}
    }
  }
}

/* ==========================================================================
   Chrome: sidebar / topbar
   ========================================================================== */

const NAV_ITEMS = [
  { view: 'overview', label: '市场全景', ic: 'grid' },
  { view: 'limitup', label: '涨停梯队', ic: 'ladder' },
  { view: 'hot', label: '人气热榜', ic: 'flame' },
  { view: 'radar', label: '共振雷达', ic: 'radar' },
  { view: 'themes', label: '主线题材', ic: 'layers' },
  { view: 'decade', label: '十日复盘', ic: 'calendar' },
  { view: 'watchlist', label: '自选观察', ic: 'star' },
  { view: 'method', label: '数据与方法', ic: 'book' },
];

function navBadge(view) {
  if (!M) return '';
  if (view === 'limitup') return M.stats.ztCount;
  if (view === 'hot') return M.stats.hotCount;
  if (view === 'radar') return M.stats.limitHotStrong;
  if (view === 'themes') return M.themeStats.doubleDrive;
  if (view === 'watchlist') return state.watchlist.length || '';
  return '';
}

function renderSidebar() {
  const el = document.getElementById('sidebar');
  if (!el || !M) return;
  const s = M.stats;
  const meta = M.meta;
  const okSources = (meta.sources || []).filter((x) => x.status === 'ok').length;
  const totalSources = (meta.sources || []).length || 0;
  const hasWarn = (meta.warnings || []).length > 0 || okSources < totalSources;
  const healthCls = hasWarn ? (okSources >= Math.max(1, totalSources - 3) ? 'warn' : 'error') : '';
  el.innerHTML = `
    <a class="side-brand" href="#overview" aria-label="Zhang Baofeng 首页">
      ${logoMark(42)}
      <span class="brand-copy"><span class="brand-name">Zhang Baofeng</span><span class="brand-sub">SENTIMENT TERMINAL</span></span>
    </a>
    <div class="side-caption">A 股短线情绪驾驶舱<br />人气 × 涨停 × 共振，一屏看清潮向</div>
    <div class="nav-label">工作台</div>
    <nav class="side-nav">
      ${NAV_ITEMS.map((n) => {
        const badge = navBadge(n.view);
        return `<a class="nav-item ${state.view === n.view ? 'active' : ''}" href="#${n.view}" data-nav="${n.view}">
          <span class="nav-ico">${icon(n.ic, 18)}</span>
          <span class="nav-text">${n.label}</span>
          ${badge !== '' ? `<span class="nav-badge">${badge}</span>` : ''}
        </a>`;
      }).join('')}
    </nav>
    <div class="side-spacer"></div>
    <div class="side-tools">
      <button type="button" class="side-weight-btn" data-action="open-weights">
        ${icon('sliders', 15)}<span>热度权重设置</span>${isCustomWeights() ? '<i class="custom-dot" title="已使用自定义权重"></i>' : ''}
      </button>
      <button type="button" class="side-weight-btn side-alert-btn ${state.alerts ? 'on' : ''}" data-action="toggle-alerts" aria-pressed="${state.alerts}" title="仅在页面打开时提醒自选股异动">
        ${icon('alert', 15)}<span>自选异动提醒 · ${state.alerts ? '开' : '关'}</span><i class="alert-led"></i>
      </button>
    </div>
    <section class="side-brief" aria-label="当日快照">
      <div class="side-brief-head"><span>今日快照</span><b>${fmtDateKey(meta.latestTradeDate)}</b></div>
      <div class="side-brief-main">
        <strong>${s.ztCount}</strong><span>涨停</span>
        <em>跌停 ${s.dtCount}<br />炸板 ${s.zbCount}</em>
      </div>
      <div class="side-bar"><i style="width:${clamp(s.sealRate ?? 0, 0, 100)}%"></i></div>
      <div class="side-brief-stats">
        <span>封板率 <b>${s.sealRate == null ? '—' : s.sealRate.toFixed(1) + '%'}</b></span>
        <span>最高 <b>${s.maxLbc} 板</b></span>
        <span>连板 <b>${s.lianCount}</b></span>
      </div>
    </section>
    <div class="side-health ${healthCls}">
      <span class="status-dot"></span>
      <div>数据源 ${okSources}/${totalSources} 正常
        <small>${hasWarn ? '部分来源使用快照，可稍后刷新' : '更新于 ' + fmtGenerated(meta.generatedAt)}</small>
      </div>
    </div>
  `;
}

function renderTopbar() {
  const el = document.getElementById('topbar');
  if (!el || !M) return;
  const vm = VIEW_META[state.view] || VIEW_META.overview;
  const phase = currentPhase();
  const meta = M.meta;
  el.innerHTML = `
    <button type="button" class="icon-btn mobile-menu" data-action="toggle-sidebar" aria-label="打开导航">${icon('menu', 18)}</button>
    <div class="page-heading">
      <span class="eyebrow">${vm.eyebrow}</span>
      <div class="title-row">
        <h1 class="page-title">${vm.title}</h1>
        <span class="page-sub">${vm.sub}</span>
      </div>
    </div>
    <div class="top-actions">
      <button type="button" class="search-trigger" data-action="open-search" aria-label="搜索股票或概念">
        ${icon('search', 16)}<span>搜索股票 / 概念</span><kbd>/</kbd>
      </button>
      <div class="phase-chip" title="交易时段按上海时间判断">
        <span class="status-dot ${phase.isLive ? 'live' : phase.code}"></span>
        <span class="phase-state">${phase.label}</span>
        <span class="phase-date">${fmtDateKey(meta.latestTradeDate, { short: true })} 收盘</span>
      </div>
      <button type="button" class="ghost-btn auto-btn ${state.auto ? '' : 'paused'}" data-action="toggle-auto" aria-pressed="${state.auto}" title="${state.auto ? '点击暂停自动刷新' : '点击开启自动刷新'}">
        <span class="auto-led"></span><span class="auto-label">自动</span><span class="auto-countdown" id="autoCountdown">--:--</span>
      </button>
      <button type="button" class="icon-btn" data-action="open-weights" aria-label="热度权重设置" title="热度权重设置">${icon('sliders', 17)}</button>
      <button type="button" class="icon-btn" data-action="toggle-theme" aria-label="切换明暗主题" title="切换明暗主题">${icon(state.theme === 'light' ? 'moon' : 'sun', 17)}</button>
      <button type="button" class="primary-btn" data-action="refresh" ${state.loading ? 'disabled' : ''} aria-label="刷新数据">
        ${icon('refresh', 15, state.loading ? 'spin' : '')}<span>${state.loading ? '刷新中' : '刷新'}</span>
      </button>
    </div>
  `;
  document.title = `${vm.title} · Zhang Baofeng`;
  updateCountdown();
}

function updateCountdown() {
  const el = document.getElementById('autoCountdown');
  if (!el) return;
  if (!state.auto) { el.textContent = '已暂停'; return; }
  if (!state.nextRefreshAt) { el.textContent = '--:--'; return; }
  const sec = Math.max(0, Math.ceil((state.nextRefreshAt - Date.now()) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  el.textContent = `${mm}:${ss}`;
}

const MOBILE_TABS = [
  { view: 'overview', label: '全景', ic: 'grid' },
  { view: 'limitup', label: '涨停', ic: 'ladder' },
  { view: 'hot', label: '热榜', ic: 'flame' },
  { view: 'radar', label: '雷达', ic: 'radar' },
  { view: 'themes', label: '题材', ic: 'layers' },
];

function renderMobileTabbar() {
  const el = document.getElementById('mobileTabbar');
  if (!el) return;
  const moreActive = ['watchlist', 'method'].includes(state.view);
  el.innerHTML = `
    ${MOBILE_TABS.map((t) => `<a class="mtab ${state.view === t.view ? 'active' : ''}" href="#${t.view}" ${state.view === t.view ? 'aria-current="page"' : ''}>${icon(t.ic, 20)}<span>${t.label}</span></a>`).join('')}
    <button type="button" class="mtab ${moreActive ? 'active' : ''}" data-action="toggle-sidebar" aria-label="打开更多导航">${icon('menu', 20)}<span>更多</span></button>
  `;
}

function renderAll() {
  if (!M) return;
  document.documentElement.dataset.theme = state.theme;
  renderSidebar();
  renderTopbar();
  renderMobileTabbar();
  renderView();
  renderDrawer();
  renderModal();
  syncBodyLock();
}

/* ==========================================================================
   Overview
   ========================================================================== */

function gaugeSvg(score) {
  const s = clamp(Number(score) || 0, 0, 100);
  const r = 138;
  const c = 180;
  const cy = 180;
  const len = Math.PI * r;
  const angle = Math.PI * (1 - s / 100);
  const dotX = c + r * Math.cos(angle);
  const dotY = cy - r * Math.sin(angle);
  return `<svg class="gauge-svg" viewBox="0 0 360 220" role="img" aria-label="情绪温度 ${s} 分，满分 100">
    <defs>
      <linearGradient id="gaugeGrad" x1="42" y1="0" x2="318" y2="0" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#3ea08e"/><stop offset=".52" stop-color="#e0b25e"/><stop offset="1" stop-color="#e45644"/>
      </linearGradient>
    </defs>
    <path d="M42 180 A138 138 0 0 1 318 180" fill="none" stroke="rgba(255,255,255,.115)" stroke-width="15" stroke-linecap="round"/>
    <path d="M42 180 A138 138 0 0 1 318 180" fill="none" stroke="url(#gaugeGrad)" stroke-width="15" stroke-linecap="round" stroke-dasharray="${Math.max(0.1, (s / 100) * len).toFixed(1)} 999"/>
    <circle cx="${dotX.toFixed(1)}" cy="${dotY.toFixed(1)}" r="6" fill="#fbf2e2" stroke="#1a2a3e" stroke-width="3"/>
    <text x="180" y="148" text-anchor="middle" class="gauge-value">${s}</text>
    <text x="180" y="171" text-anchor="middle" class="gauge-label">情绪温度 / 100</text>
    <text x="42" y="211" text-anchor="middle" class="gauge-tick">0</text>
    <text x="180" y="211" text-anchor="middle" class="gauge-tick">50</text>
    <text x="318" y="211" text-anchor="middle" class="gauge-tick">100</text>
  </svg>`;
}

function sparkline(values, cls) {
  const vals = (values || []).map(Number).filter(Number.isFinite);
  if (vals.length < 2) return '';
  const w = 60, h = 26, pad = 2;
  const min = Math.min(...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals.map((v, i) => [pad + (i / (vals.length - 1)) * (w - pad * 2), h - 3 - ((v - min) / span) * (h - 6)]);
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const area = `${d} L${w - pad} ${h} L${pad} ${h} Z`;
  const color = cls === 'up' ? 'var(--red)' : cls === 'down' ? 'var(--green)' : 'var(--muted)';
  return `<svg class="index-spark" viewBox="0 0 60 26" preserveAspectRatio="none" aria-hidden="true" style="color:${color}"><path d="${area}" fill="currentColor" opacity=".08"/><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function kpiCard({ label, valueHtml, sub, accent = 'var(--red)', iconName = 'activity' }) {
  return `<div class="kpi-card" style="--accent:${accent}">
    <div class="kpi-label">${icon(iconName, 12)}<span>${esc(label)}</span></div>
    <div class="kpi-value">${valueHtml}</div>
    <div class="kpi-sub">${sub || '&nbsp;'}</div>
  </div>`;
}

function fmtTurnover(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (n >= 1e12) return (n / 1e12).toFixed(2) + '万亿';
  if (n >= 1e8) return (n / 1e8).toFixed(0) + '亿';
  return fmtMoney(n);
}

function renderCycleStrip() {
  const c = M.cycle;
  if (!c) return '';
  return `<section class="card cycle-strip cycle-${esc(c.key)}" aria-label="情绪周期阶段">
    <div class="cycle-strip-copy">
      <span class="section-kicker">EMOTION CYCLE · 情绪周期</span>
      <div class="cycle-title">
        <span class="cycle-pill ${esc(c.key)}">${esc(c.label)}</span>
        <p>${esc(c.description)}</p>
      </div>
    </div>
    <div class="cycle-percentiles">
      <span><b>${c.ztPct ?? '—'}%</b><small>涨停家数分位</small></span>
      <span><b>${c.sealPct ?? '—'}%</b><small>封板率分位</small></span>
      <span><b>${c.heightPct ?? '—'}%</b><small>最高板分位</small></span>
    </div>
  </section>`;
}

function renderOverview() {
  const s = M.stats;
  const sent = M.sentiment;
  const prev = M.previous;
  const meta = M.meta;
  const indices = M.indices || [];
  const b = M.breadth;
  const factors = sent.factors.map((f) => `
    <div class="factor" data-factor="${esc(f.id)}">
      <div class="factor-head"><span>${esc(f.label)}</span><b>${esc(f.value)}</b></div>
      <div class="factor-track"><i class="factor-fill" style="width:${clamp(f.score, 0, 100)}%"></i></div>
    </div>
  `).join('');

  const indexRows = indices.map((idx) => {
    const cls = pctClass(idx.pct);
    const spark = sparkline(idx.spark, cls);
    return `<div class="index-row">
      <div class="index-name"><b>${esc(idx.name)}</b><small>${esc(idx.code)}</small></div>
      ${spark || '<span></span>'}
      <div class="index-price num">${fmtPrice(idx.price)}</div>
      <div class="index-pct ${cls} num">${fmtPct(idx.pct)}</div>
    </div>`;
  }).join('');

  const breadthTotal = s.ztCount + s.dtCount;
  const upWidth = breadthTotal ? (s.ztCount / breadthTotal) * 100 : 50;
  const downWidth = breadthTotal ? (s.dtCount / breadthTotal) * 100 : 50;
  const breadthBar = breadthTotal
    ? `<i class="br up" style="width:${upWidth}%"></i><i class="br down" style="width:${downWidth}%"></i>`
    : '<i class="br up" style="width:50%;opacity:.3"></i><i class="br down" style="width:50%;opacity:.3"></i>';
  const marketBreadthBlock = b ? `
      <div class="breadth market-breadth">
        <div class="breadth-label"><span>全市场涨跌家数</span><b><span class="up">${b.up}</span> 涨 / <span class="down">${b.down}</span> 跌</b></div>
        <div class="breadth-bar">
          <i class="br up" style="width:${b.up / b.total * 100}%"></i>
          <i class="br flat" style="width:${b.flat / b.total * 100}%"></i>
          <i class="br down" style="width:${b.down / b.total * 100}%"></i>
        </div>
        <div class="breadth-note"><span>平盘 ${b.flat} · 上涨占比 ${b.upRatio.toFixed(1)}%</span><span>大涨≥7% ${b.bigUp} · 大跌≤−7% ${b.bigDown}</span></div>
      </div>` : '';

  const hero = `
    <article class="hero-card">
      <div class="hero-top">
        <div>
          <span class="eyebrow">MARKET PULSE · 今日情绪</span>
          <div class="hero-title-wrap">
            <h2 class="hero-title">情绪温度</h2>
            <span class="regime-pill"><i></i>${esc(sent.label)}</span>
          </div>
        </div>
        <div class="hero-date"><b>${fmtDateKey(meta.latestTradeDate)}</b>最新收盘 · ${sent.factors.length}维情绪因子</div>
      </div>
      <div class="hero-body">
        <div class="gauge-wrap">${gaugeSvg(sent.score)}</div>
        <div class="factor-panel">${factors}</div>
      </div>
      <div class="hero-narrative">${icon('activity', 15)}<span>${esc(sent.narrative)}</span></div>
    </article>
  `;

  const indexCard = `
    <aside class="card index-card">
      <div class="card-head">
        <div class="head-copy"><span class="section-kicker">INDICES · 指数脉搏</span><h3 class="card-title">主要指数</h3></div>
        <span class="asof">${fmtDateKey(meta.latestTradeDate, { short: true })} 收盘</span>
      </div>
      <div class="index-list">${indexRows || '<div class="empty-state"><p>指数数据暂不可用</p></div>'}</div>
      <div class="breadth">
        <div class="breadth-label"><span>涨跌停强弱</span><b>${s.ztCount} 涨停 / ${s.dtCount} 跌停</b></div>
        <div class="breadth-bar">${breadthBar}</div>
        <div class="breadth-note"><span>涨停占比 ${breadthTotal ? ((s.ztCount / breadthTotal) * 100).toFixed(1) + '%' : '—'}</span><span>红涨绿跌 · A 股口径</span></div>
      </div>
      ${marketBreadthBlock}
    </aside>
  `;

  const kpis = `
    <section class="kpi-grid" aria-label="核心指标">
      ${kpiCard({
        label: '涨停 / 跌停', valueHtml: `<span class="up">${s.ztCount}</span><span class="dim">/</span><span class="down">${s.dtCount}</span>`,
        sub: `炸板 <b>${s.zbCount}</b> 只 · 封板率 <b>${s.sealRate == null ? '—' : s.sealRate.toFixed(1) + '%'}</b>`,
        accent: 'var(--red)', iconName: 'activity',
      })}
      ${kpiCard({
        label: '封板率', valueHtml: `${s.sealRate == null ? '—' : s.sealRate.toFixed(1)}<span class="unit">%</span>`,
        sub: `${s.ztCount} 涨停 / ${s.ztCount + s.zbCount} 只触板`,
        accent: 'var(--amber)', iconName: 'shield',
      })}
      ${kpiCard({
        label: '连板梯队', valueHtml: `${s.lianCount}<span class="unit">只</span>`,
        sub: `最高 <b>${s.maxLbc}</b> 板 · 一字板 <b>${s.yiziCount}</b> 只`,
        accent: 'var(--gold)', iconName: 'ladder',
      })}
      ${kpiCard({
        label: '封单总额', valueHtml: `${fmtMoney(s.fundTotal)}`,
        sub: `平均每只 <b>${s.ztCount ? fmtMoney(s.fundTotal / s.ztCount) : '—'}</b> · 买一封单`,
        accent: 'var(--red)', iconName: 'layers',
      })}
      ${kpiCard({
        label: '昨日涨停溢价', valueHtml: `${prev && prev.avgPct != null ? fmtPct(prev.avgPct) : '—'}`,
        sub: prev && prev.prevCount ? `红盘率 <b>${prev.redRate == null ? '—' : prev.redRate.toFixed(1) + '%'}</b> · 晋级率 <b>${prev.promotionRate == null ? '—' : prev.promotionRate.toFixed(1) + '%'}</b>` : '昨日涨停样本暂缺',
        accent: prev && prev.avgPct != null && prev.avgPct < 0 ? 'var(--green)' : 'var(--red)', iconName: 'arrowUpRight',
      })}
      ${kpiCard({
        label: '人气覆盖', valueHtml: `${s.hotCount}<span class="unit">只</span>`,
        sub: `${M.nLists} 榜去重 · 3榜+ <b>${s.resonanceCount}</b> 只 · 涨停 <b>${s.limitHotCount}</b> 只`,
        accent: 'var(--blue)', iconName: 'flame',
      })}
      ${kpiCard({
        label: '全市场涨跌家数', valueHtml: `<span class="up">${s.breadthUp ?? '—'}</span><span class="dim">/</span><span class="down">${s.breadthDown ?? '—'}</span>`,
        sub: s.breadthUp != null ? `平盘 ${s.breadthFlat} · 上涨占比 ${s.breadthUpRatio.toFixed(1)}% · 大跌≤−7% <b>${s.bigDownCount}</b>` : '涨跌分布暂不可用',
        accent: 'var(--blue)', iconName: 'activity',
      })}
      ${kpiCard({
        label: '两市成交额', valueHtml: `${fmtTurnover(s.marketAmount)}`,
        sub: s.marketAmountDeltaPct != null ? `较上日 <b class="${s.marketAmountDeltaPct >= 0 ? 'up' : 'down'}">${s.marketAmountDeltaPct >= 0 ? '+' : ''}${s.marketAmountDeltaPct.toFixed(1)}%</b> · 上证 + 深证成交额` : '上证 + 深证成交额',
        accent: 'var(--gold)', iconName: 'layers',
      })}
    </section>
  `;

  const topDouble = M.doubleEngine.slice(0, 6);
  const doubleRows = topDouble.length ? topDouble.map((st, i) => `
    <button type="button" class="res-row" data-action="open-stock" data-code="${esc(st.code)}">
      <span class="res-rank">${String(i + 1).padStart(2, '0')}</span>
      <span class="res-main">
        <span class="res-name">${esc(st.name)}<span class="badge red">${esc(st.lbc >= 2 ? (st.highDays || st.lbc + '连板') : '涨停')}</span><span class="res-code">${esc(st.code)}</span></span>
        <span class="res-sub">${esc(conceptNames(st, 2))}</span>
      </span>
      <span class="res-score">
        <span class="score-line"><span>${st.appear}/${M.nLists} 榜共振</span><b>${st.score.toFixed(1)}</b></span>
        <span class="score-track"><i class="score-fill" style="width:${Math.max(4, clamp(st.score, 0, 100))}%"></i></span>
      </span>
      <span class="res-pct num ${pctClass(st.pct)}">${fmtPct(st.pct)}</span>
      <span class="res-fund">${fmtMoney(st.fund || 0)}<small>封单</small></span>
      <span class="res-arrow">${icon('chevronRight', 14)}</span>
    </button>
  `).join('') : `<div class="empty-state"><div class="empty-icon">${icon('radar', 23)}</div><h4>暂未形成三榜以上共振</h4><p>可能处于周末或盘前，稍后刷新再看。</p></div>`;

  const resonancePanel = `
    <section class="card panel-card">
      <div class="panel-head">
        <div class="panel-title-group">
          <span class="section-kicker">DOUBLE ENGINE · 双引擎</span>
          <h3 class="card-title">涨停 × 人气共振</h3>
          <p class="panel-desc">同时进入涨停池与至少 ${s.resonanceThreshold} 张热榜的强势标的，按综合热度排序</p>
        </div>
        <button type="button" class="panel-link" data-action="goto-radar" data-tab="double">全部 ${s.limitHotStrong} 只 ${icon('arrowRight', 13)}</button>
      </div>
      <div class="resonance-list">${doubleRows}</div>
    </section>
  `;

  const grouped = new Map();
  for (const r of (M.data.zt || [])) {
    if (!grouped.has(r.lbc)) grouped.set(r.lbc, []);
    grouped.get(r.lbc).push(r);
  }
  const ladderLevels = [...grouped.entries()].sort((a, b) => b[0] - a[0]);
  const ladderRows = ladderLevels.length ? ladderLevels.map(([lvl, arr]) => {
    const sorted = arr.slice().sort((a, b) => (b.fund || 0) - (a.fund || 0));
    const limitTo = lvl === 1 ? 6 : 10;
    const shown = sorted.slice(0, limitTo);
    const rest = sorted.length - shown.length;
    return `<div class="ladder-row">
      <div class="ladder-tag ${lvl >= 2 ? 'b' + Math.min(lvl, 6) : ''}"><b>${lvl === 1 ? '首板' : lvl + '板'}</b><em>${arr.length} 只</em></div>
      <div class="ladder-names">
        ${shown.map((st) => `<button type="button" class="name-chip" data-action="open-stock" data-code="${esc(st.code)}">${esc(st.name)}</button>`).join('')}
        ${rest > 0 ? `<button type="button" class="ladder-more" data-action="goto-limitup">+${rest} 只 ${icon('arrowRight', 11)}</button>` : ''}
      </div>
    </div>`;
  }).join('') : `<div class="empty-state"><div class="empty-icon">${icon('ladder', 23)}</div><h4>今日暂无涨停梯队</h4><p>非交易日或盘前，涨停池尚未形成。</p></div>`;

  const ladderPanel = `
    <section class="card panel-card">
      <div class="panel-head">
        <div class="panel-title-group">
          <span class="section-kicker">LADDER · 连板梯队</span>
          <h3 class="card-title">今日高度与晋级</h3>
          <p class="panel-desc">按连续涨停板数分层，名字按封单金额排序</p>
        </div>
        <button type="button" class="panel-link" data-action="goto-limitup">全部涨停 ${icon('arrowRight', 13)}</button>
      </div>
      <div class="ladder-list">${ladderRows}</div>
      <div class="ladder-footer"><span>${s.lianCount} 只连板 · 最高 ${s.maxLbc} 板</span><span>封单总额 ${fmtMoney(s.fundTotal)}</span></div>
    </section>
  `;

  const historyBlock = renderHistoryBlock(M.history);

  const themeTop = sortThemeRows(M.themes, 'limitCount', -1).slice(0, 5);
  const themeRows = themeTop.length ? themeTop.map((t, i) => {
    const sig = themeSignal(t);
    const pct = t.pct == null ? '—' : fmtPct(t.pct);
    return `<button type="button" class="theme-mini-row" data-action="open-theme" data-name="${esc(t.name)}">
      <span class="theme-mini-rank">${String(i + 1).padStart(2, '0')}</span>
      <span class="theme-mini-main">
        <span class="theme-mini-name">${esc(t.name)}<span class="badge ${sig.cls} sm">${sig.label}</span></span>
        <span class="theme-mini-sub">涨停 ${t.limitCount} 家 · 人气 ${t.hotCount} 只${t.officialLimitCount != null ? ' · THS标 ' + t.officialLimitCount + '家' : ''}</span>
      </span>
      <span class="theme-mini-right">
        <span class="theme-mini-pct ${t.pct == null ? 'flat' : pctClass(t.pct)}">${pct}</span>
        <span class="theme-mini-tag">${t.rank ? '热度 #' + t.rank : '涨停聚合'}</span>
      </span>
    </button>`;
  }).join('') : `<div class="empty-state"><p>题材数据暂不可用</p></div>`;

  const themesPanel = `
    <section class="card panel-card">
      <div class="panel-head">
        <div class="panel-title-group">
          <span class="section-kicker">THEME MAP · 主线题材</span>
          <h3 class="card-title">热度与涨停的交叉点</h3>
          <p class="panel-desc">把同花顺概念热度与涨停池概念标签合并观察</p>
        </div>
        <button type="button" class="panel-link" data-action="goto-themes">全部题材 ${icon('arrowRight', 13)}</button>
      </div>
      <div class="theme-mini-list">${themeRows}</div>
    </section>
  `;

  return `
    <div class="hero-grid">${hero}${indexCard}</div>
    ${renderCycleStrip()}
    ${kpis}
    <div class="overview-row">${resonancePanel}${ladderPanel}</div>
    <div class="overview-row lower">${historyBlock}${themesPanel}</div>
    ${renderDecadeTeaser()}
  `;
}

function themeDefaultSort(rows, key, dir) {
  return sortRows(rows, key, dir);
}

function sortThemeRows(rows, key, dir) {
  return sortRows(rows, key, dir);
}

function renderHistoryBlock(history) {
  const H = Array.isArray(history) ? history : [];
  if (H.length < 2) {
    return `<section class="card panel-card history-card">
      <div class="card-head"><div class="head-copy"><span class="section-kicker">SENTIMENT TRACE</span><h3 class="card-title">近10日情绪轨迹</h3></div></div>
      <div class="empty-state"><p>历史轨迹需要至少两个交易日的涨停池数据。</p></div>
    </section>`;
  }
  const w = 700, h = 218, left = 38, right = 44, top = 17, bottom = 39;
  const plotW = w - left - right, plotH = h - top - bottom;
  const maxZ = Math.max(10, Math.ceil(Math.max(...H.map((x) => Math.max(x.ztCount || 0, x.dtCount || 0))) / 10) * 10);
  const groupW = plotW / H.length;
  const barW = Math.min(19, groupW * 0.22);
  const gap = Math.min(6, groupW * 0.05);
  const yZ = (v) => top + plotH * (1 - v / maxZ);
  const yR = (v) => top + plotH * (1 - v / 100);
  let grid = '';
  for (let i = 0; i <= 2; i++) {
    const v = Math.round((maxZ * i) / 2);
    const y = yZ(v);
    grid += `<line class="chart-grid" x1="${left}" x2="${left + plotW}" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}"/><text class="chart-axis-label" x="${left - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end">${v}</text>`;
  }
  let rightAxis = '';
  for (const v of [0, 50, 100]) {
    const y = yR(v);
    rightAxis += `<text class="chart-line-axis" x="${left + plotW + 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="start">${v}</text>`;
  }
  let bars = '';
  const linePts = [];
  H.forEach((d, i) => {
    const cx = left + groupW * (i + 0.5);
    const ztH = Math.max(1, plotH * ((d.ztCount || 0) / maxZ));
    const dtH = Math.max(0, plotH * ((d.dtCount || 0) / maxZ));
    const x1 = cx - gap / 2 - barW;
    const x2 = cx + gap / 2;
    bars += `<g><title>${fmtDateKey(d.date)}｜涨停 ${d.ztCount} · 跌停 ${d.dtCount} · 炸板 ${d.zbCount} · 封板率 ${d.sealRate == null ? '—' : d.sealRate + '%'} · 最高 ${d.maxLbc} 板</title>`;
    bars += `<rect class="chart-bar up" x="${x1.toFixed(1)}" y="${(top + plotH - ztH).toFixed(1)}" width="${barW.toFixed(1)}" height="${ztH.toFixed(1)}" rx="3"/>`;
    if (dtH > 0) bars += `<rect class="chart-bar down" x="${x2.toFixed(1)}" y="${(top + plotH - dtH).toFixed(1)}" width="${barW.toFixed(1)}" height="${dtH.toFixed(1)}" rx="3"/>`;
    bars += `<text class="chart-bar-label" x="${(x1 + barW / 2).toFixed(1)}" y="${(top + plotH - ztH - 5).toFixed(1)}" text-anchor="middle">${d.ztCount}</text>`;
    bars += `<text class="chart-date" x="${cx.toFixed(1)}" y="${h - 20}" text-anchor="middle">${fmtDateKey(d.date, { short: true })}</text>`;
    bars += `<text class="chart-weekday" x="${cx.toFixed(1)}" y="${h - 5}" text-anchor="middle">${weekdayFromKey(d.date)}</text></g>`;
    if (d.sealRate != null) linePts.push([cx, yR(d.sealRate)]);
  });
  const lineD = linePts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const points = linePts.map((p, i) => `<g><title>${fmtDateKey(H[i].date)} 封板率 ${H[i].sealRate}%</title><circle class="chart-point" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="3.4"/></g>`).join('');
  const first = H[0], last = H[H.length - 1];
  const delta = first.sealRate != null && last.sealRate != null ? Math.round((last.sealRate - first.sealRate) * 10) / 10 : null;
  const period = H.length === 5 ? '5日' : `${H.length}日`;
  const deltaText = delta == null ? '' : `<span class="history-delta ${delta >= 0 ? 'up' : 'down'}">${icon(delta >= 0 ? 'arrowUpRight' : 'arrowDownRight', 12)}较 ${period}前 ${delta >= 0 ? '+' : ''}${delta.toFixed(1)}pt</span>`;
  const svg = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="近${H.length}日涨停家数、跌停家数与封板率走势">
    ${grid}${rightAxis}
    ${bars}
    ${lineD ? `<path class="chart-line" d="${lineD}"/>` : ''}
    ${points}
  </svg>`;
  return `<section class="card panel-card history-card">
    <div class="card-head history-head">
      <div class="head-copy">
        <span class="section-kicker">SENTIMENT TRACE · 情绪轨迹</span>
        <h3 class="card-title">近${H.length}日情绪轨迹</h3>
        <p class="panel-desc">涨停家数、跌停家数与封板率，观察情绪是在修复还是退潮</p>
      </div>
      ${deltaText}
    </div>
    <div class="history-chart">${svg}</div>
    <div class="history-legend">
      <span class="legend-item"><i class="legend-swatch"></i>涨停家数</span>
      <span class="legend-item"><i class="legend-swatch green"></i>跌停家数</span>
      <span class="legend-item"><i class="legend-swatch line"></i>封板率（右轴 %）</span>
      <span class="legend-item muted">最高 ${last.maxLbc} 板 · 口径：东方财富涨停 / 跌停 / 炸板池</span>
    </div>
  </section>`;
}

/* ==========================================================================
   Ten-day review
   ========================================================================== */

function renderDecadeTeaser() {
  const td = M.tenDay;
  if (!td || !td.topGainers?.length) return '';
  const top = td.topGainers.slice(0, 3);
  const leaders = (td.cohesion?.leaders || []).slice(0, 3);
  const gainerMini = top.map((r, i) => `
    <button type="button" class="teaser-row" data-action="open-stock" data-code="${esc(r.code)}">
      <span class="teaser-rank">${String(i + 1).padStart(2, '0')}</span>
      <span class="teaser-name">${esc(r.name)}<small>${esc(r.code)}</small></span>
      <b class="teaser-val num ${pctClass(r.pct10d)}">${fmtPct(r.pct10d)}</b>
    </button>`).join('');
  const leaderMini = leaders.length ? leaders.map((r, i) => `
    <button type="button" class="teaser-row" data-action="open-stock" data-code="${esc(r.code)}">
      <span class="teaser-rank">${String(i + 1).padStart(2, '0')}</span>
      <span class="teaser-name">${esc(r.name)}<small>${esc(r.code)}</small></span>
      <b class="teaser-val num">${r.limitDays} 天涨停</b>
    </button>`).join('') : '<span class="muted teaser-empty">近10日涨停池样本不足</span>';
  return `<section class="card panel-card decade-teaser">
    <div class="panel-head">
      <div class="panel-title-group">
        <span class="section-kicker">TEN-DAY REVIEW · 十日复盘</span>
        <h3 class="card-title">近10日强势榜与涨停抱团</h3>
        <p class="panel-desc">统计窗口 ${fmtDateKey(td.windowStart, { short: true })} → ${fmtDateKey(td.windowEnd, { short: true })} · 上市最初5个交易日数据已剔除</p>
      </div>
      <a class="panel-link" href="#decade">打开十日复盘 ${icon('arrowRight', 13)}</a>
    </div>
    <div class="decade-teaser-grid">
      <div class="teaser-col">
        <div class="teaser-col-head"><span>10日涨幅前三</span><small>全市场 · 腾讯行情</small></div>
        <div class="teaser-list">${gainerMini}</div>
      </div>
      <div class="teaser-col">
        <div class="teaser-col-head"><span>10日涨停抱团前三</span><small>按涨停池出现天数</small></div>
        <div class="teaser-list">${leaderMini}</div>
      </div>
    </div>
  </section>`;
}

function renderDecade() {
  const td = M.tenDay;
  if (!td) {
    return `<section class="card panel-card"><div class="empty-state"><div class="empty-icon">${icon('calendar', 24)}</div><h4>十日复盘数据暂不可用</h4><p>等下一轮刷新后再查看。</p></section>`;
  }
  const s = M.stats;
  const prev = M.previous;
  const top = td.topGainers || [];
  const coh = td.cohesion || null;
  const sectors = coh?.sectors || [];
  const liq = td.liquidity || null;
  const style = td.style || null;
  const windowDates = td.windowDates || [];
  const top1 = top[0] || null;
  const maxSectorHits = Math.max(1, ...sectors.map((x) => x.hits));

  const fact = (label, value, note = '') => `<div class="decade-fact">
    <span class="decade-fact-label">${esc(label)}</span>
    <strong class="decade-fact-value">${value}</strong>
    ${note ? `<small class="decade-fact-note">${note}</small>` : ''}
  </div>`;
  const facts = [
    fact('统计窗口', `${fmtDateKey(td.windowStart, { short: true })} → ${fmtDateKey(td.windowEnd, { short: true })}`, `${windowDates.length || 10} 个交易日`),
    fact('全市场扫描', `${Number(td.scanned || 0).toLocaleString('zh-CN')}<small>只</small>`, `上市初5日重算 ${td.adjustedShortCount || 0} 只 · 有效不足2日 ${td.excludedShortCount || 0} 只`),
    fact('10日榜首', `${esc(top1?.name || '—')}`, top1 ? `<span class="${pctClass(top1.pct10d)}">${fmtPct(top1.pct10d)}</span>` : ''),
    fact('抱团集中度', `${coh?.concentration == null ? '—' : Number(coh.concentration).toFixed(1) + '%'}`, `前10只占涨停样本 ${coh?.top10Hits ?? '—'}/${coh?.totalHits ?? '—'} 次`),
    fact('全市场涨跌', `${s.breadthUp ?? '—'} <span class="up">涨</span> / ${s.breadthDown ?? '—'} <span class="down">跌</span>`, `上涨占比 ${s.breadthUpRatio == null ? '—' : s.breadthUpRatio.toFixed(1) + '%'} · 平盘 ${s.breadthFlat ?? '—'}`),
    fact('两市成交额', fmtTurnover(s.marketAmount), s.marketAmountDeltaPct == null ? '上证 + 深证成交额' : `较上日 <span class="${s.marketAmountDeltaPct >= 0 ? 'up' : 'down'}">${s.marketAmountDeltaPct >= 0 ? '+' : ''}${s.marketAmountDeltaPct.toFixed(1)}%</span>`),
  ].join('');

  const gainerRows = top.length ? top.map((r) => {
    const listing = r.listingDaysSeen ? `<span class="badge blue sm">上市第 ${r.listingDaysSeen} 日</span>` : '';
    const trimmed = r.adjustedForIpo ? `<span class="badge gold sm">剔初5日 · 有效 ${r.effectiveDays} 日</span>` : '';
    const st = r.isST ? '<span class="badge amber sm">ST</span>' : '';
    return `<button type="button" class="decade-row gainer-row" data-action="open-stock" data-code="${esc(r.code)}">
      <span class="decade-rank">${String(r.rank).padStart(2, '0')}</span>
      <span class="decade-main">
        <span class="decade-name-line"><b>${esc(r.name)}</b><small>${esc(r.code)}</small>${listing}${trimmed}${st}</span>
        <span class="decade-sub">现价 ${fmtPrice(r.price)} · 今日 <span class="${pctClass(r.pct)}">${fmtPct(r.pct)}</span> · 5日 ${fmtPct(r.pct5d)} · 20日 ${fmtPct(r.pct20d)}</span>
      </span>
      <span class="decade-spark">${sparkline(r.spark, pctClass(r.pct10d))}</span>
      <span class="decade-metric"><b class="${pctClass(r.pct10d)}">${fmtPct(r.pct10d)}</b><small>10日涨幅</small></span>
    </button>`;
  }).join('') : '<div class="empty-state"><h4>10日涨幅榜暂缺</h4><p>全市场快照获取失败，稍后刷新。</p></div>';
  const correctionExamples = (td.adjustedShort || []).slice(0, 3);
  const correctionNote = correctionExamples.length
    ? `<div class="decade-correction">上市最初5个交易日数据已剔除并重算：${correctionExamples.map((r) => `<b>${esc(r.name)}</b> ${fmtPct(r.rawPct10d)} → ${fmtPct(r.pct10d)}（有效 ${r.effectiveDays} 日）`).join(' · ')}</div>`
    : '';

  const cohesionRows = (coh?.leaders || []).length ? coh.leaders.map((r) => {
    const dots = windowDates.map((d) => `<i class="${(r.limitDates || []).includes(d) ? 'on' : ''}"></i>`).join('');
    const today = r.isToday ? (r.todayLbc >= 2 ? `今日 ${r.todayLbc} 连板` : '今日首板') : '今日未涨停';
    return `<button type="button" class="decade-row cohesion-row" data-action="open-stock" data-code="${esc(r.code)}">
      <span class="decade-rank">${String(r.rank).padStart(2, '0')}</span>
      <span class="decade-main">
        <span class="decade-name-line"><b>${esc(r.name)}</b><small>${esc(r.code)}</small>${r.industry ? `<span class="badge neutral sm">${esc(r.industry)}</span>` : ''}</span>
        <span class="decade-sub">近10日涨停 <b>${r.limitDays}</b> 次 · 最高 ${r.maxLbc} 板 · ${today} · 10日 ${fmtPct(r.pct10d)}</span>
      </span>
      <span class="cohesion-dots" title="橙色柱对应当天涨停">${dots}</span>
      <span class="decade-metric"><b>${r.limitDays}<small>次</small></b><small>涨停天数</small></span>
    </button>`;
  }).join('') : '<div class="empty-state"><h4>暂无稳定抱团样本</h4><p>近10个交易日涨停池未形成重复聚焦。</p></div>';

  const sectorRows = sectors.length ? sectors.map((x) => `
    <div class="sector-row">
      <span class="sector-name">${esc(x.name)}</span>
      <span class="sector-bar"><i style="width:${Math.max(3, x.hits / maxSectorHits * 100)}%"></i></span>
      <span class="sector-stats">3日 ${x.hits3 ?? '—'} · 5日 ${x.hits5 ?? '—'} · 10日 ${x.hits}</span>
      <span class="sector-trend ${x.delta3 > 0 ? 'heat' : x.delta3 < 0 ? 'cool' : ''}">${esc(x.trend || '平稳')}${x.streak > 1 ? ` · ${x.streak}天` : ''}</span>
    </div>`).join('') : '<div class="empty-state"><p>暂无涨停行业聚集数据。</p></div>';

  const tone = [
    summaryCell('昨日涨停溢价', prev?.avgPct == null ? '—' : fmtPct(prev.avgPct), prev?.avgPct == null ? '' : pctClass(prev.avgPct)),
    summaryCell('红盘率', prev?.redRate == null ? '—' : prev.redRate.toFixed(1) + '%'),
    summaryCell('首板晋级率', prev?.firstBoardPromotionRate == null ? '—' : prev.firstBoardPromotionRate.toFixed(1) + '%'),
    summaryCell('连板晋级率', prev?.lianPromotionRate == null ? '—' : prev.lianPromotionRate.toFixed(1) + '%'),
    summaryCell('封板率', s.sealRate == null ? '—' : s.sealRate.toFixed(1) + '%'),
    summaryCell('全市场大跌≤−7%', s.bigDownCount == null ? '—' : `${s.bigDownCount}<small>只</small>`, 'down'),
  ].join('');
  const highest = prev?.highestBoard || null;
  const toneExtra = [
    summaryCell('昨日涨停跌停', prev?.prevLimitDownCount == null ? '—' : `${prev.prevLimitDownCount}<small>只</small>`, prev?.prevLimitDownCount ? 'down' : ''),
    summaryCell('昨涨停大面≤−7%', prev?.prevBigLossCount == null ? '—' : `${prev.prevBigLossCount}<small>只</small>`, prev?.prevBigLossCount ? 'down' : ''),
    summaryCell('断板/未晋级', prev?.brokenCount == null ? '—' : `${prev.brokenCount}<small>只</small>`),
    summaryCell('昨日炸板修复率', prev?.prevZbRepairRate == null ? '—' : prev.prevZbRepairRate.toFixed(1) + '%'),
    summaryCell('昨日炸板均涨幅', prev?.prevZbAvgPct == null ? '—' : fmtPct(prev.prevZbAvgPct), prev?.prevZbAvgPct == null ? '' : pctClass(prev.prevZbAvgPct)),
    summaryCell(highest ? `昨日最高板 · ${esc(highest.name)}` : '昨日最高板', highest ? (highest.promoted ? '晋级' : highest.limitDown ? '跌停' : fmtPct(highest.pct)) : '—', highest ? (highest.promoted ? 'up' : highest.limitDown ? 'down' : pctClass(highest.pct)) : ''),
  ].join('');
  const liquidityRows = (liq?.top || []).slice(0, 5).map((r, i) => `
    <button type="button" class="teaser-row" data-action="open-stock" data-code="${esc(r.code)}">
      <span class="teaser-rank">${String(i + 1).padStart(2, '0')}</span>
      <span class="teaser-name">${esc(r.name)}<small>${esc(r.code)}</small></span>
      <b class="teaser-val num">${r.share.toFixed(1)}%</b>
    </button>`).join('');
  const styleRows = (style?.boards || []).map((x) => `
    <div class="style-row">
      <span class="style-name">${esc(x.name)}</span>
      <span class="style-track"><i style="width:${clamp(x.upRatio, 0, 100)}%"></i></span>
      <span class="style-pct num ${pctClass(x.avgPct)}">${fmtPct(x.avgPct)}</span>
      <span class="style-up">${x.upRatio.toFixed(1)}%</span>
    </div>`).join('');

  return `
    <section class="card panel-card decade-head">
      <div class="panel-head">
        <div class="panel-title-group">
          <span class="section-kicker">TEN-DAY REVIEW · 十日复盘</span>
          <h3 class="card-title">谁在领涨，谁在抱团</h3>
          <p class="panel-desc">全市场10日涨幅、涨停次数与市场承接，放在同一个10交易日窗口里看</p>
        </div>
        <span class="asof">截至 ${fmtDateKey(td.asOf)} 收盘</span>
      </div>
      <div class="decade-facts">${facts}</div>
    </section>
    ${renderCycleStrip()}
    <div class="overview-row lower decade-main-row">
      <section class="card panel-card decade-section">
        <div class="panel-head">
          <div class="panel-title-group">
            <span class="section-kicker">TEN-DAY GAINERS · 十日涨幅</span>
            <h3 class="card-title">近10日涨幅 TOP 10</h3>
            <p class="panel-desc">按腾讯全市场快照排序；若窗口碰到上市最初5个交易日，则剔除初5日数据、以第5日收盘为基准重算再排名</p>
          </div>
        </div>
        <div class="gainer-list">${gainerRows}</div>
        ${correctionNote}
        <div class="table-foot"><span>有效不足2日 <b>${td.excludedShortCount || 0}</b> 只暂不入榜 · 停牌股已剔除</span><span>来源：腾讯全市场快照 + 日K重算</span></div>
      </section>
      <section class="card panel-card decade-section">
        <div class="panel-head">
          <div class="panel-title-group">
            <span class="section-kicker">COHESION · 10日抱团</span>
            <h3 class="card-title">反复涨停的抱团标的</h3>
            <p class="panel-desc">按近10个交易日登上东方财富涨停池的天数排序；同一标的反复涨停，代表短线资金持续聚焦</p>
          </div>
        </div>
        <div class="cohesion-list">${cohesionRows}</div>
        <div class="table-foot"><span>涨停样本 <b>${coh?.totalHits ?? 0}</b> 次</span><span>前10只占比 <b>${coh?.concentration == null ? '—' : coh.concentration.toFixed(1) + '%'}</b></span></div>
      </section>
    </div>
    <section class="card panel-card decade-tone">
      <div class="panel-head">
        <div class="panel-title-group">
          <span class="section-kicker">FOLLOW-THROUGH · 短线承接体检</span>
          <h3 class="card-title">昨日的强势，今天接住了吗</h3>
          <p class="panel-desc">首板晋级率与连板晋级率分别取昨日对应梯队的家数作分母；整体晋级率仍按昨日全部涨停计算</p>
        </div>
      </div>
      <div class="limit-summary">${tone}</div>
      <div class="limit-summary decade-tone-extra">${toneExtra}</div>
      <div class="table-foot"><span>首板/连板晋级率分别取昨日各自家数；断板 = 昨日涨停但今日未继续涨停</span></div>
    </section>
    <div class="overview-row lower">
      <section class="card panel-card decade-section">
        <div class="panel-head">
          <div class="panel-title-group">
            <span class="section-kicker">MONEY FLOW · 资金集中度</span>
            <h3 class="card-title">成交额前10占了全市场多少</h3>
            <p class="panel-desc">按腾讯全市场快照成交额统计，观察资金是不是只集中在少数龙头上；不是主力资金流向</p>
          </div>
        </div>
        ${liq ? `<div class="liq-summary">
          <div class="liq-big">${liq.top10Share.toFixed(1)}<small>%</small></div>
          <div class="liq-copy"><b>前 10 成交额占比</b><span>前20 ${liq.top20Share.toFixed(1)}% · 前5 ${liq.top5Share.toFixed(1)}%</span></div>
        </div>
        <div class="teaser-list">${liquidityRows}</div>
        <div class="table-foot"><span>展示前 5 名成交额占比</span><span>全市场 ${Number(liq.totalTurnoverWan || 0).toLocaleString('zh-CN')} 万元</span></div>` : '<div class="empty-state"><p>成交额集中度暂不可用。</p></div>'}
      </section>
      <section class="card panel-card decade-section">
        <div class="panel-head">
          <div class="panel-title-group">
            <span class="section-kicker">STYLE ROTATION · 风格轮动</span>
            <h3 class="card-title">今天钱在哪个板</h3>
            <p class="panel-desc">四个板块的简单平均涨跌幅、上涨占比；条形为上涨家数占比</p>
          </div>
        </div>
        ${style ? `<div class="style-list">${styleRows}</div>
        <div class="style-chips">
          <span class="chip">20cm 涨停 <b>${style.limit20cm}</b></span>
          <span class="chip">首板 <b>${style.firstBoardCount}</b></span>
          <span class="chip">连板 <b>${style.lianCount}</b></span>
        </div>
        <div class="table-foot"><span>涨跌幅为板块内个股东简单平均，非指数加权</span></div>` : '<div class="empty-state"><p>风格轮动暂不可用。</p></div>'}
      </section>
    </div>
    <div class="overview-row lower">
      <section class="card panel-card decade-section">
        <div class="panel-head">
          <div class="panel-title-group">
            <span class="section-kicker">CLUSTER MAP · 抱团方向</span>
            <h3 class="card-title">3 / 5 / 10日 行业涨停持续性</h3>
            <p class="panel-desc">按涨停池行业字段统计近 3 / 5 / 10 个交易日涨停出现次数，并对比最近3日与前3日判断升温或降温</p>
          </div>
        </div>
        <div class="sector-list">${sectorRows}</div>
      </section>
      <section class="card panel-card decade-section">
        <span class="section-kicker">READ IT · 怎么看</span>
        <h3 class="card-title">把三个数字放在一起</h3>
        <ul class="decade-notes">
          <li><b>10日涨幅榜</b>：先剔除上市最初5个交易日的涨幅；会碰到这5日的票，以第5日收盘价为基准重算有效区间。有效不足2日的不入榜。</li>
          <li><b>10日涨停抱团</b>：看谁被短线资金反复选择——涨停次数越多，辨识度和筹码接力越值得跟踪；不是机构持仓数据。</li>
          <li><b>承接体检</b>：涨幅榜代表过去，溢价率 / 晋级率 / 大跌家数代表今天接得稳不稳。只有强趋势和强承接同时出现，才更接近可交易的短线环境。</li>
        </ul>
        <div class="table-foot"><span>口径与数据源见「数据与方法」</span></div>
      </section>
    </div>
    ${renderHistoryBlock(M.history)}
  `;
}

/* ==========================================================================
   Limit-up ladder view
   ========================================================================== */

const LIMIT_SORT_DEFAULT = {
  zt: { key: 'lbc', dir: -1 },
  zb: { key: 'pct', dir: -1 },
  dt: { key: 'days', dir: -1 },
};

const LIMIT_FILTERS = {
  zt: [
    ['all', '全部'],
    ['lian', '仅看连板'],
    ['yizi', '仅看一字板'],
    ['reopen', '曾炸板回封'],
    ['20cm', '20cm 涨停'],
    ['watch', '仅看自选'],
  ],
  zb: [
    ['all', '全部'],
    ['multi', '炸板 ≥ 2 次'],
    ['20cm', '20cm'],
    ['watch', '仅看自选'],
  ],
  dt: [
    ['all', '全部'],
    ['streak', '连续跌停 ≥ 2 天'],
    ['watch', '仅看自选'],
  ],
};

function selectedLimitDate() {
  return state.limit.date || M.meta.latestTradeDate;
}

function getLimitPools() {
  const latest = M.meta.latestTradeDate;
  const selected = selectedLimitDate();
  if (selected === latest) return { date: latest, zt: M.data.zt || [], zb: M.data.zb || [], dt: M.data.dt || [], isLatest: true, nonTrading: false };
  if (state.limit.day && state.limit.day.date === selected) return state.limit.day;
  return null;
}

function limitMetrics(pools) {
  const zt = pools?.zt || [], zb = pools?.zb || [], dt = pools?.dt || [];
  return {
    ztCount: zt.length,
    zbCount: zb.length,
    dtCount: dt.length,
    sealRate: zt.length + zb.length ? Math.round((zt.length / (zt.length + zb.length)) * 1000) / 10 : null,
    lianCount: zt.filter((x) => (x.lbc || 0) >= 2).length,
    maxLbc: zt.length ? Math.max(...zt.map((x) => x.lbc || 0)) : 0,
    yiziCount: zt.filter((x) => x.isOneWord).length,
    fundTotal: zt.reduce((sum, x) => sum + (x.fund || 0), 0),
  };
}

function limitRowText(r) {
  return [
    r.name, r.code, r.industry, r.reason,
    ...(r.concepts || []).map((c) => (typeof c === 'string' ? c : c.name)),
  ].filter(Boolean).join(' ').toLowerCase();
}

function filterLimitRows(rows) {
  const pool = state.limit.pool;
  const q = state.limit.query.trim().toLowerCase();
  let out = rows.slice();
  if (q) out = out.filter((r) => limitRowText(r).includes(q));
  const f = state.limit.filter;
  if (f === 'watch') out = out.filter((r) => isWatched(r.code));
  else if (f === 'lian') out = out.filter((r) => (r.lbc || 0) >= 2);
  else if (f === 'yizi') out = out.filter((r) => r.isOneWord);
  else if (f === 'reopen') out = out.filter((r) => (r.zbc || 0) > 0);
  else if (f === '20cm') out = out.filter((r) => Number(r.pct) >= 19.5);
  else if (f === 'multi') out = out.filter((r) => (r.zbc || 0) >= 2);
  else if (f === 'streak') out = out.filter((r) => (r.days || 0) >= 2);
  return sortRows(out, state.limit.sortKey, state.limit.sortDir);
}

function limitTh(key, label, cls = '') {
  const active = state.limit.sortKey === key;
  const ind = active ? (state.limit.sortDir > 0 ? '↑' : '↓') : '↕';
  return `<th class="${cls}"><button type="button" class="th-sort ${active ? 'active' : ''}" data-action="sort-limit" data-key="${esc(key)}">${label}<span class="sort-ind">${ind}</span></button></th>`;
}

function reasonCell(row) {
  const list = row.concepts || [];
  const names = list.slice(0, 3).map((c) => c.name);
  if (!names.length) return row.industry ? `<span class="reason-chip">${esc(row.industry)}</span>` : '<span class="muted">—</span>';
  const title = list.slice(0, 10).map((c) => `${c.name}${c.pct != null ? ' ' + Number(c.pct).toFixed(2) + '%' : ''}`).join(' / ');
  return `<div class="reason-tags" title="${esc(title)}">${list.slice(0, 3).map((c) => `<span class="reason-chip">${esc(c.name)}</span>`).join('')}${list.length > 3 ? `<span class="reason-more">+${list.length - 3}</span>` : ''}</div>`;
}

function renderLimitTable(pool, rows) {
  if (!rows.length) return '<div class="table-card"><div class="table-empty">没有符合当前筛选条件的标的，换个关键词或筛选条件试试。</div></div>';
  if (pool === 'zt') {
    const head = `<thead><tr>
      ${limitTh('name', '股票')}${limitTh('pct', '涨幅', 'r')}${limitTh('lbc', '连板', 'r')}
      ${limitTh('fund', '封单 / 封流比', 'r')}${limitTh('firstLimit', '首封')}${limitTh('lastLimit', '终封')}
      ${limitTh('zbc', '炸板', 'r')}${limitTh('turnover', '换手', 'r')}${limitTh('floatCap', '流通市值', 'r')}
      <th>涨停原因</th><th></th>
    </tr></thead>`;
    const body = rows.map((r) => {
      const ratio = r.floatCap > 0 ? (r.fund || 0) / r.floatCap * 100 : 0;
      return `<tr>
        <td><div class="stock-cell"><div class="stock-line">${stockNameButton(r.code, r.name)}<span class="stock-code">${esc(r.code)}</span>${stockBadges(r, 'ladder')}</div></div></td>
        <td class="r"><span class="cell-strong ${pctClass(r.pct)}">${fmtPct(r.pct)}</span></td>
        <td class="r"><span class="board-badge b${Math.min(r.lbc || 1, 3)}">${r.lbc >= 2 ? r.lbc + '板' : '首板'}</span></td>
        <td class="r"><span class="cell-strong">${fmtMoney(r.fund)}</span><span class="cell-sub">占流通 ${ratio.toFixed(2)}%</span></td>
        <td class="num">${fmtTime(r.firstLimit)}</td>
        <td class="num">${fmtTime(r.lastLimit)}${r.reopened ? ' <span class="reopen-dot" title="曾开板">●</span>' : ''}</td>
        <td class="r num">${r.zbc || 0}</td>
        <td class="r num">${Number(r.turnover || 0).toFixed(1)}%</td>
        <td class="r"><span class="cell-strong">${fmtMoney(r.floatCap)}</span><span class="cell-sub">总 ${fmtMoney(r.totalCap)}</span></td>
        <td>${reasonCell(r)}</td>
        <td class="r">${starButton(r.code)}</td>
      </tr>`;
    }).join('');
    return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table limit-table" aria-label="涨停池明细">${head}<tbody>${body}</tbody></table></div>
      <div class="table-foot"><span><b>封单</b> 买一涨停价挂单额 · <b>封流比</b> 封单 ÷ 流通市值 · <b>一字板</b> 09:25 前封板且炸板 0 次</span><span>点击股票名查看跨榜详情</span></div></div>${useMobileCards() ? renderMobileLimitCards('zt', rows) : ''}`;
  }
  if (pool === 'zb') {
    const head = `<thead><tr>
      ${limitTh('name', '股票')}${limitTh('pct', '涨幅', 'r')}${limitTh('zbc', '炸板次数', 'r')}${limitTh('firstLimit', '首封')}
      ${limitTh('turnover', '换手', 'r')}${limitTh('floatCap', '流通市值', 'r')}${limitTh('industry', '行业')}${limitTh('amplitude', '振幅', 'r')}<th></th>
    </tr></thead>`;
    const body = rows.map((r) => `<tr>
      <td><div class="stock-cell"><div class="stock-line">${stockNameButton(r.code, r.name)}<span class="stock-code">${esc(r.code)}</span><span class="badge amber">炸板</span></div></div></td>
      <td class="r"><span class="cell-strong ${pctClass(r.pct)}">${fmtPct(r.pct)}</span></td>
      <td class="r num"><span class="cell-strong">${r.zbc || 0}</span><span class="cell-sub">次</span></td>
      <td class="num">${fmtTime(r.firstLimit)}</td>
      <td class="r num">${Number(r.turnover || 0).toFixed(1)}%</td>
      <td class="r"><span class="cell-strong">${fmtMoney(r.floatCap)}</span><span class="cell-sub">总 ${fmtMoney(r.totalCap)}</span></td>
      <td><span class="concept-inline">${esc(r.industry || '—')}</span></td>
      <td class="r num">${Number(r.amplitude || 0).toFixed(1)}%</td>
      <td class="r">${starButton(r.code)}</td>
    </tr>`).join('');
    return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table limit-table" aria-label="炸板池明细">${head}<tbody>${body}</tbody></table></div>
      <div class="table-foot"><span><b>炸板池</b> 曾涨停后打开、收盘未封住的标的；炸板次数越多，说明分歧越大。</span><span>点击股票名查看详情</span></div></div>${useMobileCards() ? renderMobileLimitCards('zb', rows) : ''}`;
  }
  const head = `<thead><tr>
    ${limitTh('name', '股票')}${limitTh('pct', '涨跌幅', 'r')}${limitTh('days', '连续跌停', 'r')}${limitTh('lastLimit', '最后封板')}
    ${limitTh('fund', '封单金额', 'r')}${limitTh('turnover', '换手', 'r')}${limitTh('floatCap', '流通市值', 'r')}${limitTh('industry', '行业')}<th></th>
  </tr></thead>`;
  const body = rows.map((r) => `<tr>
    <td><div class="stock-cell"><div class="stock-line">${stockNameButton(r.code, r.name)}<span class="stock-code">${esc(r.code)}</span><span class="badge green">跌停</span></div></div></td>
    <td class="r"><span class="cell-strong down">${fmtPct(r.pct)}</span></td>
    <td class="r num">${r.days || 1}<span class="cell-sub">天</span></td>
    <td class="num">${fmtTime(r.lastLimit)}</td>
    <td class="r num">${fmtMoney(r.fund)}</td>
    <td class="r num">${Number(r.turnover || 0).toFixed(1)}%</td>
    <td class="r"><span class="cell-strong">${fmtMoney(r.floatCap)}</span><span class="cell-sub">总 ${fmtMoney(r.totalCap)}</span></td>
    <td><span class="concept-inline">${esc(r.industry || '—')}</span></td>
    <td class="r">${starButton(r.code)}</td>
  </tr>`).join('');
  return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table limit-table" aria-label="跌停池明细">${head}<tbody>${body}</tbody></table></div>
    <div class="table-foot"><span><b>跌停池</b> 收盘仍封在跌停价的标的；连续跌停天数来自源站字段。</span><span>点击股票名查看详情</span></div></div>${useMobileCards() ? renderMobileLimitCards('dt', rows) : ''}`;
}

function renderLadderColumns(zt) {
  const grouped = new Map();
  for (const r of zt) {
    const lvl = r.lbc || 1;
    if (!grouped.has(lvl)) grouped.set(lvl, []);
    grouped.get(lvl).push(r);
  }
  const levels = [...grouped.entries()].sort((a, b) => b[0] - a[0]);
  if (!levels.length) return '';
  return `<div class="ladder-columns">${levels.map(([lvl, arr]) => {
    const sorted = arr.slice().sort((a, b) => (b.fund || 0) - (a.fund || 0));
    return `<section class="ladder-col">
      <div class="ladder-col-head ${lvl >= 2 ? 's' + Math.min(lvl, 5) : ''}">
        <span class="ladder-col-level">${lvl === 1 ? '首板' : lvl + '板'}</span>
        <span class="ladder-col-count"><b>${arr.length}</b> 只</span>
      </div>
      <div class="ladder-col-names">${sorted.map((r) => `<button type="button" class="name-chip" data-action="open-stock" data-code="${esc(r.code)}" title="${esc(r.lbc >= 2 ? (r.highDays || '') : '首板')} · 封单 ${fmtMoney(r.fund)}">${esc(r.name)}</button>`).join('')}</div>
    </section>`;
  }).join('')}</div>`;
}

function summaryCell(label, value, cls = '') {
  return `<div class="summary-cell"><span class="label">${label}</span><span class="value ${cls}">${value}</span></div>`;
}

function renderLimitup() {
  const latest = M.meta.latestTradeDate;
  const selected = selectedLimitDate();
  const isLatest = selected === latest;
  const calendar = Array.isArray(M.meta.calendarDates) ? M.meta.calendarDates : [];
  const idx = calendar.indexOf(selected);
  const prevKey = idx > 0 ? calendar[idx - 1] : '';
  const nextKey = idx >= 0 && idx < calendar.length - 1 ? calendar[idx + 1] : '';
  const pools = getLimitPools();
  const m = pools ? limitMetrics(pools) : limitMetrics({ zt: M.data.zt, zb: M.data.zb, dt: M.data.dt });
  const activePool = state.limit.pool;
  const poolCounts = { zt: m.ztCount, zb: m.zbCount, dt: m.dtCount };
  const archiveStart = M.meta.archiveStartDate || calendar[0] || latest;
  const historical = !isLatest;
  const dateControls = STATIC_MODE ? '<div class="date-nav" aria-label="交易日选择"><span class="result-count">云端快照 · 仅最新交易日</span></div>' : `
    <div class="date-nav" aria-label="交易日选择">
      <span class="result-count">交易日回看</span>
      <button type="button" class="icon-btn date-step" data-action="limit-date-prev" data-date="${esc(prevKey)}" ${!prevKey ? 'disabled' : ''} aria-label="上一交易日">${icon('chevronLeft', 16)}</button>
      <label class="date-picker">${icon('calendar', 15)}<input type="date" id="limitDate" value="${isoFromKey(selected)}" min="${isoFromKey(archiveStart)}" max="${isoFromKey(latest)}" aria-label="选择交易日"></label>
      <button type="button" class="icon-btn date-step" data-action="limit-date-next" data-date="${esc(nextKey)}" ${!nextKey ? 'disabled' : ''} aria-label="下一交易日">${icon('chevronRight', 16)}</button>
      ${historical ? '<button type="button" class="text-btn" data-action="limit-date-latest">回到最新</button>' : ''}
    </div>`;

  const toolbar = `
    <div class="view-toolbar">
      <div class="pool-tabs" role="tablist" aria-label="涨跌停池">
        <button type="button" class="pool-tab ${activePool === 'zt' ? 'active' : ''}" data-action="switch-pool" data-pool="zt" role="tab" aria-selected="${activePool === 'zt'}">涨停池 <span class="count">${poolCounts.zt}</span></button>
        <button type="button" class="pool-tab ${activePool === 'zb' ? 'active' : ''}" data-action="switch-pool" data-pool="zb" role="tab" aria-selected="${activePool === 'zb'}">炸板池 <span class="count">${poolCounts.zb}</span></button>
        <button type="button" class="pool-tab ${activePool === 'dt' ? 'active' : ''}" data-action="switch-pool" data-pool="dt" role="tab" aria-selected="${activePool === 'dt'}">跌停池 <span class="count">${poolCounts.dt}</span></button>
      </div>
      ${dateControls}
    </div>`;

  const notice = historical
    ? `<div class="notice-banner">${icon('clock', 15)}<span><b>历史回看 · ${fmtDateKey(selected, { year: true })}</b>　这里只切换涨停 / 炸板 / 跌停池。市场全景、人气榜、共振雷达仍展示 ${fmtDateKey(latest)} 的最新快照。</span><button type="button" class="text-btn" data-action="limit-date-latest">回到最新</button></div>`
    : '';

  if (state.limit.loading) {
    return `${toolbar}<div class="table-card"><div class="loading-panel"><span class="spinner"></span><span>正在回看 ${fmtDateKey(selected)} 的涨停池…</span></div></div>`;
  }
  if (state.limit.error) {
    return `${toolbar}<div class="table-card"><div class="error-box"><div class="empty-icon">${icon('alert', 24)}</div><h3>这一天的数据没有拉下来</h3><p>${esc(state.limit.error)}</p><button type="button" class="primary-btn" data-action="retry-limit-date">重新加载</button></div></div>`;
  }
  if (!pools) {
    return `${toolbar}<div class="table-card"><div class="table-empty">选择交易日查看历史涨停池。</div></div>`;
  }
  if (pools.nonTrading) {
    return `${toolbar}<div class="table-card"><div class="empty-state"><div class="empty-icon">${icon('calendar', 24)}</div><h4>${fmtDateKey(selected, { year: true })} 不是交易日</h4><p>请选择交易日，或回到最新交易日查看当前涨停池。</p><button type="button" class="primary-btn" data-action="limit-date-latest">回到最新交易日</button></div></div>`;
  }

  const sourceRows = pools[activePool] || [];
  const rows = filterLimitRows(sourceRows);
  const summary = `
    <div class="limit-summary" aria-label="涨停池摘要">
      ${summaryCell('涨停家数', `${m.ztCount}<small>只</small>`, 'up')}
      ${summaryCell('跌停家数', `${m.dtCount}<small>只</small>`, 'down')}
      ${summaryCell('封板率', `${m.sealRate == null ? '—' : m.sealRate.toFixed(1) + '%'}`)}
      ${summaryCell('连板家数', `${m.lianCount}<small>只</small>`)}
      ${summaryCell('最高连板', `${m.maxLbc}<small>板</small>`)}
      ${summaryCell('封单总额', fmtMoney(m.fundTotal))}
    </div>`;
  const filterOptions = LIMIT_FILTERS[activePool] || LIMIT_FILTERS.zt;
  const filterBar = `
    <div class="toolbar-card">
      <div class="search-field">${icon('search', 15)}<input id="limitSearch" type="search" autocomplete="off" placeholder="搜索代码 / 名称 / 概念 / 行业" value="${esc(state.limit.query)}" aria-label="搜索涨停池"></div>
      <div class="filter-chips">
        ${filterOptions.map(([id, label]) => `<button type="button" class="chip ${state.limit.filter === id ? 'active' : ''}" data-action="set-limit-filter" data-filter="${id}">${label}</button>`).join('')}
      </div>
      <span class="spacer"></span>
      <span class="result-count">显示 <b>${rows.length}</b> / ${sourceRows.length} 只</span>
      <button type="button" class="btn-secondary" data-action="export-limit">${icon('download', 13)} CSV</button>
    </div>`;

  const ladderBlock = activePool === 'zt' && m.ztCount ? renderLadderColumns(pools.zt) : '';
  const poolLead = activePool === 'zt'
    ? '按连续涨停板数分层：板数越高，短线情绪的空间高度越清晰；点击名字可看跨榜详情。'
    : activePool === 'zb'
      ? '炸板池：曾涨停后打开、收盘未封住的股票。炸板家数越多，封板质量越差。'
      : '跌停池：收盘仍封在跌停价的股票，是衡量市场风险偏好的另一面。';

  return `${toolbar}
    ${notice}
    ${summary}
    ${ladderBlock ? `<div class="limit-subnote">${icon('info', 13)} ${poolLead}</div>${ladderBlock}` : `<div class="limit-subnote">${icon('info', 13)} ${poolLead}</div>`}
    ${filterBar}
    ${renderLimitTable(activePool, rows)}`;
}

/* ==========================================================================
   Hot ranking view
   ========================================================================== */

function hotTh(key, label, cls = '') {
  const active = state.hot.sortKey === key;
  const ind = active ? (state.hot.sortDir > 0 ? '↑' : '↓') : '↕';
  return `<th class="${cls}"><button type="button" class="th-sort ${active ? 'active' : ''}" data-action="sort-hot" data-key="${esc(key)}">${label}<span class="sort-ind">${ind}</span></button></th>`;
}

function filterHotStocks(rows) {
  let out = rows.slice();
  const q = state.hot.query.trim().toLowerCase();
  if (q) {
    out = out.filter((s) => {
      const text = [s.name, s.code, s.industry, ...(s.concepts || []).map((c) => c.name)].filter(Boolean).join(' ').toLowerCase();
      return text.includes(q);
    });
  }
  switch (state.hot.filter) {
    case 'limit': out = out.filter((s) => s.limitUp); break;
    case 'up': out = out.filter((s) => (s.pct ?? 0) > 0.001); break;
    case 'down': out = out.filter((s) => (s.pct ?? 0) < -0.001); break;
    case 'resonance3': out = out.filter((s) => s.appear >= M.stats.resonanceThreshold); break;
    case 'full': out = out.filter((s) => M.nLists > 0 && s.appear >= M.nLists); break;
    case 'watch': out = out.filter((s) => isWatched(s.code)); break;
    default: break;
  }
  return sortRows(out, state.hot.sortKey, state.hot.sortDir);
}

function podiumCard(s, i) {
  const medal = ['#c99b4d', '#8290a3', '#b77855'][i] || '#8290a3';
  const tag = s.limitUp
    ? `<span class="badge red">${esc(s.lbc >= 2 ? (s.highDays || s.lbc + '连板') : '涨停')}</span>`
    : '';
  return `<button type="button" class="podium-card rank-${i + 1}" data-action="open-stock" data-code="${esc(s.code)}" style="--medal:${medal}">
    <span class="podium-watermark" aria-hidden="true">${i + 1}</span>
    <span class="podium-index">0${i + 1}</span>
    <span class="podium-info">
      <span class="podium-name-line"><span class="podium-name">${esc(s.name)}</span>${tag}<span class="podium-code">${esc(s.code)}</span></span>
      <span class="podium-meta">${s.appear}/${M.nLists} 榜在榜 · 最佳 #${s.best}${s.consensus != null ? ' · 共识 ' + s.consensus : ''}</span>
      <span class="podium-foot"><span class="podium-score">${s.score.toFixed(1)}<small>热度分</small></span><span class="podium-pct ${pctClass(s.pct)}">${fmtPct(s.pct)}</span></span>
    </span>
  </button>`;
}

function renderHotCompositeTable(rows, ranked = true) {
  if (!rows.length) return '<div class="table-card"><div class="table-empty">没有符合当前条件的热榜标的，换个筛选条件试试。</div></div>';
  const custom = isCustomWeights();
  const body = rows.map((s, i) => {
    const shift = custom && s.defaultRank ? s.defaultRank - s.rank : 0;
    const shiftHtml = shift > 0
      ? `<span class="rank-shift" title="较默认权重上升 ${shift} 位">▲${shift}</span>`
      : shift < 0
        ? `<span class="rank-shift down" title="较默认权重下降 ${Math.abs(shift)} 位">▼${Math.abs(shift)}</span>`
        : '';
    return `<tr>
      <td class="num muted"><span class="res-rank">${String(i + 1).padStart(2, '0')}</span>${shiftHtml}</td>
      <td><div class="stock-cell"><div class="stock-line">${stockNameButton(s.code, s.name)}${stockBadges(s, 'hot')}</div><div class="sub-line"><span class="stock-code">${esc(s.code)}</span>${s.limitUp && s.fund ? `<span class="sep">·</span><span>封单 ${fmtMoney(s.fund)}</span>` : ''}</div></div></td>
      <td>${sourceRankGrid(s)}</td>
      <td>${scoreBar(s.score)}</td>
      <td>${dotGrid(s.appear)}<span class="appear-num">${s.appear}/${M.nLists}</span></td>
      <td class="r num">${s.best}</td>
      <td class="r num">${s.avg == null ? '—' : s.avg.toFixed(1)}</td>
      <td class="r num">${s.consensus == null ? '—' : s.consensus}</td>
      <td class="r"><span class="cell-strong num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span></td>
      <td>${conceptInline(s)}</td>
      <td class="r">${starButton(s.code)}</td>
    </tr>`;
  }).join('');
  const head = `<thead><tr>
    <th>#</th>${hotTh('name', '股票')}<th>四榜名次</th>${hotTh('score', '热度分')}${hotTh('appear', '上榜')}
    ${hotTh('best', '最佳')}${hotTh('avg', '均位')}${hotTh('consensus', '共识度')}${hotTh('pct', '涨跌幅', 'r')}<th>概念</th><th></th>
  </tr></thead>`;
  return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table hot-table" aria-label="综合人气榜">${head}<tbody>${body}</tbody></table></div></div>${useMobileCards() ? renderMobileHotCards(rows) : ''}`;
}

function getHotSourceRows(list) {
  const q = state.hot.query.trim().toLowerCase();
  let rows = (list.items || []).map((it) => ({ ...it, _stock: M.hotByCode.get(it.code) || null }));
  if (q) {
    rows = rows.filter((it) => {
      const st = it._stock;
      return [it.name, it.code, it.popularity, ...(it.concepts || []).map((c) => c.name), ...((st?.concepts || []).map((c) => c.name))]
        .join(' ').toLowerCase().includes(q);
    });
  }
  const key = state.hot.sortKey;
  const dir = state.hot.sortDir;
  if (key === 'name') rows = sortRows(rows, 'name', dir);
  else if (['rank', 'heat', 'pct', 'rankChange'].includes(key)) rows = sortRows(rows, key, dir);
  else rows = sortRows(rows, 'rank', 1);
  return rows;
}

function renderHotSourceView(list) {
  const rows = getHotSourceRows(list);
  if (!rows.length) return '<div class="table-card"><div class="table-empty">这张榜单里没有匹配的标的。</div></div>';

  const sortable = (k, label, cls = '') => {
    const active = state.hot.sortKey === k;
    const ind = active ? (state.hot.sortDir > 0 ? '↑' : '↓') : '↕';
    return `<th class="${cls}"><button type="button" class="th-sort ${active ? 'active' : ''}" data-action="sort-hot" data-key="${esc(k)}">${label}<span class="sort-ind">${ind}</span></button></th>`;
  };
  const body = rows.map((it) => {
    const st = it._stock;
    const ch = it.rankChange;
    const chHtml = ch == null ? '<span class="muted">—</span>' : ch > 0 ? `<span class="rank-shift">↑${ch}</span>` : ch < 0 ? `<span class="rank-shift down">↓${Math.abs(ch)}</span>` : '<span class="muted">—</span>';
    const tags = [...(it.concepts || []).map((c) => c.name)];
    return `<tr>
      <td class="num muted">${String(it.rank).padStart(2, '0')}</td>
      <td><div class="stock-cell"><div class="stock-line">${stockNameButton(it.code, it.name)}${stockBadges(st, 'hot')}${it.popularity ? `<span class="badge gold sm">${esc(it.popularity)}</span>` : ''}</div><div class="sub-line"><span class="stock-code">${esc(it.code)}</span></div></div></td>
      <td class="r num"><span class="cell-strong">${fmtHeat(it.heat)}</span></td>
      <td class="r num">${chHtml}</td>
      <td class="r"><span class="cell-strong num ${pctClass(it.pct)}">${fmtPct(it.pct)}</span></td>
      <td>${tags.length ? `<span class="concept-inline">${esc(tags.slice(0, 3).join(' · '))}${tags.length > 3 ? ' +' + (tags.length - 3) : ''}</span>` : '<span class="concept-inline muted">—</span>'}</td>
      <td class="r">${starButton(it.code)}</td>
    </tr>`;
  }).join('');
  return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table hot-source-table" aria-label="${esc(list.name)}">
    <thead><tr><th>排名</th>${sortable('name', '股票')}${sortable('heat', '热度值', 'r')}${sortable('rankChange', '排名变动', 'r')}${sortable('pct', '涨跌幅', 'r')}<th>概念 / 标签</th><th></th></tr></thead>
    <tbody>${body}</tbody></table></div>
    <div class="table-foot"><span>分榜明细保留源站原始排名；<b>热度值</b> 为源站字段，东方财富人气榜不提供热度值。</span><span>${M.lists.length} 张榜中 · 本榜 ${list.items.length} 只</span></div></div>${useMobileCards() ? renderMobileHotSourceCards(rows) : ''}`;
}

function hotFilterDefs() {
  return [
    ['all', '全部'],
    ['limit', '涨停'],
    ['up', '上涨'],
    ['down', '下跌'],
    ['resonance3', M.stats.resonanceThreshold + '榜+'],
    ['full', '全榜' + M.nLists],
    ['watch', '自选'],
  ];
}

function renderHot() {
  if (!M.lists.length) return '<div class="card"><div class="empty-state"><div class="empty-icon">' + icon('flame', 24) + '</div><h4>热榜数据暂不可用</h4><p>上游接口可能正在维护，请稍后点击右上角刷新。</p></div></div>';
  const source = state.hot.source;
  const activeList = source === 'comp' ? null : M.listByKey.get(source);
  const tabs = `<div class="source-tabs" role="tablist" aria-label="热榜来源">
    <button type="button" class="source-tab ${source === 'comp' ? 'active' : ''}" data-action="set-hot-source" data-source="comp" role="tab" aria-selected="${source === 'comp'}">综合热度 <span class="cnt">${M.hotStocks.length}</span></button>
    ${M.lists.map((l) => {
      const meta = HOT_META.find((x) => x.key === l.key);
      return `<button type="button" class="source-tab ${source === l.key ? 'active' : ''}" data-action="set-hot-source" data-source="${esc(l.key)}" role="tab" aria-selected="${source === l.key}"><span class="dot" style="--c:${meta?.color || '#999'}"></span>${esc(l.name.replace('人气 · ', ' ').replace('东方财富人气榜', '东财人气').replace('雪球热股榜', '雪球热股'))}<span class="cnt">${l.items.length}</span></button>`;
    }).join('')}
  </div>`;

  if (source !== 'comp' && activeList) {
    return `${tabs}
      <div class="toolbar-card">
        <div class="search-field">${icon('search', 15)}<input id="hotSearch" type="search" autocomplete="off" placeholder="在这张榜单里搜索代码 / 名称 / 概念" value="${esc(state.hot.query)}" aria-label="搜索榜单"></div>
        <span class="spacer"></span><span class="result-count">分榜明细 · 点击表头排序</span>
        <button type="button" class="btn-secondary" data-action="export-hot-source">${icon('download', 13)} CSV</button>
      </div>
      ${renderHotSourceView(activeList)}
      <div class="hot-footer-note"><span>${icon('info', 12)} 分榜排名来自源站；同一只股票在不同平台的统计时点可能不同。</span><span>切回「综合热度」查看四榜合成。</span></div>`;
  }

  const weights = computeWeightsSummary(M);
  const weightSummary = `<div class="weight-summary">
    <span>综合权重</span>
    ${weights.map((w) => `<span class="weight-chip" style="--c:${w.color}"><i></i>${w.label} <b>${w.pct}%</b></span>`).join('')}
    <button type="button" class="text-btn" data-action="open-weights">${icon('sliders', 12)} 调整</button>
  </div>`;
  const custom = isCustomWeights();
  const podium = state.hot.filter === 'all' && !state.hot.query.trim()
    ? `<div class="podium-grid">${M.hotStocks.slice(0, 3).map(podiumCard).join('')}</div>` : '';
  const rows = filterHotStocks(M.hotStocks);
  const filters = hotFilterDefs();
  const toolbar = `<div class="toolbar-card">
    <div class="search-field">${icon('search', 15)}<input id="hotSearch" type="search" autocomplete="off" placeholder="搜索代码 / 名称 / 概念" value="${esc(state.hot.query)}" aria-label="搜索人气热榜"></div>
    <div class="filter-chips">${filters.map(([id, label]) => `<button type="button" class="chip ${state.hot.filter === id ? 'active' : ''}" data-action="set-hot-filter" data-filter="${id}">${label}</button>`).join('')}</div>
    <span class="spacer"></span><span class="result-count">显示 <b>${rows.length}</b> / ${M.hotStocks.length} 只</span>
    <button type="button" class="btn-secondary" data-action="export-hot">${icon('download', 13)} CSV</button>
  </div>`;
  return `${tabs}
    ${weightSummary}
    ${podium}
    ${toolbar}
    ${renderHotCompositeTable(rows)}
    <div class="hot-footer-note">
      <span>${icon('info', 12)} 综合分 = 各榜权重 × 名次位置系数后归一化至 0–100；缺失的榜单计 0 分。</span>
      <span>${custom ? '当前使用自定义权重，排名旁显示较默认配比的升降。' : '默认权重：同花顺1小时 10% / 24小时 40% / 东财 40% / 雪球 10%。'}</span>
    </div>`;
}

/* ==========================================================================
   Radar view: limit-up × popularity, resonance, divergence, surging
   ========================================================================== */

const RADAR_TABS = [
  { id: 'double', label: '涨停 × 人气' },
  { id: 'resonance', label: '多榜共振' },
  { id: 'diverge', label: '榜单分歧' },
  { id: 'surging', label: '热度飙升' },
];

const RADAR_DEFAULT_SORT = {
  double: { key: 'score', dir: -1 },
  resonance: { key: 'score', dir: -1 },
  diverge: { key: 'sd', dir: -1 },
  surging: { key: 'rise', dir: -1 },
};

function buildSurgingRows() {
  const out = [];
  for (const s of M.hotStocks) {
    let best = null;
    for (const [key, meta] of Object.entries(s.metas || {})) {
      const rc = Number(meta?.rankChange);
      if (Number.isFinite(rc) && rc > 0 && (!best || rc > best.rise)) best = { rise: rc, source: key };
    }
    if (best) out.push({ ...s, rise: best.rise, riseSource: best.source });
  }
  return out;
}

function radarSearchText(s) {
  return [s.name, s.code, s.industry, ...(s.concepts || []).map((c) => c.name)].filter(Boolean).join(' ').toLowerCase();
}

function getRadarRows(tab, surgeRowsCache = null) {
  let rows;
  const threshold = Math.max(2, M.nLists - 1);
  if (tab === 'double') {
    rows = M.hotStocks.filter((s) => s.limitUp && (state.radar.scope === 'strong' ? s.appear >= threshold : true));
  } else if (tab === 'resonance') {
    rows = M.hotStocks.filter((s) => s.appear >= threshold);
  } else if (tab === 'diverge') {
    rows = M.hotStocks.filter((s) => s.appear >= 2);
  } else {
    rows = surgeRowsCache || buildSurgingRows();
  }
  const q = state.radar.query.trim().toLowerCase();
  if (q) rows = rows.filter((s) => radarSearchText(s).includes(q));
  return sortRows(rows, state.radar.sortKey, state.radar.sortDir);
}

function radarTh(key, label, cls = '') {
  const active = state.radar.sortKey === key;
  const ind = active ? (state.radar.sortDir > 0 ? '↑' : '↓') : '↕';
  return `<th class="${cls}"><button type="button" class="th-sort ${active ? 'active' : ''}" data-action="sort-radar" data-key="${esc(key)}">${label}<span class="sort-ind">${ind}</span></button></th>`;
}

function radarLead(tab) {
  const threshold = Math.max(2, M.nLists - 1);
  if (tab === 'double') return `<b>双引擎共振</b>：同时进入涨停池与至少 ${threshold} 张热榜的标的，用「封板质量 × 多平台人气」双重确认强度。点击任一标的可看四榜细分名次。`;
  if (tab === 'resonance') return `<b>多榜共振</b>：在 ${threshold} 张及以上热榜同时出现的标的。覆盖越广、名次越靠前，说明各平台的关注度越一致。`;
  if (tab === 'diverge') return `<b>榜单分歧</b>：至少 2 张热榜在榜、但各榜名次差异较大的标的。分歧不等于机会，先看四榜名次分布，再判断谁在定价。`;
  return `<b>热度飙升</b>：同花顺热股榜的排名上升幅度。只保留名次改善的标的；东方财富人气榜与雪球热榜暂不提供可比的排名变动字段。`;
}

function renderRadarTable(rows, tab) {
  if (!rows.length) return `<div class="table-card"><div class="table-empty">${tab === 'surging' ? '当前没有满足条件的「热度飙升」标的。' : '没有符合当前筛选条件的标的。'}</div></div>`;
  if (tab === 'diverge') {
    const body = rows.map((s, i) => {
      const rks = Object.values(s.ranks || {}).filter((v) => v != null);
      const range = rks.length ? `${Math.min(...rks)}–${Math.max(...rks)}` : '—';
      return `<tr>
        <td class="num muted">${String(i + 1).padStart(2, '0')}</td>
        <td><div class="stock-cell"><div class="stock-line">${stockNameButton(s.code, s.name)}${stockBadges(s, 'radar')}</div><div class="sub-line"><span class="stock-code">${s.code}</span></div></div></td>
        <td>${sourceRankGrid(s)}</td>
        <td class="r num"><span class="cell-strong">${s.sd.toFixed(1)}</span></td>
        <td class="r num">${s.consensus == null ? '—' : s.consensus}</td>
        <td class="r num">${range}</td>
        <td class="r"><span class="cell-strong num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span></td>
        <td>${conceptInline(s)}</td>
        <td class="r">${starButton(s.code)}</td>
      </tr>`;
    }).join('');
    return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table radar-table" aria-label="榜单分歧">
      <thead><tr><th>#</th>${radarTh('name', '股票')}<th>四榜名次</th>${radarTh('sd', '名次标准差', 'r')}${radarTh('consensus', '共识度', 'r')}<th class="r">名次区间</th>${radarTh('pct', '涨跌幅', 'r')}<th>概念</th><th></th></tr></thead>
      <tbody>${body}</tbody></table></div></div>${useMobileCards() ? renderMobileRadarCards(rows, 'diverge') : ''}`;
  }
  if (tab === 'surging') {
    const body = rows.map((s, i) => {
      const fromMeta = HOT_META.find((x) => x.key === s.riseSource);
      return `<tr>
        <td class="num muted">${String(i + 1).padStart(2, '0')}</td>
        <td><div class="stock-cell"><div class="stock-line">${stockNameButton(s.code, s.name)}${stockBadges(s, 'radar')}</div><div class="sub-line"><span class="stock-code">${s.code}</span></div></div></td>
        <td class="r num"><span class="rank-shift">↑ ${s.rise}</span></td>
        <td><span class="badge blue">${esc(fromMeta?.short || s.riseSource)}</span></td>
        <td class="r">${scoreBar(s.score)}</td>
        <td class="r"><span class="cell-strong num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span></td>
        <td>${conceptInline(s)}</td>
        <td class="r">${starButton(s.code)}</td>
      </tr>`;
    }).join('');
    return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table radar-table" aria-label="热度飙升">
      <thead><tr><th>#</th>${radarTh('name', '股票')}${radarTh('rise', '名次上升', 'r')}<th>来自榜单</th>${radarTh('score', '综合热度', 'r')}${radarTh('pct', '涨跌幅', 'r')}<th>概念</th><th></th></tr></thead>
      <tbody>${body}</tbody></table></div></div>${useMobileCards() ? renderMobileRadarCards(rows, 'surging') : ''}`;
  }
  const isDouble = tab === 'double';
  const body = rows.map((s, i) => `<tr>
    <td class="num muted">${String(i + 1).padStart(2, '0')}</td>
    <td><div class="stock-cell"><div class="stock-line">${stockNameButton(s.code, s.name)}${stockBadges(s, 'radar')}</div><div class="sub-line"><span class="stock-code">${s.code}</span></div></div></td>
    <td class="r"><span class="board-badge ${s.limitUp && s.lbc >= 2 ? 'b' + Math.min(s.lbc, 3) : ''}">${s.limitUp ? (s.lbc >= 2 ? s.lbc + '板' : '首板') : '—'}</span></td>
    <td>${sourceRankGrid(s)}</td>
    <td>${scoreBar(s.score)}</td>
    <td class="r num">${s.consensus == null ? '—' : s.consensus}</td>
    <td class="r num">${s.fund ? fmtMoney(s.fund) : '—'}</td>
    <td class="r"><span class="cell-strong num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span></td>
    <td>${conceptInline(s)}</td>
    <td class="r">${starButton(s.code)}</td>
  </tr>`).join('');
  return `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table radar-table" aria-label="${isDouble ? '涨停与人气双共振' : '多榜共振'}">
    <thead><tr><th>#</th>${radarTh('name', '股票')}<th class="r">连板</th><th>四榜名次</th>${radarTh('score', '热度分')}${radarTh('consensus', '共识度', 'r')}${radarTh('fund', '封单', 'r')}${radarTh('pct', '涨跌幅', 'r')}<th>概念</th><th></th></tr></thead>
    <tbody>${body}</tbody></table></div></div>${useMobileCards() ? renderMobileRadarCards(rows, tab) : ''}`;
}

function renderRadar() {
  const tab = state.radar.tab || 'double';
  const surgeRows = buildSurgingRows();
  const counts = {
    double: M.stats.limitHotStrong || 0,
    resonance: M.stats.resonanceCount || 0,
    diverge: M.hotStocks.filter((s) => s.appear >= 2).length,
    surging: surgeRows.length,
  };
  const tabs = `<div class="radar-tabs" role="tablist" aria-label="共振雷达视图">
    ${RADAR_TABS.map((t) => `<button type="button" class="radar-tab ${tab === t.id ? 'active' : ''}" data-action="set-radar-tab" data-tab="${t.id}" role="tab" aria-selected="${tab === t.id}">${t.label}<span class="cnt">${counts[t.id]}</span></button>`).join('')}
  </div>`;
  const threshold = Math.max(2, M.nLists - 1);
  const lead = radarLead(tab);
  const kpis = tab === 'double' ? `<div class="kpi-grid four" aria-label="共振概况">
    ${kpiCard({ label: '人气涨停', valueHtml: `${M.stats.limitHotCount}<span class="unit">只</span>`, sub: `热榜池内今日封板 · 占涨停 ${M.stats.ztCount ? Math.round(M.stats.limitHotCount / M.stats.ztCount * 100) : 0}%`, accent: 'var(--red)', iconName: 'flame' })}
    ${kpiCard({ label: '强共振', valueHtml: `${M.stats.limitHotStrong}<span class="unit">只</span>`, sub: `涨停 × ≥${threshold} 张热榜`, accent: 'var(--gold)', iconName: 'radar' })}
    ${kpiCard({ label: '全榜覆盖', valueHtml: `${M.stats.fullCount}<span class="unit">只</span>`, sub: `${M.nLists} 张热榜全部上榜`, accent: 'var(--blue)', iconName: 'layers' })}
    ${kpiCard({ label: '多榜共振', valueHtml: `${M.stats.resonanceCount}<span class="unit">只</span>`, sub: `≥${threshold} 张热榜（不限涨停）`, accent: 'var(--amber)', iconName: 'activity' })}
  </div>` : '';
  const scopes = tab === 'double' ? `<div class="filter-chips">
    <button type="button" class="chip ${state.radar.scope === 'strong' ? 'active' : ''}" data-action="set-radar-scope" data-scope="strong">强共振 ≥${threshold}榜</button>
    <button type="button" class="chip ${state.radar.scope === 'all' ? 'active' : ''}" data-action="set-radar-scope" data-scope="all">全部涨停人气</button>
  </div>` : '';
  const rows = getRadarRows(tab, surgeRows);
  return `${tabs}
    <p class="radar-lead">${lead}</p>
    ${kpis}
    <div class="toolbar-card radar-filterbar">
      <div class="search-field">${icon('search', 15)}<input id="radarSearch" type="search" autocomplete="off" placeholder="搜索代码 / 名称 / 概念" value="${esc(state.radar.query)}" aria-label="搜索共振雷达"></div>
      ${scopes}
      <span class="spacer"></span>
      <span class="result-count">显示 <b>${rows.length}</b> 只</span>
      <button type="button" class="btn-secondary" data-action="export-radar">${icon('download', 13)} CSV</button>
    </div>
    ${renderRadarTable(rows, tab)}
    <div class="hot-footer-note"><span>${icon('info', 12)} 共振基于同一时点的涨停池与四张热榜；排名越靠前，说明该平台给出的关注度越高。</span><span>${tab === 'surging' ? '字段：同花顺 hot_rank_chg' : '可按表头排序 · 点击股票名展开详情'}</span></div>`;
}

/* ==========================================================================
   Themes view
   ========================================================================== */

function themeTh(key, label, cls = '') {
  const active = state.themes.sortKey === key;
  const ind = active ? (state.themes.sortDir > 0 ? '↑' : '↓') : '↕';
  return `<th class="${cls}"><button type="button" class="th-sort ${active ? 'active' : ''}" data-action="sort-theme" data-key="${esc(key)}">${label}<span class="sort-ind">${ind}</span></button></th>`;
}

function filteredThemes() {
  const q = state.themes.query.trim().toLowerCase();
  let rows = M.themes.slice();
  switch (state.themes.filter) {
    case 'double': rows = rows.filter((t) => t.isPlate && t.limitCount >= 2); break;
    case 'limit': rows = rows.filter((t) => t.limitCount >= 2); break;
    case 'plate': rows = rows.filter((t) => t.isPlate); break;
    case 'extra': rows = rows.filter((t) => !t.isPlate); break;
    default: break;
  }
  if (q) {
    rows = rows.filter((t) => [t.name, t.hotTag, ...(t.limitNames || []), ...(t.hotNames || [])].join(' ').toLowerCase().includes(q));
  }
  return sortRows(rows, state.themes.sortKey, state.themes.sortDir);
}

function renderThemeLeaders(t) {
  const seen = new Set();
  const list = [];
  for (const s of [...(t.limitStocks || []), ...(t.hotStocks || [])]) {
    if (!s?.code || seen.has(s.code)) continue;
    seen.add(s.code);
    list.push(s);
    if (list.length >= 4) break;
  }
  if (!list.length) return '<span class="muted">—</span>';
  return `<div class="theme-stock-chips">${list.map((s) => `<button type="button" class="theme-stock-chip" data-action="open-stock" data-code="${esc(s.code)}">${esc(s.name)}</button>`).join('')}</div>`;
}

function renderThemes() {
  const rows = filteredThemes();
  const filters = [
    ['all', '全部题材'],
    ['double', '双驱动'],
    ['limit', '涨停 ≥ 2 家'],
    ['plate', '仅概念热榜'],
    ['extra', '仅涨停聚合'],
  ];
  const body = rows.length ? rows.map((t, i) => {
    const sig = themeSignal(t);
    const pct = t.pct == null ? '—' : fmtPct(t.pct);
    const hotSub = t.rank ? (t.hotTag || (t.heat != null ? `热度 ${fmtHeat(t.heat)}` : '')) : '仅涨停聚合';
    const limitSub = t.officialLimitCount != null ? `THS 标 ${t.officialLimitCount} 家` : (t.isPlate ? '按概念标签匹配' : '涨停池概念');
    return `<tr>
      <td class="num muted">${String(i + 1).padStart(2, '0')}</td>
      <td><div class="stock-cell"><div class="stock-line"><span class="stock-name" style="cursor:default">${esc(t.name)}</span>${t.code ? `<span class="stock-code">${esc(t.code)}</span>` : ''}</div><div class="sub-line"><span>${esc(t.hotTag || (t.isPlate ? '同花顺概念热榜' : '涨停池概念聚合'))}</span></div></div></td>
      <td><span class="badge ${sig.cls}">${sig.label}</span></td>
      <td><span class="theme-count-main">${t.limitCount}<small>只</small></span><div class="theme-sub">${esc(limitSub)}</div></td>
      <td><span class="theme-count-main">${t.hotCount}<small>只</small></span><div class="theme-sub">含该概念的人气股</div></td>
      <td>${t.rank ? `<span class="cell-strong num">#${t.rank}</span><span class="cell-sub">${esc(hotSub)}</span>` : '<span class="muted">—</span>'}</td>
      <td class="r"><span class="cell-strong num ${t.pct == null ? 'flat' : pctClass(t.pct)}">${pct}</span></td>
      <td>${renderThemeLeaders(t)}</td>
    </tr>`;
  }).join('') : '';

  const table = rows.length ? `<div class="table-card desktop-data"><div class="table-scroll"><table class="data-table theme-table" aria-label="主线题材">
    <thead><tr><th>#</th>${themeTh('name', '题材')}<th>信号</th>${themeTh('limitCount', '涨停池命中', 'r')}${themeTh('hotCount', '人气标的', 'r')}${themeTh('rank', '热榜', 'r')}${themeTh('pct', '板块涨跌', 'r')}<th>代表标的</th></tr></thead>
    <tbody>${body}</tbody></table></div>
    <div class="table-foot"><span><b>命中口径</b>：个股概念标签与题材名归一化后模糊匹配，因此与同花顺「N家涨停」源站口径可能不同，两者并列展示。</span><span>点击代表标的查看跨榜详情</span></div>
  </div>${useMobileCards() ? renderMobileThemeCards(rows) : ''}` : `<div class="table-card"><div class="empty-state"><div class="empty-icon">${icon('layers', 24)}</div><h4>没有符合条件的题材</h4><p>换一个关键词，或者清空筛选条件。</p><button type="button" class="primary-btn" data-action="reset-theme-filter">清空筛选</button></div></div>`;

  return `<div class="theme-hero">
    <p class="lead"><b>题材是资金的共同语言。</b>同花顺概念热榜给出市场关注度，涨停池的概念归属给出资金落点。两套口径在这里合并：既能看板块有多热，也能看今天真正有多少只涨停股落在其中；热榜没覆盖、但涨停家数靠前的概念也会自动补进来。</p>
  </div>
  <div class="kpi-grid four">
    ${kpiCard({ label: '概念热榜', valueHtml: `${M.themeStats.plates}<span class="unit">个</span>`, sub: '同花顺概念热榜', accent: 'var(--blue)', iconName: 'flame' })}
    ${kpiCard({ label: '双驱动题材', valueHtml: `${M.themeStats.doubleDrive}<span class="unit">个</span>`, sub: '上热榜且 ≥2 家涨停', accent: 'var(--gold)', iconName: 'radar' })}
    ${kpiCard({ label: '涨停聚焦', valueHtml: `${M.themeStats.strongLimit}<span class="unit">个</span>`, sub: '涨停池命中 ≥2 家', accent: 'var(--red)', iconName: 'layers' })}
    ${kpiCard({ label: '合并题材数', valueHtml: `${M.themeStats.total}<span class="unit">个</span>`, sub: '概念热榜 + 额外涨停聚合', accent: 'var(--amber)', iconName: 'grid' })}
  </div>
  <div class="toolbar-card">
    <div class="search-field">${icon('search', 15)}<input id="themesSearch" type="search" autocomplete="off" placeholder="搜索题材或代表标的" value="${esc(state.themes.query)}" aria-label="搜索题材"></div>
    <div class="filter-chips">${filters.map(([id, label]) => `<button type="button" class="chip ${state.themes.filter === id ? 'active' : ''}" data-action="set-theme-filter" data-filter="${id}">${label}</button>`).join('')}</div>
    ${state.themes.query.trim() || state.themes.filter !== 'all' ? `<button type="button" class="text-btn" data-action="reset-theme-filter">${icon('x', 12)} 清空筛选</button>` : ''}
    <span class="spacer"></span><span class="result-count">显示 <b>${rows.length}</b> / ${M.themes.length} 个题材</span>
    <button type="button" class="btn-secondary" data-action="export-themes">${icon('download', 13)} CSV</button>
  </div>
  ${table}`;
}

/* ==========================================================================
   Watchlist view
   ========================================================================== */

function renderWatchlist() {
  if (!state.watchlist.length) {
    return `<div class="card watch-empty"><div class="empty-state">
      <div class="empty-icon">${icon('star', 25)}</div>
      <h4>还没有自选观察</h4>
      <p>在人气榜、涨停梯队或个股详情里点击星标，把值得跟踪的标的留在这里。自选保存在这台电脑的浏览器里，下次打开仍然还在。</p>
      <button type="button" class="primary-btn" data-action="open-search">${icon('search', 14)} 搜索并添加标的</button>
    </div></div>`;
  }
  const items = state.watchlist.map((w) => resolveStock(w.code)).filter(Boolean);
  const limited = items.filter((s) => s.limitUp).length;
  const hot = items.filter((s) => s.isHot).length;
  const reso = items.filter((s) => s.isHot && s.appear >= M.stats.resonanceThreshold).length;
  const body = items.map((s) => {
    let status;
    if (s.limitUp) status = `<span class="badge red">${s.lbc >= 2 ? esc(s.highDays || s.lbc + '连板') : '涨停'}</span>`;
    else if (s.isBroken) status = `<span class="badge amber">炸板${s.zbc ? ' ' + s.zbc + '次' : ''}</span>`;
    else if (s.isLimitDown) status = '<span class="badge green">跌停</span>';
    else if (s.isHot) status = '<span class="badge gold">人气在榜</span>';
    else if (s.pct != null) status = '<span class="watch-state muted"><span class="status-dot"></span>今日未入榜</span>';
    else status = '<span class="watch-state muted"><span class="status-dot"></span>暂无最新报价</span>';
    return `<tr>
      <td><div class="stock-cell"><div class="stock-line">${stockNameButton(s.code, s.name)}<span class="stock-code">${esc(s.code)}</span></div></div></td>
      <td>${status}</td>
      <td class="r"><span class="cell-strong num ${s.pct == null ? 'flat' : pctClass(s.pct)}">${fmtPct(s.pct)}</span></td>
      <td class="r">${s.score == null ? '<span class="muted">—</span>' : scoreBar(s.score)}</td>
      <td>${s.isHot ? `${dotGrid(s.appear)}<span class="appear-num">${s.appear}/${M.nLists}</span>` : '<span class="muted">—</span>'}</td>
      <td class="r num"><span class="cell-strong">${fmtPrice(s.price)}</span></td>
      <td>${conceptInline(s)}</td>
      <td class="r">${starButton(s.code)}</td>
    </tr>`;
  }).join('');
  return `<div class="watch-summary">
    <span>共 <strong>${state.watchlist.length}</strong> 只自选 · 今日涨停 <strong>${limited}</strong> · 在热榜 <strong>${hot}</strong> · 多榜共振 <strong>${reso}</strong></span>
    <div class="watch-actions">
      <button type="button" class="btn-secondary" data-action="open-search">${icon('plus', 13)} 添加标的</button>
      <button type="button" class="btn-secondary" data-action="export-watch">${icon('download', 13)} CSV</button>
      <button type="button" class="btn-secondary btn-danger-ghost" data-action="clear-watchlist">${icon('trash', 13)} 清空</button>
    </div>
  </div>
  <div class="table-card desktop-data"><div class="table-scroll"><table class="data-table watch-table" aria-label="自选观察">
    <thead><tr><th>股票</th><th>今日状态</th><th class="r">涨跌幅</th><th class="r">综合热度</th><th>上榜</th><th class="r">最新价</th><th>概念</th><th></th></tr></thead>
    <tbody>${body}</tbody></table></div>
    <div class="table-foot"><span>自选列表保存在本机浏览器（localStorage），刷新页面后仍然保留。</span><span>未进入今日涨停池与热榜的自选会单独请求最新报价</span></div>
  </div>${useMobileCards() ? renderMobileWatchCards(items) : ''}`;
}

/* ==========================================================================
   Methodology view
   ========================================================================== */

const FACTOR_RULES = {
  seal: '涨停家数 ÷（涨停家数 + 炸板家数）× 100，越高说明封板承接越扎实。',
  premium: '昨日涨停股在最新交易日的平均涨跌幅，映射为 50 + 溢价 × 8，截断在 0–100。',
  promotion: '昨日涨停股今日继续涨停的比例 × 2.5，截断在 0–100，衡量接力赚钱效应。',
  height: '当日最高连续涨停板数 ÷ 7 × 100，截断在 100，代表情绪的空间高度。',
  resonance: '出现在 ≥3 张热榜的人气标的占比，衡量热度是否在多个平台之间形成合意。',
  breadth: '涨停家数 ÷（涨停家数 + 跌停家数）× 100，衡量涨跌停两端的强弱对比。',
  advance: '全市场上涨家数 ÷ 全市场总家数 × 100，衡量个股层面的赚钱效应，比只看涨跌停家数更宽。',
};

function sourceStateLabel(status) {
  if (status === 'ok') return '正常';
  if (status === 'stale') return '沿用上快照';
  if (status === 'partial') return '部分成功';
  return '异常';
}

function renderMethod() {
  const meta = M.meta;
  const weights = computeWeightsSummary(M);
  const factorRows = M.sentiment.factors.map((f) => `<tr>
    <td>${esc(f.label)}</td><td class="num">${esc(f.value)}</td><td class="num">${f.score}</td>
    <td><span class="factor-weight">${Math.round(f.weight * 100)}%</span></td>
    <td>${esc(FACTOR_RULES[f.id] || '')}</td>
  </tr>`).join('');
  const sourceItems = (meta.sources || []).map((s) => `<div class="source-item ${esc(s.status)}">
    <span class="status-dot"></span>
    <div class="si-main"><div class="si-name">${esc(s.name)}</div><div class="si-detail" title="${esc(s.detail || '')}">${esc(s.detail || '无附加信息')}</div></div>
    <span class="si-state">${sourceStateLabel(s.status)}</span>
  </div>`).join('');
  const weightLine = weights.map((w) => `${w.label} ${w.pct}%`).join(' · ');

  return `<div class="method-grid">
    <div>
      <section class="card method-section">
        <span class="section-kicker">READ THE MARKET</span>
        <h2>先看情绪，再看结构</h2>
        <p>「Zhang Baofeng」把两件本来分散的事情放到同一屏：一边是涨停池里的<strong>封板质量、连板高度、炸板与跌停</strong>，另一边是同花顺、东方财富、雪球的<strong>多平台人气</strong>。再把它们按证券代码交叉，得到双引擎共振、榜单分歧与主线题材。</p>
        <h3>情绪温度（0–100）</h3>
        <p>各因子各有 0–100 的因子分，按权重加权平均后取整。缺失的因子会自动剔除并按剩余权重归一化，不拿 0 分代替。</p>
        <table class="factor-table">
          <thead><tr><th>因子</th><th>当前读数</th><th>因子分</th><th>权重</th><th>口径</th></tr></thead>
          <tbody>${factorRows || '<tr><td colspan="5">数据不足，暂无法计算温度。</td></tr>'}</tbody>
        </table>
        <div class="formula">温度区间：0–34 冰点 · 35–49 偏冷 · 50–64 偏暖 · 65–79 偏热 · 80–100 沸腾。它是把公开数据压缩成一个可比较的刻度，不是预测涨跌的模型。</div>
        <h3>情绪周期阶段</h3>
        <p>以近10个交易日为样本，给涨停家数、封板率、最高板计算分位。阶段是固定规则标签：涨停分位≤20且封板率&lt;55%为冰点；涨停分位≥80、封板率≥70%且最高板≥5为高潮；涨停减少且跌停增加或封板率回落为退潮；涨停增加且封板率回升为修复（涨停分位≥60且最高板≥4时标为发酵）；涨停未减而封板率回落为分歧；其余为震荡。它只是复盘辅助，不是预测模型。</p>
      </section>
      <section class="card method-section">
        <span class="section-kicker">HOW THE NUMBERS WORK</span>
        <h2>指标计算口径</h2>
        <h3>综合热度分</h3>
        <p>每张热榜先按名次换算位置分：<code>1 − (名次 − 1) ÷ 榜长</code>。乘以该榜权重后相加，再除以当前全池最高原始分并乘以 100，得到 0–100 的热度分。权重按比例自动归一化；没上的榜计为 0 分。</p>
        <div class="formula">当前权重：${esc(weightLine)}<br />榜长：同花顺 1 小时 / 24 小时 100 只，东财人气 100 只，雪球热股 8 只（同花顺与雪球只保留 A 股）。</div>
        <h3>共识度</h3>
        <p><code>100 ÷ (1 + 名次标准差 ÷ 7)</code>，取整。只在 2 张及以上榜单同时上榜时显示；单榜标的没有跨平台分歧可比，所以留空而不强行给 100。</p>
        <h3>封板率、封流比与连板</h3>
        <p><b>封板率</b> = 涨停家数 ÷（涨停家数 + 炸板家数）；<b>封流比</b> = 封单金额 ÷ 流通市值；<b>连板</b> 取东方财富涨停池的连续涨停天数；<b>一字板</b> = 09:25 或更早封板且炸板 0 次。</p>
        <h3>昨日涨停表现</h3>
        <p>取上一交易日涨停池作为样本，用最新行情计算平均涨跌幅、红盘率；<b>晋级率</b> = 昨日涨停且今日仍涨停的只数 ÷ 昨日涨停只数。周末、节假日会自动按最近交易日计算。</p>
        <p><b>首板晋级率</b>与<b>连板晋级率</b>分别以昨日首板、昨日连板的家数作分母；<b>红盘率</b>为昨日涨停样本今日上涨家数占有效样本的比例。海外节点优先用腾讯批量行情计算，取不到时仍保留行情缺失提示，不把缺失当 0。</p>
        <h3>负反馈、高标与炸板修复</h3>
        <p><b>昨日涨停跌停</b> = 昨日涨停且今日在跌停池的只数；<b>昨涨停大面</b> = 昨日涨停样本中今日跌幅 ≤−7% 的只数；<b>断板/未晋级</b> = 昨日涨停但今日未继续涨停的只数。它们和溢价、晋级率一起看，能区分普涨修复和局部退潮。</p>
        <p><b>昨日炸板修复率</b> = 昨日炸板股今日重回涨停池的只数 ÷ 昨日炸板股只数；<b>昨日炸板均涨幅</b> = 昨日炸板股今日涨跌幅的算术平均。<b>昨日最高板</b> = 上一交易日连板高度最高的标的（并列取封单最大者），展示其今日晋级 / 跌停 / 当前涨跌幅。</p>
        <h3>市场广度、成交额与情绪温度</h3>
        <p><b>涨跌家数</b>来自东方财富涨跌分布：按涨跌幅区间汇总为上涨 / 下跌 / 平盘家数，<b>上涨占比</b> = 上涨家数 ÷ 全市场样本家数；<b>大涨</b>、<b>大跌</b>分别指涨幅 ≥7%、跌幅 ≤−7% 的家数。该分布同时用于情绪温度中的「个股涨跌」因子，分数就是上涨占比。</p>
        <p><b>两市成交额</b> = 上证指数成交额 + 深证成指成交额，属于沪深两市口径；较上日变化用两者最近两个交易日的成交额合计计算。成交额和涨跌分布只描述市场宽度，不作为买卖信号。</p>
        <h3>近10日涨幅榜与10日涨停抱团</h3>
        <p><b>近10日涨幅榜</b>先取腾讯全市场快照的 <code>zdf_d10</code> 字段作初筛，再检查可能受上市初期影响的新股（20日 / 60日 / 52周涨幅相同的短历史嫌疑票，用日K实际根数确认）。如果10日窗口会碰到该股上市最初 5 个交易日，就剔除这些天的涨幅，以第 5 个交易日收盘价为基准重算（有效交易日 = 上市交易日数 − 5），再统一排序。剔除初5日后有效不足 2 日的暂不入榜；有效不足 10 日的会在行内标注有效天数。当前停牌股剔除。榜单只使用公开行情，不代表推荐。</p>
        <p><b>10日涨停抱团</b>以近10个交易日每日涨停池为样本：同一只股票登上涨停池的天数越多，说明短线资金反复聚焦的持续性越强。展示的「涨停天数」「最高连板」「今日几板」均来自涨停池；「10日涨停样本」是窗口内全部涨停出现次数（同一天同一只只算一次）；<b>抱团集中度</b> = 前10只标的涨停天数之和 ÷ 全部涨停样本次数。它是短线资金关注度的代理指标，不是机构持仓或龙虎榜数据。</p>
        <p><b>3 / 5 / 10日 行业涨停持续性</b>按涨停池行业字段统计窗口中每个交易日的涨停出现次数（同一只股票一天只算一次）；「3日」「5日」「10日」分别是近 N 个交易日的累计次数。升温 / 降温 = 最近3日累计与前3日累计的比较；「N天」是截至最新交易日连续有涨停的交易日数。行业归类以东方财富涨停池接口返回的字段为准。</p>
        <h3>资金集中度与风格轮动</h3>
        <p><b>资金集中度</b>取腾讯全市场的成交额字段，按全市场成交额降序，统计前 5 / 10 / 20 名成交额占全市场成交额的比重。它看的是资金在少数标的上的集中，不是主力资金净流入。</p>
        <p><b>风格轮动</b>按证券代码划分沪深主板、创业板、科创板、北交所：展示各板块的个股简单平均涨跌幅、上涨家数占比和成交额占比，以及当日 20cm 涨停、首板、连板数量。平均涨跌幅是等权平均，不是指数加权。</p>
        <h3>主线题材匹配</h3>
        <p>先取同花顺概念热榜，再把每只涨停股的概念标签与热榜题材名做归一化模糊匹配（包含关系或公共前缀），统计「涨停池命中」；同时统计人气榜中含该概念的标的数。热榜没覆盖但涨停池中出现 ≥2 次的概念会补充进表。个股概念来自东方财富 slist 接口，已过滤「昨日涨停」「融资融券」「中报预减」等非题材标签。</p>
      </section>
      <section class="card method-section">
        <span class="section-kicker">UPDATE & LIMITS</span>
        <h2>更新机制与边界</h2>
        <p>所有数据由本机 Node 服务向公开接口获取并汇总，页面只和本机服务通信，因此不依赖第三方跨域授权，也没有把你的数据发送到任何外部服务器。</p>
        <ul>
          <li><b>刷新</b>：交易时段服务端缓存约 15 秒，页面约 30 秒自动刷新；非交易时段缓存和自动刷新为 5 分钟。右上角「刷新」会立即重新抓取。</li>
          <li><b>盘中变化</b>：每次刷新与上一次页面内数据比较涨停 / 炸板 / 跌停家数、上涨 / 下跌家数、封板率、情绪温度及自选股状态，在顶部显示变化条；只做相邻两次快照的比较，不把历史变化写入磁盘。</li>
          <li><b>自选异动提醒</b>：页面打开且左侧「自选异动提醒」开启时，自选股新涨停、断板、炸板、跌停、进入 / 掉出热榜会在页内显示 toast。它不提供后台推送或系统通知；设置保存在本机浏览器。</li>
          <li><b>降级</b>：单个来源失败时优先沿用上次成功快照，并在「数据与方法」与侧栏显示状态；不会静默伪造数据。</li>
          <li><b>热榜差异</b>：四个平台的榜单长度、术语和更新时点不同；雪球热股只取前 8 只，东财人气榜没有热度值，因此综合分看的是相对位置而非绝对热度。</li>
          <li><b>历史日期</b>：交易日回看依赖东方财富历史涨停池接口；历史概念标签会按日期缓存，首次打开某天可能略慢。近10日情绪轨迹会一次获取近10个交易日的涨停池。</li>
          <li><b>非投资建议</b>：所有内容仅用于数据研究与复盘，不构成买卖推荐。涨停、人气与溢价都描述已经发生或正在发生的情绪，不保证未来收益。</li>
        </ul>
      </section>
    </div>
    <aside class="method-aside">
      <section class="card">
        <span class="section-kicker">LIVE STATUS · 当前快照</span>
        <h3>数据源状态</h3>
        <p>最新交易日 ${fmtDateKey(meta.latestTradeDate, { year: true })} · 上一交易日 ${fmtDateKey(meta.prevTradeDate)}<br />生成于 ${fmtGeneratedDate(meta.generatedAt)}（上海时间）</p>
        <div class="source-list">${sourceItems}</div>
        <div class="side-list">
          <div><span>终端版本</span><b>v${MODEL_VERSION}</b></div>
          <div><span>热榜数量 / 合并标的</span><b>${M.nLists} 张 / ${M.stats.hotCount} 只</b></div>
          <div><span>涨停 / 炸板 / 跌停</span><b>${M.stats.ztCount} / ${M.stats.zbCount} / ${M.stats.dtCount}</b></div>
          <div><span>历史交易日覆盖</span><b>${(meta.calendarDates || []).length} 个</b></div>
        </div>
        <div class="method-links">
          <a href="https://quote.eastmoney.com/" target="_blank" rel="noopener noreferrer">东方财富行情</a>
          <a href="https://gu.qq.com/" target="_blank" rel="noopener noreferrer">腾讯行情</a>
          <a href="https://guba.eastmoney.com/rank/" target="_blank" rel="noopener noreferrer">东财人气榜</a>
          <a href="https://eq.10jqka.com.cn/frontend/thsTopRank/index.html" target="_blank" rel="noopener noreferrer">同花顺热榜</a>
          <a href="https://xueqiu.com/hq#hot" target="_blank" rel="noopener noreferrer">雪球热股</a>
        </div>
      </section>
      <div class="method-quote" style="margin-top:14px">
        <p>数据不是答案，它只是把问题照亮。Zhang Baofeng 把「封板质量」与「多平台人气」放在同一张桌面，最后怎么下结论，仍然由你决定。</p>
        <small>ZHANG BAOFENG · METHODOLOGY · v${MODEL_VERSION}</small>
      </div>
    </aside>
  </div>`;
}

/* ==========================================================================
   View dispatcher
   ========================================================================== */

function renderView() {
  const el = document.getElementById('view');
  if (!el || !M) return;
  let html = '';
  if (state.view === 'limitup') html = renderLimitup();
  else if (state.view === 'hot') html = renderHot();
  else if (state.view === 'radar') html = renderRadar();
  else if (state.view === 'themes') html = renderThemes();
  else if (state.view === 'decade') html = renderDecade();
  else if (state.view === 'watchlist') html = renderWatchlist();
  else if (state.view === 'method') html = renderMethod();
  else html = renderOverview();
  el.innerHTML = `${renderRefreshDelta()}${html}`;
  updateCountdown();
}

/* ==========================================================================
   Stock detail drawer
   ========================================================================== */

function drawerBadges(s) {
  let html = stockBadges(s, 'hot');
  if (s.isBroken && !s.limitUp) html += `<span class="badge amber">炸板${s.zbc ? ' ' + s.zbc + '次' : ''}</span>`;
  if (s.isLimitDown) html += '<span class="badge green">跌停</span>';
  if (s.isHot && s.rank) html += `<span class="badge gold">综合热度 #${s.rank}</span>`;
  if (s.tenDayRank) html += `<span class="badge red">10日榜 #${s.tenDayRank}</span>`;
  if (s.cohesionRank) html += `<span class="badge gold">10日抱团 #${s.cohesionRank}</span>`;
  return html;
}

function metricTile(label, value, note = '') {
  return `<div class="metric-tile"><span class="metric-label">${esc(label)}</span><span class="metric-value">${value}</span>${note ? `<span class="metric-note">${esc(note)}</span>` : ''}</div>`;
}

function drawerMetricsHtml(s) {
  const tiles = [];
  if (s.limitUp) {
    const ratio = s.floatCap > 0 ? (s.fund || 0) / s.floatCap * 100 : 0;
    tiles.push(metricTile('封单金额', fmtMoney(s.fund), `占流通 ${ratio.toFixed(2)}%`));
    tiles.push(metricTile('首次 / 最后封板', fmtTime(s.firstLimit), `终封 ${fmtTime(s.lastLimit)}`));
    tiles.push(metricTile('连板高度', s.lbc >= 2 ? `${s.lbc} 板` : '首板', `${s.highDays || ''} · 炸板 ${s.zbc || 0} 次`));
    tiles.push(metricTile('换手率', `${Number(s.turnover || 0).toFixed(2)}%`, `成交额 ${fmtMoney(s.amount)}`));
    tiles.push(metricTile('流通市值', fmtMoney(s.floatCap), `总市值 ${fmtMoney(s.totalCap)}`));
    tiles.push(metricTile('所属行业', esc(s.industry || '—'), s.isOneWord ? '一字板' : (s.reopened ? '盘中曾开板' : '封板质量')));
    return `<div class="drawer-metrics">${tiles.join('')}</div>`;
  }
  if (s.isBroken) {
    tiles.push(metricTile('炸板次数', `${s.zbc || 0} 次`, '曾涨停后打开'));
    tiles.push(metricTile('首次封板', fmtTime(s.firstLimit), s.firstLimit ? '首次触及涨停时间' : ''));
    tiles.push(metricTile('换手率', `${Number(s.turnover || 0).toFixed(2)}%`));
    tiles.push(metricTile('流通市值', fmtMoney(s.floatCap), `总市值 ${fmtMoney(s.totalCap)}`));
    tiles.push(metricTile('所属行业', esc(s.industry || '—')));
  } else if (s.isLimitDown) {
    tiles.push(metricTile('连续跌停', `${s.days || 1} 天`, '收盘仍封在跌停价'));
    tiles.push(metricTile('最后封板', fmtTime(s.lastLimit)));
    tiles.push(metricTile('封单金额', fmtMoney(s.fund)));
    tiles.push(metricTile('换手率', `${Number(s.turnover || 0).toFixed(2)}%`));
    tiles.push(metricTile('流通市值', fmtMoney(s.floatCap), `总市值 ${fmtMoney(s.totalCap)}`));
    tiles.push(metricTile('所属行业', esc(s.industry || '—')));
  }
  return tiles.length ? `<div class="drawer-metrics">${tiles.join('')}</div>` : '';
}

function drawerDecadeHtml(s) {
  if (s.pct10d == null && !s.cohesionRank && !s.limitDays10) return '';
  const tiles = [];
  if (s.pct10d != null) tiles.push(metricTile(
    s.adjustedForIpo ? '10日涨幅（剔初5日）' : '10日涨幅',
    fmtPct(s.pct10d),
    s.adjustedForIpo ? `有效 ${s.effectiveDays} 日 · 原值 ${fmtPct(s.rawPct10d)}` : (s.tenDayRank ? `全市场第 ${s.tenDayRank} 名` : ''),
  ));
  if (s.pct5d != null) tiles.push(metricTile('5日涨幅', fmtPct(s.pct5d)));
  if (s.pct20d != null) tiles.push(metricTile('20日涨幅', fmtPct(s.pct20d)));
  if (s.cohesionRank) tiles.push(metricTile('10日涨停', `${s.limitDays10 || 0} 天`, `10日抱团第 ${s.cohesionRank} 名 · 最高 ${s.maxLbc10 || 0} 板`));
  if (s.listingDaysSeen) tiles.push(metricTile('上市交易日', `第 ${s.listingDaysSeen} 日`, '按腾讯日K返回根数'));
  return `<section class="drawer-section">
    <div class="drawer-section-head"><span class="drawer-section-title">十日坐标</span><span class="drawer-section-note">近10个交易日</span></div>
    <div class="drawer-metrics">${tiles.join('')}</div>
  </section>`;
}

function drawerHotHtml(s) {
  if (!s.isHot) {
    return `<section class="drawer-section">
      <div class="drawer-section-head"><span class="drawer-section-title">热榜坐标</span><span class="drawer-section-note">四张热榜合并</span></div>
      <div class="drawer-note">该标的今天未进入同花顺、东方财富或雪球热榜。以上展示的是涨停池 / 行情数据。</div>
    </section>`;
  }
  const cards = HOT_META.map((m) => {
    const rank = s.ranks?.[m.key];
    if (rank == null) {
      return `<div class="source-card dim" style="--c:${m.color}">
        <div class="source-card-top"><span class="source-card-name">${esc(m.name)}</span><span class="source-card-meta">未上榜</span></div>
        <span class="source-card-rank">—</span><span class="source-card-pct">—</span>
      </div>`;
    }
    const meta = s.metas?.[m.key] || {};
    const bits = [];
    if (meta.heat != null) bits.push(`热度 ${fmtHeat(meta.heat)}`);
    if (Number(meta.rankChange)) bits.push(`排名${meta.rankChange > 0 ? ' ↑' + meta.rankChange : ' ↓' + Math.abs(meta.rankChange)}`);
    if (meta.popularity) bits.push(meta.popularity);
    const pct = s.pcts?.[m.key];
    return `<div class="source-card" style="--c:${m.color}">
      <div class="source-card-top"><span class="source-card-name">${esc(m.name)}</span><span class="source-card-meta" title="${esc(bits.join(' · '))}">${esc(bits.join(' · ') || '已上榜')}</span></div>
      <span class="source-card-rank"><small>第</small>${rank}<small>名</small></span>
      <span class="source-card-pct num ${pctClass(pct)}">${fmtPct(pct)}</span>
    </div>`;
  }).join('');
  const hotBlock = `<div class="hot-score-box">
    <div class="hot-score-main">
      <div class="big">${s.score.toFixed(1)}<small>综合热度分</small></div>
      <span class="badge gold">综合排名 #${s.rank}</span>
    </div>
    <div class="hot-score-facts">
      <span>上榜 <b>${s.appear}/${M.nLists}</b></span>
      <span>最佳 <b>#${s.best}</b></span>
      <span>均位 <b>${s.avg.toFixed(1)}</b></span>
      <span>共识度 <b>${s.consensus == null ? '—' : s.consensus}</b></span>
    </div>
  </div>`;
  return `<section class="drawer-section">
    <div class="drawer-section-head"><span class="drawer-section-title">热榜坐标</span><span class="drawer-section-note">按当前权重实时计算 · 四榜可调</span></div>
    ${hotBlock}${cards}
  </section>`;
}

function drawerConceptsHtml(s) {
  const list = s.concepts || [];
  if (!list.length) return '';
  return `<section class="drawer-section">
    <div class="drawer-section-head"><span class="drawer-section-title">概念标签</span><span class="drawer-section-note">${s.industry ? '所属行业：' + esc(s.industry) : '按概念涨幅排序'}</span></div>
    <div class="concept-cloud">${list.map((c) => `<span class="concept-chip"><strong>${esc(c.name)}</strong>${c.pct != null ? `<small class="num ${pctClass(c.pct)}">${fmtPct(c.pct)}</small>` : ''}</span>`).join('')}</div>
  </section>`;
}

function quoteUrlFor(s) {
  const code = s.code;
  const secid = s.symbol?.startsWith('SH') ? `1.${code}` : `0.${code}`;
  return `https://quote.eastmoney.com/unify/r/${secid}`;
}

function renderDrawer() {
  const root = document.getElementById('drawerRoot');
  if (!root) return;
  if (!state.drawerCode) { root.innerHTML = ''; return; }
  const s = resolveStock(state.drawerCode);
  if (!s) { state.drawerCode = null; root.innerHTML = ''; return; }
  const wasOpen = Boolean(root.querySelector('.drawer-layer.open'));
  const watched = isWatched(s.code);
  const badges = drawerBadges(s);
  const statusBits = [];
  if (s.isHot) statusBits.push(`综合热度 #${s.rank}`);
  if (s.limitUp) statusBits.push(s.lbc >= 2 ? `${s.lbc} 板` : '首板涨停');
  if (s.isBroken) statusBits.push('炸板');
  if (s.isLimitDown) statusBits.push('跌停');
  const quoteNote = s.pct == null ? '暂无最新报价' : `${fmtDateKey(M.meta.latestTradeDate)} 收盘快照`;
  const links = [];
  if (s.symbol) {
    links.push(`<a class="drawer-link" href="${esc(quoteUrlFor(s))}" target="_blank" rel="noopener noreferrer">${icon('external', 12)} 东方财富行情</a>`);
    links.push(`<a class="drawer-link" href="https://stockpage.10jqka.com.cn/${esc(s.code)}/" target="_blank" rel="noopener noreferrer">${icon('external', 12)} 同花顺个股</a>`);
    links.push(`<a class="drawer-link" href="https://xueqiu.com/S/${esc(s.symbol)}" target="_blank" rel="noopener noreferrer">${icon('external', 12)} 雪球个股</a>`);
  }
  root.innerHTML = `<div class="drawer-layer ${wasOpen ? 'open' : ''}" id="drawerLayer">
    <div class="drawer-backdrop" data-action="close-drawer"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="${esc(s.name)} 个股详情">
      <div class="drawer-hero">
        <div class="drawer-topline"><span class="eyebrow">STOCK SNAPSHOT · 个股速览</span><button type="button" class="drawer-close" data-action="close-drawer" aria-label="关闭详情">${icon('x', 16)}</button></div>
        <div class="drawer-title-row">
          <div><h2 class="drawer-title">${esc(s.name)}</h2><div class="drawer-code-line"><span class="code">${esc(s.symbol || s.code)}</span>${badges}</div></div>
          <button type="button" class="drawer-star ${watched ? 'on' : ''}" data-action="toggle-watch" data-code="${esc(s.code)}" aria-label="${watched ? '移出自选' : '加入自选'}" aria-pressed="${watched}">${icon('star', 18)}</button>
        </div>
        <div class="drawer-price-row">
          <span class="drawer-price">${fmtPrice(s.price)}</span>
          <span class="drawer-pct ${pctClass(s.pct)}">${fmtPct(s.pct)}</span>
          <span class="drawer-quote-note">${esc(quoteNote)}</span>
        </div>
      </div>
      <div class="drawer-scroll">
        ${drawerMetricsHtml(s) ? `<section class="drawer-section"><div class="drawer-section-head"><span class="drawer-section-title">${s.limitUp ? '涨停明细' : (s.isBroken ? '炸板明细' : '行情明细')}</span><span class="drawer-section-note">${esc(statusBits.join(' · '))}</span></div>${drawerMetricsHtml(s)}</section>` : ''}
        ${drawerDecadeHtml(s)}
        ${drawerHotHtml(s)}
        ${drawerConceptsHtml(s)}
        <section class="drawer-section">
          <div class="drawer-section-head"><span class="drawer-section-title">继续查看</span><span class="drawer-section-note">外部页面在新窗口打开</span></div>
          <div class="drawer-links">${links.join('')}<button type="button" class="copy-btn" data-action="copy-code" data-code="${esc(s.code)}">${icon('copy', 12)} 复制代码</button></div>
        </section>
        <div class="drawer-note">${icon('info', 12)} 数据来自公开行情接口，仅用于研究与复盘，不构成投资建议。</div>
      </div>
    </aside>
  </div>`;
  if (!wasOpen) {
    requestAnimationFrame(() => {
      document.getElementById('drawerLayer')?.classList.add('open');
    });
    setTimeout(() => document.querySelector('.drawer-close')?.focus({ preventScroll: true }), 40);
  }
}

function openDrawer(code) {
  if (!code) return;
  state.modal = null;
  state.drawerCode = code;
  renderModal();
  renderDrawer();
  syncBodyLock();
}

function closeDrawer() {
  state.drawerCode = null;
  renderDrawer();
  syncBodyLock();
}

/* ==========================================================================
   Modals: command palette & weight studio
   ========================================================================== */

function searchPool() {
  const map = new Map(M.allByCode);
  for (const w of state.watchlist) {
    if (!map.has(w.code)) {
      const s = resolveStock(w.code);
      if (s) map.set(w.code, s);
    }
  }
  return [...map.values()];
}

function computeSearchResults() {
  const raw = state.searchQuery.trim().toLowerCase();
  const tokens = raw.split(/\s+/).filter(Boolean);
  const pool = searchPool();
  if (!tokens.length) {
    return pool
      .slice()
      .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (b.limitUp ? 1 : 0) - (a.limitUp ? 1 : 0))
      .slice(0, 8);
  }
  const scored = [];
  for (const s of pool) {
    const ctext = (s.concepts || []).map((c) => c.name).join(' ');
    const hay = [s.name, s.code, s.symbol, s.industry, ctext, ...Object.values(s.metas || {}).map((m) => m?.popularity || '')].join(' ').toLowerCase();
    if (!tokens.every((t) => hay.includes(t))) continue;
    let score = 0;
    if (s.code === raw) score += 1200;
    if (String(s.name || '').toLowerCase() === raw) score += 900;
    if (String(s.name || '').toLowerCase().startsWith(raw)) score += 450;
    else if (String(s.name || '').toLowerCase().includes(raw)) score += 250;
    if (s.code.includes(raw)) score += 170;
    if (ctext.toLowerCase().includes(raw)) score += 80;
    score += (s.limitUp ? 40 : 0) + (s.score || 0) * 0.2 + (s.appear || 0) * 2;
    scored.push({ s, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.s.code || '').localeCompare(b.s.code || ''));
  return scored.slice(0, 14).map((x) => x.s);
}

function searchResultBadges(s) {
  const bits = [];
  if (s.limitUp) bits.push(`<span class="badge red">${s.lbc >= 2 ? esc(s.highDays || s.lbc + '连板') : '涨停'}</span>`);
  else if (s.isBroken) bits.push(`<span class="badge amber">炸板${s.zbc ? ' ' + s.zbc + '次' : ''}</span>`);
  else if (s.isLimitDown) bits.push('<span class="badge green">跌停</span>');
  if (s.isHot) bits.push(`<span class="badge gold">${s.appear}/${M.nLists} 榜</span>`);
  if (isWatched(s.code)) bits.push('<span class="badge neutral">自选</span>');
  return bits.join('');
}

function searchResultsHtml(results) {
  if (!results.length) {
    return `<div class="search-empty">没有找到与「${esc(state.searchQuery)}」相关的标的<br /><span>试试股票代码、名称或概念关键词</span></div>`;
  }
  return results.map((s, i) => {
    const metaBits = [];
    if (s.isHot) metaBits.push(`热度分 ${s.score.toFixed(1)} · 最佳 #${s.best}`);
    else if (s.limitUp) metaBits.push(`封单 ${fmtMoney(s.fund)} · ${s.highDays || '首板'}`);
    else if (s.industry) metaBits.push(`行业 ${s.industry}`);
    const concepts = (s.concepts || []).slice(0, 2).map((c) => c.name).join(' · ');
    if (concepts) metaBits.push(concepts);
    return `<button type="button" class="search-result ${i === state.searchIndex ? 'active' : ''}" data-action="search-open" data-code="${esc(s.code)}" data-index="${i}">
      <span class="search-result-main">
        <span class="search-result-name">${esc(s.name)}${searchResultBadges(s)}<span class="search-result-code">${esc(s.code)}</span></span>
      </span>
      <span class="search-result-meta">${esc(metaBits.join(' · '))}</span>
      <span class="search-result-pct num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span>
    </button>`;
  }).join('');
}

function updateSearchResults() {
  if (state.modal !== 'search') return;
  const results = computeSearchResults();
  state.searchResultCodes = results.map((s) => s.code);
  state.searchIndex = clamp(state.searchIndex, 0, Math.max(0, results.length - 1));
  const el = document.getElementById('searchResults');
  if (el) {
    el.innerHTML = searchResultsHtml(results);
    el.querySelector('.search-result.active')?.scrollIntoView({ block: 'nearest' });
  }
}

function weightsRawSum() {
  if (!M) return 0;
  return M.keys.reduce((sum, k) => sum + Number(state.weights[k] || 0), 0);
}

function weightTotalHtml() {
  const effective = computeWeightsSummary(M).map((w) => `${esc(w.label)} ${w.pct}%`).join(' · ');
  const raw = weightsRawSum();
  if (raw <= 0) {
    return `<span><strong>原始权重合计 0</strong> · 可用榜单已临时按等权计算，请至少保留一张榜的权重。</span><span>实际：${effective}</span>`;
  }
  return `<span>原始权重合计 <strong>${raw}</strong> · 自动按比例归一化</span><span>实际占比：${effective}</span>`;
}

function isPresetActive(preset) {
  return HOT_META.every((m) => Math.round(Number(state.weights[m.key] ?? 0)) === Math.round(Number(preset.weights[m.key] ?? 0)));
}

function weightRowsHtml() {
  return M.keys.map((key) => {
    const meta = HOT_META.find((m) => m.key === key);
    const list = M.listByKey.get(key);
    const val = Number(state.weights[key] ?? meta?.defaultWeight ?? 0);
    const effective = (M.normWeights[key] || 0) * 100;
    return `<div class="weight-row" data-weight-key="${esc(key)}" style="--c:${meta?.color || '#b77a20'}">
      <div class="weight-row-head">
        <span class="weight-label"><i></i>${esc(meta?.name || key)}<small>${list?.items?.length || 0} 只</small></span>
        <span class="weight-meta">
          <span class="weight-effective">实际占比 <b data-effective>${effective.toFixed(1).replace(/\.0$/, '')}%</b></span>
          <span class="weight-input"><input type="number" min="0" max="100" step="1" data-weight-number="${esc(key)}" value="${Math.round(val)}" aria-label="${esc(meta?.name || key)}权重数值" />%</span>
        </span>
      </div>
      <input type="range" min="0" max="100" step="1" value="${Math.round(val)}" data-weight-range="${esc(key)}" style="--p:${clamp(val, 0, 100)}%;--c:${meta?.color || '#b77a20'}" aria-label="${esc(meta?.name || key)}权重" />
      <div class="weight-row-note"><span>${esc(list?.src || '')} · ${list?.items?.length || 0} 只</span><span>默认 ${meta?.defaultWeight ?? 0}%</span></div>
    </div>`;
  }).join('');
}

function weightModalHtml() {
  const activePresets = WEIGHT_PRESETS.map((p) => `<button type="button" class="preset-card ${isPresetActive(p) ? 'active' : ''}" data-action="set-weight-preset" data-preset="${esc(p.id)}">
    <span class="preset-name">${esc(p.label)}</span><span class="preset-desc">${esc(p.desc)}</span>
  </button>`).join('');
  return `<div class="modal-layer">
    <div class="modal-backdrop" data-action="close-modal"></div>
    <section class="modal" role="dialog" aria-modal="true" aria-label="热度权重设置">
      <div class="modal-header">
        <div><span class="eyebrow">WEIGHT STUDIO · 热度权重</span><h2 class="modal-title">给四张榜不同的“话语权”</h2><p class="modal-sub">拖动滑块，综合榜、共振雷达、题材页与情绪温度同步重算。修改自动保存在本机浏览器。</p></div>
        <button type="button" class="modal-close" data-action="close-modal" aria-label="关闭权重设置">${icon('x', 16)}</button>
      </div>
      <div class="modal-body">
        <div class="weight-presets">${activePresets}</div>
        <div class="weight-rows">${weightRowsHtml()}</div>
        <div class="weight-total ${weightsRawSum() <= 0 ? 'warn' : ''}" id="weightTotal">${weightTotalHtml()}</div>
        <div class="modal-actions">
          <button type="button" class="text-btn btn-danger-ghost" data-action="reset-weights">恢复默认配比</button>
          <div class="right"><button type="button" class="primary-btn" data-action="close-modal">完成</button></div>
        </div>
      </div>
    </section>
  </div>`;
}

function updateWeightModalUI() {
  if (state.modal !== 'weights' || !M) return;
  M.keys.forEach((key) => {
    const row = document.querySelector(`.weight-row[data-weight-key="${key}"]`);
    if (!row) return;
    const val = clamp(Math.round(Number(state.weights[key] || 0)), 0, 100);
    const range = row.querySelector('[data-weight-range]');
    if (range) { range.value = val; range.style.setProperty('--p', val + '%'); }
    const num = row.querySelector('[data-weight-number]');
    if (num && document.activeElement !== num) num.value = val;
    const eff = row.querySelector('[data-effective]');
    if (eff) eff.textContent = ((M.normWeights[key] || 0) * 100).toFixed(1).replace(/\.0$/, '') + '%';
  });
  document.querySelectorAll('[data-preset]').forEach((btn) => {
    const p = WEIGHT_PRESETS.find((x) => x.id === btn.dataset.preset);
    btn.classList.toggle('active', Boolean(p && isPresetActive(p)));
  });
  const wt = document.getElementById('weightTotal');
  if (wt) {
    wt.innerHTML = weightTotalHtml();
    wt.classList.toggle('warn', weightsRawSum() <= 0);
  }
}

function renderModal() {
  const root = document.getElementById('modalRoot');
  if (!root) return;
  if (!state.modal) { root.innerHTML = ''; return; }
  if (state.modal === 'weights') {
    root.innerHTML = weightModalHtml();
    syncBodyLock();
    return;
  }
  if (state.modal === 'search') {
    const results = computeSearchResults();
    state.searchResultCodes = results.map((s) => s.code);
    root.innerHTML = `<div class="modal-layer">
      <div class="modal-backdrop" data-action="close-modal"></div>
      <section class="modal narrow" role="dialog" aria-modal="true" aria-label="全局搜索">
        <div class="modal-header">
          <div><span class="eyebrow">QUICK FIND · 全局搜索</span><h2 class="modal-title">搜索今日活跃标的</h2><p class="modal-sub">在涨停池、四张人气榜与自选里查找股票代码、名称或概念。</p></div>
          <button type="button" class="modal-close" data-action="close-modal" aria-label="关闭搜索">${icon('x', 16)}</button>
        </div>
        <div class="modal-body">
          <div class="search-box-big">${icon('search', 18)}<input id="globalSearchInput" type="text" autocomplete="off" spellcheck="false" placeholder="输入代码、名称或概念，如：海南 / 002467" value="${esc(state.searchQuery)}" aria-label="全局搜索" /><kbd>ESC</kbd></div>
          <div class="search-results" id="searchResults">${searchResultsHtml(results)}</div>
          <div class="search-kbd-hint"><span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开详情</span><span><kbd>Esc</kbd> 关闭</span><span>可搜索 ${searchPool().length} 只当日活跃标的</span></div>
        </div>
      </section>
    </div>`;
    requestAnimationFrame(() => {
      const input = document.getElementById('globalSearchInput');
      if (input) {
        input.focus({ preventScroll: true });
        input.setSelectionRange(input.value.length, input.value.length);
      }
    });
  }
  syncBodyLock();
}

function openSearch() {
  if (!M) return;
  state.modal = 'search';
  state.searchQuery = '';
  state.searchIndex = 0;
  renderModal();
  syncBodyLock();
}

function openWeights() {
  if (!M) return;
  state.modal = 'weights';
  renderModal();
  syncBodyLock();
}

function closeModal() {
  state.modal = null;
  renderModal();
  syncBodyLock();
}

function applyWeightChange(key, value) {
  if (!(key in DEFAULT_WEIGHTS)) return;
  state.weights[key] = clamp(Math.round(Number(value) || 0), 0, 100);
  writeStored(LS.weights, JSON.stringify(state.weights));
  refreshModel();
  renderSidebar();
  renderView();
  updateWeightModalUI();
}

function resetWeights() {
  state.weights = { ...DEFAULT_WEIGHTS };
  writeStored(LS.weights, JSON.stringify(state.weights));
  refreshModel();
  renderSidebar();
  renderView();
  updateWeightModalUI();
  showToast('已恢复默认配比：10 / 40 / 40 / 10', 'ok');
}

function applyWeightPreset(id) {
  const preset = WEIGHT_PRESETS.find((p) => p.id === id);
  if (!preset) return;
  state.weights = { ...DEFAULT_WEIGHTS, ...preset.weights };
  writeStored(LS.weights, JSON.stringify(state.weights));
  refreshModel();
  renderSidebar();
  renderView();
  updateWeightModalUI();
  showToast(`已应用「${preset.label}」权重`, 'ok');
}

/* ==========================================================================
   Data loading
   ========================================================================== */

function symbolFromCodeClient(code) {
  if (/^(4|8|92)/.test(code)) return 'BJ' + code;
  if (/^6/.test(code)) return 'SH' + code;
  return 'SZ' + code;
}

function captureRefreshBase() {
  if (!state.data || !M) return null;
  const codes = (rows) => new Set((rows || []).map((x) => x?.code).filter(Boolean));
  const hot = new Set();
  for (const list of state.data.hot?.lists || []) {
    for (const item of list.items || []) if (item?.code) hot.add(item.code);
  }
  return {
    zt: codes(state.data.zt), zb: codes(state.data.zb), dt: codes(state.data.dt), hot,
    ztCount: M.stats.ztCount, zbCount: M.stats.zbCount, dtCount: M.stats.dtCount,
    breadthUp: M.stats.breadthUp, breadthDown: M.stats.breadthDown,
    sealRate: M.stats.sealRate, score: M.sentiment?.score ?? null,
  };
}

function buildRefreshDelta(before) {
  if (!before) return null;
  const zt = new Set((state.data.zt || []).map((x) => x?.code).filter(Boolean));
  const zb = new Set((state.data.zb || []).map((x) => x?.code).filter(Boolean));
  const dt = new Set((state.data.dt || []).map((x) => x?.code).filter(Boolean));
  const hot = new Set();
  for (const list of state.data.hot?.lists || []) {
    for (const item of list.items || []) if (item?.code) hot.add(item.code);
  }
  const parts = [];
  const pushChange = (label, oldVal, newVal) => {
    if (oldVal == null || newVal == null || Number(oldVal) === Number(newVal)) return;
    parts.push(`${label} ${oldVal}→${newVal}`);
  };
  pushChange('涨停', before.ztCount, M.stats.ztCount);
  pushChange('炸板', before.zbCount, M.stats.zbCount);
  pushChange('跌停', before.dtCount, M.stats.dtCount);
  pushChange('上涨', before.breadthUp, M.stats.breadthUp);
  pushChange('下跌', before.breadthDown, M.stats.breadthDown);
  if (before.sealRate != null && M.stats.sealRate != null && before.sealRate.toFixed(1) !== M.stats.sealRate.toFixed(1)) {
    parts.push(`封板率 ${before.sealRate.toFixed(1)}→${M.stats.sealRate.toFixed(1)}%`);
  }
  pushChange('情绪温度', before.score, M.sentiment?.score);

  const alerts = [];
  if (state.alerts) {
    for (const w of state.watchlist) {
      const code = w.code;
      const marks = [];
      if (before.zt.has(code) && dt.has(code)) marks.push('涨停后跌停');
      else {
        if (!before.zt.has(code) && zt.has(code)) marks.push('新涨停');
        else if (before.zt.has(code) && !zt.has(code)) marks.push('断板/未晋级');
        if (before.zb.has(code) && zt.has(code)) marks.push('炸板回封');
        else if (!before.zb.has(code) && zb.has(code)) marks.push('新炸板');
        if (!before.dt.has(code) && dt.has(code)) marks.push('跌停');
      }
      if (!before.hot.has(code) && hot.has(code)) marks.push('进入热榜');
      else if (before.hot.has(code) && !hot.has(code)) marks.push('掉出热榜');
      if (marks.length) alerts.push(`${w.name || code}：${marks.join('、')}`);
    }
  }
  if (!parts.length && !alerts.length) return null;
  return { at: new Date().toISOString(), parts, alerts };
}

function renderRefreshDelta() {
  const d = state.lastDelta;
  if (!d || (!d.parts.length && !d.alerts.length)) return '';
  return `<div class="refresh-delta" role="status">
    ${icon('refresh', 13)}<span class="rd-time">${fmtGenerated(d.at)} 较上次刷新</span>
    <span class="rd-items">${d.parts.map((p) => `<span class="rd-item">${esc(p)}</span>`).join('')}${d.alerts.map((p) => `<span class="rd-item alert">${esc(p)}</span>`).join('')}</span>
  </div>`;
}

async function fetchBootstrapData(force = false) {
  const url = STATIC_MODE
    ? staticDataUrl(`bootstrap.json?ts=${Date.now()}`)
    : `/api/bootstrap${force ? '?force=1' : ''}`;
  const res = await fetch(url, { cache: 'no-store' });
  let json = null;
  try { json = await res.json(); } catch {}
  if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error || `数据服务返回 HTTP ${res.status}`);
  return json.data;
}

async function hydrateWatchQuotes() {
  if (!M) return;
  if (STATIC_MODE) { state.watchQuotes.clear(); return; }
  const missing = state.watchlist.filter((w) => !M.allByCode.has(w.code));
  if (!missing.length) { state.watchQuotes.clear(); return; }
  const symbols = [...new Set(missing.map((w) => w.symbol || symbolFromCodeClient(w.code)).filter(Boolean))];
  if (!symbols.length) return;
  try {
    const res = await fetch(`/api/watch?symbols=${encodeURIComponent(symbols.join(','))}`, { cache: 'no-store' });
    const json = await res.json();
    if (res.ok && json?.ok) {
      for (const q of json.data || []) state.watchQuotes.set(q.code, q);
    }
  } catch {}
}

function renderBootError(err) {
  const view = document.getElementById('view');
  if (!view) return;
  view.innerHTML = `<div class="card"><div class="error-box">
    <div class="empty-icon">${icon('alert', 24)}</div>
    <h3>${STATIC_MODE ? '云端数据快照还没有准备好' : '还没有连上本地数据服务'}</h3>
    <p>${esc(err?.message || String(err))}</p>
    <p>${STATIC_MODE ? 'GitHub Actions 正在生成最新快照，稍等几分钟后再试。' : '请确认本地数据服务正在运行（默认端口 4780），再点下面的按钮重试。'}</p>
    <button type="button" class="primary-btn" data-action="retry-boot">再试一次</button>
  </div></div>`;
}

async function boot() {
  state.view = parseHash();
  document.documentElement.dataset.theme = state.theme;
  document.body.classList.add('is-loading');
  try {
    const data = await fetchBootstrapData(false);
    state.data = data;
    refreshModel();
    await hydrateWatchQuotes();
    state.nextRefreshAt = Date.now() + refreshInterval();
    document.body.classList.remove('is-loading');
    renderAll();
  } catch (err) {
    document.body.classList.remove('is-loading');
    renderBootError(err);
  }
}

async function loadBootstrap(force = false, opts = {}) {
  if (state.loading || !M) return;
  const before = captureRefreshBase();
  state.loading = true;
  document.body.classList.add('is-loading');
  renderTopbar();
  let error = null;
  let changed = false;
  try {
    const data = await fetchBootstrapData(force);
    state.data = data;
    refreshModel();
    state.lastDelta = buildRefreshDelta(before);
    await hydrateWatchQuotes();
    state.nextRefreshAt = Date.now() + refreshInterval();
    changed = true;
  } catch (err) {
    error = err;
  }
  state.loading = false;
  document.body.classList.remove('is-loading');
  if (changed) {
    renderAll();
    if (!opts.silent) {
      const warnings = state.data.meta?.warnings || [];
      showToast(warnings.length ? `已刷新，${warnings.length} 项数据源提示` : '已刷新 · 数据已更新', warnings.length ? 'err' : 'ok');
    }
    const alerts = state.lastDelta?.alerts || [];
    if (alerts.length) showToast(`自选异动：${alerts.join('；')}`, 'info');
  } else {
    renderTopbar();
    showToast(`刷新失败：${error?.message || '未知错误'}`, 'err');
  }
}

/* ==========================================================================
   Navigation & state-changing actions
   ========================================================================== */

function navigateTo(view) {
  closeSidebar();
  const target = '#' + view;
  if (location.hash === target) {
    state.view = view;
    state.modal = null;
    state.drawerCode = null;
    state.mobileShown = 20;
    renderAll();
    syncBodyLock();
    window.scrollTo({ top: 0, behavior: 'auto' });
  } else {
    location.hash = target;
  }
}

function resetLimitSort(pool) {
  const d = LIMIT_SORT_DEFAULT[pool] || LIMIT_SORT_DEFAULT.zt;
  state.limit.sortKey = d.key;
  state.limit.sortDir = d.dir;
}

function setLimitPool(pool) {
  if (!['zt', 'zb', 'dt'].includes(pool) || state.limit.pool === pool) return;
  state.limit.pool = pool;
  state.limit.filter = 'all';
  state.limit.query = '';
  state.mobileShown = 20;
  resetLimitSort(pool);
  renderView();
}

function sortLimitBy(key) {
  if (state.limit.sortKey === key) state.limit.sortDir = -state.limit.sortDir;
  else {
    state.limit.sortKey = key;
    state.limit.sortDir = ['name', 'industry', 'firstLimit', 'lastLimit'].includes(key) ? 1 : -1;
  }
  renderView();
}

function selectLimitDate(key) {
  if (!M || !/^\d{8}$/.test(key)) return;
  state.mobileShown = 20;
  const latest = M.meta.latestTradeDate;
  if (key === latest) {
    state.limit.date = null;
    state.limit.day = null;
    state.limit.error = '';
    state.limit.loading = false;
    state.limit.requestToken++;
    renderView();
    return;
  }
  if (key > latest) {
    showToast('所选日期晚于最新交易日', 'err');
    return;
  }
  state.limit.date = key;
  state.limit.error = '';
  state.limit.requestToken++;
  if (state.limit.cache[key]) {
    state.limit.day = state.limit.cache[key];
    state.limit.loading = false;
    renderView();
    return;
  }
  state.limit.day = null;
  state.limit.loading = true;
  renderView();
  fetchLimitDay(key, state.limit.requestToken);
}

async function fetchLimitDay(key, token = state.limit.requestToken) {
  try {
    const url = STATIC_MODE ? staticDataUrl(`day-${key}.json`) : `/api/day?date=${encodeURIComponent(key)}`;
    const res = await fetch(url, { cache: 'no-store' });
    let json = null;
    try { json = await res.json(); } catch {}
    if (!res.ok || !json?.ok) throw new Error(json?.error || `数据服务返回 HTTP ${res.status}`);
    if (state.limit.date !== key || token !== state.limit.requestToken) return;
    state.limit.cache[key] = json.data;
    state.limit.day = json.data;
    state.limit.loading = false;
    state.limit.error = '';
    renderView();
  } catch (err) {
    if (state.limit.date !== key || token !== state.limit.requestToken) return;
    state.limit.loading = false;
    state.limit.error = err?.message || String(err);
    renderView();
  }
}

function retryLimitDate() {
  if (!state.limit.date) { renderView(); return; }
  state.limit.error = '';
  state.limit.loading = true;
  state.limit.requestToken++;
  renderView();
  fetchLimitDay(state.limit.date, state.limit.requestToken);
}

function setHotSource(source) {
  if (source !== 'comp' && !M.listByKey.has(source)) return;
  state.hot.source = source;
  state.hot.query = '';
  state.hot.filter = 'all';
  state.hot.sortKey = source === 'comp' ? 'score' : 'rank';
  state.hot.sortDir = source === 'comp' ? -1 : 1;
  state.mobileShown = 20;
  renderView();
}

function sortHotBy(key) {
  if (state.hot.sortKey === key) state.hot.sortDir = -state.hot.sortDir;
  else {
    state.hot.sortKey = key;
    state.hot.sortDir = ['name', 'best', 'avg'].includes(key) ? 1 : -1;
  }
  renderView();
}

function switchRadarTab(tab) {
  if (!RADAR_TABS.some((t) => t.id === tab)) return;
  state.radar.tab = tab;
  state.radar.query = '';
  state.radar.scope = 'strong';
  state.mobileShown = 20;
  const d = RADAR_DEFAULT_SORT[tab];
  state.radar.sortKey = d.key;
  state.radar.sortDir = d.dir;
  renderView();
}

function sortRadarBy(key) {
  if (state.radar.sortKey === key) state.radar.sortDir = -state.radar.sortDir;
  else {
    state.radar.sortKey = key;
    state.radar.sortDir = key === 'name' ? 1 : -1;
  }
  renderView();
}

function sortThemeBy(key) {
  if (state.themes.sortKey === key) state.themes.sortDir = -state.themes.sortDir;
  else {
    state.themes.sortKey = key;
    state.themes.sortDir = key === 'name' ? 1 : -1;
  }
  renderView();
}

function gotoRadar(tab = 'double') {
  state.radar.tab = tab;
  state.radar.query = '';
  state.radar.scope = 'strong';
  const d = RADAR_DEFAULT_SORT[tab] || RADAR_DEFAULT_SORT.double;
  state.radar.sortKey = d.key;
  state.radar.sortDir = d.dir;
  navigateTo('radar');
}

function gotoTheme(name) {
  state.themes.query = name || '';
  state.themes.filter = 'all';
  state.themes.sortKey = 'limitCount';
  state.themes.sortDir = -1;
  navigateTo('themes');
}

function gotoLimitupLatest(reset = true) {
  if (reset) {
    state.limit.date = null;
    state.limit.day = null;
    state.limit.error = '';
    state.limit.loading = false;
    state.limit.pool = 'zt';
    state.limit.filter = 'all';
    state.limit.query = '';
    resetLimitSort('zt');
  }
  navigateTo('limitup');
}

function toggleWatch(code) {
  if (!M) return;
  const s = resolveStock(code);
  if (!s) return;
  const idx = state.watchlist.findIndex((w) => w.code === code);
  if (idx >= 0) {
    state.watchlist.splice(idx, 1);
    state.watchQuotes.delete(code);
    showToast(`已移出自选 · ${s.name}`);
  } else {
    state.watchlist.push({ code, symbol: s.symbol || symbolFromCodeClient(code), name: s.name || code });
    showToast(`已加入自选 · ${s.name}`, 'ok');
  }
  writeStored(LS.watch, JSON.stringify(state.watchlist));
  renderSidebar();
  renderView();
  renderDrawer();
}

function clearWatchlist() {
  if (!state.watchlist.length) return;
  const ok = window.confirm('清空全部自选观察？这只会清除本机浏览器里的自选记录，不影响行情与热榜数据。');
  if (!ok) return;
  state.watchlist = [];
  state.watchQuotes.clear();
  writeStored(LS.watch, '[]');
  renderSidebar();
  renderView();
  showToast('已清空自选观察');
}

function toggleTheme() {
  state.theme = state.theme === 'light' ? 'dark' : 'light';
  writeStored(LS.theme, state.theme);
  document.documentElement.dataset.theme = state.theme;
  renderTopbar();
}

function toggleAuto() {
  state.auto = !state.auto;
  writeStored(LS.auto, state.auto ? '1' : '0');
  if (state.auto) state.nextRefreshAt = Date.now() + refreshInterval();
  renderTopbar();
  updateCountdown();
  showToast(state.auto ? '已开启自动刷新' : '已暂停自动刷新；右上角仍可手动刷新');
}

async function copyStockCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast(`已复制股票代码 ${code}`, 'ok');
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      showToast(ok ? `已复制股票代码 ${code}` : '复制失败，请手动选择代码', ok ? 'ok' : 'err');
    } catch {
      showToast('复制失败，请手动选择代码', 'err');
    }
  }
}

/* ==========================================================================
   Mobile card views (rendered instead of wide tables under 820px)
   ========================================================================== */

function mobileFact(label, valueHtml, cls = '') {
  return `<div class="m-fact"><span>${esc(label)}</span><b class="${cls}">${valueHtml}</b></div>`;
}

function mobileMoreButton(total, shown) {
  if (shown >= total) return '';
  const remaining = total - shown;
  return `<button type="button" class="mobile-more-btn" data-action="mobile-show-more">显示更多 · 还有 ${remaining} 只 ${icon('chevronDown', 15)}</button>`;
}

function renderMobileLimitCards(pool, rows) {
  if (!rows.length) return '';
  const total = rows.length;
  const visible = rows.slice(0, state.mobileShown);
  const cards = visible.map((r) => {
    if (pool === 'zt') {
      const ratio = r.floatCap > 0 ? (r.fund || 0) / r.floatCap * 100 : 0;
      return `<article class="m-card">
        <div class="m-card-head">
          <div class="m-head-main">
            <div class="m-title-line">${stockNameButton(r.code, r.name)}${stockBadges(r, 'ladder')}</div>
            <div class="m-sub"><span>${esc(r.code)}</span><span>·</span><span>${esc(r.industry || '—')}</span><span>·</span><span>${r.isOneWord ? '一字板' : ((r.zbc || 0) > 0 ? `回封 ${r.zbc} 次` : '封板')}</span></div>
          </div>
          <div class="m-card-right"><span class="m-pct num ${pctClass(r.pct)}">${fmtPct(r.pct)}</span>${starButton(r.code)}</div>
        </div>
        <div class="m-facts">
          ${mobileFact('封单', fmtMoney(r.fund))}
          ${mobileFact('封流比', ratio.toFixed(2) + '%')}
          ${mobileFact('首封', fmtTime(r.firstLimit))}
          ${mobileFact('炸板', (r.zbc || 0) + ' 次')}
        </div>
        <div class="m-concepts">${reasonCell(r)}</div>
      </article>`;
    }
    if (pool === 'zb') {
      return `<article class="m-card">
        <div class="m-card-head">
          <div class="m-head-main">
            <div class="m-title-line">${stockNameButton(r.code, r.name)}<span class="badge amber">炸板${r.zbc ? ' ' + r.zbc + '次' : ''}</span></div>
            <div class="m-sub"><span>${esc(r.code)}</span><span>·</span><span>${esc(r.industry || '—')}</span></div>
          </div>
          <div class="m-card-right"><span class="m-pct num ${pctClass(r.pct)}">${fmtPct(r.pct)}</span>${starButton(r.code)}</div>
        </div>
        <div class="m-facts">
          ${mobileFact('炸板次数', (r.zbc || 0) + ' 次')}
          ${mobileFact('首封', fmtTime(r.firstLimit))}
          ${mobileFact('换手', Number(r.turnover || 0).toFixed(1) + '%')}
          ${mobileFact('流通市值', fmtMoney(r.floatCap))}
        </div>
      </article>`;
    }
    return `<article class="m-card">
      <div class="m-card-head">
        <div class="m-head-main">
          <div class="m-title-line">${stockNameButton(r.code, r.name)}<span class="badge green">跌停${r.days > 1 ? ' ' + r.days + '天' : ''}</span></div>
          <div class="m-sub"><span>${esc(r.code)}</span><span>·</span><span>${esc(r.industry || '—')}</span></div>
        </div>
        <div class="m-card-right"><span class="m-pct num ${pctClass(r.pct)}">${fmtPct(r.pct)}</span>${starButton(r.code)}</div>
      </div>
      <div class="m-facts">
        ${mobileFact('连续跌停', (r.days || 1) + ' 天')}
        ${mobileFact('最后封板', fmtTime(r.lastLimit))}
        ${mobileFact('换手', Number(r.turnover || 0).toFixed(1) + '%')}
        ${mobileFact('流通市值', fmtMoney(r.floatCap))}
      </div>
    </article>`;
  }).join('');
  return `<div class="mobile-cards" aria-label="${pool === 'zt' ? '涨停池' : pool === 'zb' ? '炸板池' : '跌停池'}移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

function renderMobileHotCards(rows) {
  if (!rows.length) return '';
  const total = rows.length;
  const visible = rows.slice(0, state.mobileShown);
  const cards = visible.map((s, i) => `<article class="m-card">
    <div class="m-card-head">
      <div class="m-head-main">
        <div class="m-title-line"><span class="m-rank">${String(i + 1).padStart(2, '0')}</span>${stockNameButton(s.code, s.name)}${stockBadges(s, 'hot')}</div>
        <div class="m-sub"><span class="stock-code">${esc(s.code)}</span><span>·</span><span>${s.appear}/${M.nLists} 榜</span><span>·</span><span>共识 ${s.consensus == null ? '—' : s.consensus}</span>${s.limitUp && s.fund ? `<span>·</span><span>封单 ${fmtMoney(s.fund)}</span>` : ''}</div>
      </div>
      <div class="m-card-right"><span class="m-pct num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span>${starButton(s.code)}</div>
    </div>
    <div class="m-score-band"><span class="label">综合热度</span>${scoreBar(s.score)}</div>
    <div class="m-source">${sourceRankGrid(s)}</div>
    <div class="m-concepts">${conceptInline(s)}</div>
  </article>`).join('');
  return `<div class="mobile-cards" aria-label="综合热度榜移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

function renderMobileHotSourceCards(rows) {
  if (!rows.length) return '';
  const total = rows.length;
  const visible = rows.slice(0, state.mobileShown);
  const cards = visible.map((it) => {
    const st = it._stock;
    const ch = it.rankChange;
    const chHtml = ch == null ? '—' : ch > 0 ? `↑ ${ch}` : ch < 0 ? `↓ ${Math.abs(ch)}` : '—';
    const tags = (it.concepts || []).map((c) => c.name);
    return `<article class="m-card">
      <div class="m-card-head">
        <div class="m-head-main">
          <div class="m-title-line"><span class="m-rank">${String(it.rank).padStart(2, '0')}</span>${stockNameButton(it.code, it.name)}${stockBadges(st, 'hot')}${it.popularity ? `<span class="badge gold sm">${esc(it.popularity)}</span>` : ''}</div>
          <div class="m-sub"><span class="stock-code">${esc(it.code)}</span>${st?.score != null ? `<span>·</span><span>综合热度 ${st.score.toFixed(1)}</span>` : ''}${st ? `<span>·</span><span>${st.appear}/${M.nLists} 榜</span>` : ''}</div>
        </div>
        <div class="m-card-right"><span class="m-pct num ${pctClass(it.pct)}">${fmtPct(it.pct)}</span>${starButton(it.code)}</div>
      </div>
      <div class="m-facts">
        ${mobileFact('热度值', fmtHeat(it.heat))}
        ${mobileFact('排名变动', chHtml, ch > 0 ? 'up' : ch < 0 ? 'down' : '')}
        ${mobileFact('上榜数', st ? `${st.appear}/${M.nLists}` : '—')}
        ${mobileFact('最佳名次', st && st.best != null ? '#' + st.best : '—')}
      </div>
      ${tags.length ? `<div class="m-concepts"><span class="concept-inline">${esc(tags.slice(0, 3).join(' · '))}${tags.length > 3 ? ' +' + (tags.length - 3) : ''}</span></div>` : ''}
    </article>`;
  }).join('');
  return `<div class="mobile-cards" aria-label="分榜明细移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

function renderMobileRadarCards(rows, tab) {
  if (!rows.length) return '';
  if (tab === 'double' || tab === 'resonance') return renderMobileHotCards(rows);
  const total = rows.length;
  const visible = rows.slice(0, state.mobileShown);
  const cards = visible.map((s, i) => {
    if (tab === 'diverge') {
      const rks = Object.values(s.ranks || {}).filter((v) => v != null);
      const range = rks.length ? `${Math.min(...rks)}–${Math.max(...rks)}` : '—';
      return `<article class="m-card">
        <div class="m-card-head">
          <div class="m-head-main">
            <div class="m-title-line"><span class="m-rank">${String(i + 1).padStart(2, '0')}</span>${stockNameButton(s.code, s.name)}${stockBadges(s, 'radar')}</div>
            <div class="m-sub"><span>${esc(s.code)}</span><span>·</span><span>共识度 ${s.consensus == null ? '—' : s.consensus}</span></div>
          </div>
          <div class="m-card-right"><span class="m-pct num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span>${starButton(s.code)}</div>
        </div>
        <div class="m-facts">
          ${mobileFact('名次标准差', s.sd.toFixed(1))}
          ${mobileFact('名次区间', range)}
          ${mobileFact('共识度', String(s.consensus == null ? '—' : s.consensus))}
          ${mobileFact('上榜数', `${s.appear}/${M.nLists}`)}
        </div>
        <div class="m-source">${sourceRankGrid(s)}</div>
        <div class="m-concepts">${conceptInline(s)}</div>
      </article>`;
    }
    const fromMeta = HOT_META.find((x) => x.key === s.riseSource);
    return `<article class="m-card">
      <div class="m-card-head">
        <div class="m-head-main">
          <div class="m-title-line"><span class="m-rank">${String(i + 1).padStart(2, '0')}</span>${stockNameButton(s.code, s.name)}${stockBadges(s, 'radar')}</div>
          <div class="m-sub"><span>${esc(s.code)}</span><span>·</span><span>${esc(fromMeta?.short || s.riseSource)}</span></div>
        </div>
        <div class="m-card-right"><span class="m-pct num ${pctClass(s.pct)}">${fmtPct(s.pct)}</span>${starButton(s.code)}</div>
      </div>
      <div class="m-facts">
        ${mobileFact('名次上升', '↑ ' + s.rise, 'up')}
        ${mobileFact('来自榜单', esc(fromMeta?.tiny || s.riseSource))}
        ${mobileFact('综合热度', s.score.toFixed(1))}
        ${mobileFact('上榜数', `${s.appear}/${M.nLists}`)}
      </div>
      <div class="m-concepts">${conceptInline(s)}</div>
    </article>`;
  }).join('');
  return `<div class="mobile-cards" aria-label="共振雷达移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

function renderMobileThemeCards(rows) {
  if (!rows.length) return '';
  const total = rows.length;
  const visible = rows.slice(0, state.mobileShown);
  const cards = visible.map((t, i) => {
    const sig = themeSignal(t);
    return `<article class="m-card">
      <div class="m-card-head">
        <div class="m-head-main">
          <div class="m-title-line"><span class="m-rank">${String(i + 1).padStart(2, '0')}</span><span class="stock-name" style="cursor:default">${esc(t.name)}</span><span class="badge ${sig.cls}">${sig.label}</span></div>
          <div class="m-sub">${esc(t.hotTag || (t.isPlate ? '同花顺概念热榜' : '涨停池概念聚合'))}${t.rank ? ` · 热榜 #${t.rank}` : ''}</div>
        </div>
        <div class="m-card-right"><span class="m-pct num ${t.pct == null ? 'flat' : pctClass(t.pct)}">${t.pct == null ? '—' : fmtPct(t.pct)}</span></div>
      </div>
      <div class="m-facts three">
        ${mobileFact('涨停池', t.limitCount + ' 只')}
        ${mobileFact('人气标的', t.hotCount + ' 只')}
        ${mobileFact('热榜 / 涨幅', t.rank ? '#' + t.rank : '—', t.pct == null ? '' : pctClass(t.pct))}
      </div>
      <div class="m-concepts">${renderThemeLeaders(t)}</div>
    </article>`;
  }).join('');
  return `<div class="mobile-cards" aria-label="主线题材移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

function mobileWatchStatus(s) {
  if (s.limitUp) return `<span class="badge red">${s.lbc >= 2 ? esc(s.highDays || s.lbc + '连板') : '涨停'}</span>`;
  if (s.isBroken) return `<span class="badge amber">炸板${s.zbc ? ' ' + s.zbc + '次' : ''}</span>`;
  if (s.isLimitDown) return '<span class="badge green">跌停</span>';
  if (s.isHot) return '<span class="badge gold">人气在榜</span>';
  return `<span class="watch-state muted"><span class="status-dot"></span>${s.pct == null ? '暂无最新报价' : '今日未入榜'}</span>`;
}

function renderMobileWatchCards(items) {
  if (!items.length) return '';
  const total = items.length;
  const visible = items.slice(0, state.mobileShown);
  const cards = visible.map((s) => `<article class="m-card">
    <div class="m-card-head">
      <div class="m-head-main">
        <div class="m-title-line">${stockNameButton(s.code, s.name)}<span class="stock-code">${esc(s.code)}</span></div>
        <div class="m-sub">${mobileWatchStatus(s)}</div>
      </div>
      <div class="m-card-right"><span class="m-pct num ${s.pct == null ? 'flat' : pctClass(s.pct)}">${fmtPct(s.pct)}</span>${starButton(s.code)}</div>
    </div>
    <div class="m-facts three">
      ${mobileFact('综合热度', s.score == null ? '—' : s.score.toFixed(1))}
      ${mobileFact('上榜数', s.isHot ? `${s.appear}/${M.nLists}` : '—')}
      ${mobileFact('最新价', fmtPrice(s.price))}
    </div>
    <div class="m-concepts">${conceptInline(s)}</div>
  </article>`).join('');
  return `<div class="mobile-cards" aria-label="自选观察移动端列表">${cards}</div>${mobileMoreButton(total, visible.length)}`;
}

/* ==========================================================================
   CSV exports (UTF-8 BOM, current filter / current sort)
   ========================================================================== */

function csvEscape(value) {
  const s = value == null ? '' : String(value);
  return '"' + s.replace(/"/g, '""') + '"';
}

function downloadCsv(label, header, rows) {
  if (!rows.length) { showToast('当前列表没有可导出的数据', 'err'); return; }
  const csv = '\ufeff' + [header, ...rows].map((r) => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tide-${label}-${M.meta.latestTradeDate}.csv`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast(`已导出 ${rows.length} 行 CSV`, 'ok');
}

function exportLimitCsv() {
  const pools = getLimitPools();
  if (!pools || pools.nonTrading) { showToast('当前没有可导出的涨停池数据', 'err'); return; }
  const pool = state.limit.pool;
  const rows = filterLimitRows(pools[pool] || []);
  if (pool === 'zt') {
    downloadCsv('limitup-zt', ['股票代码', '名称', '涨幅(%)', '连板数', '连板标签', '封单金额(元)', '封流比(%)', '首次封板', '最后封板', '炸板次数', '换手率(%)', '流通市值(元)', '总市值(元)', '涨停原因', '概念标签'],
      rows.map((r) => [r.code, r.name, r.pct, r.lbc, r.lbc >= 2 ? r.highDays : '首板', r.fund, r.floatCap > 0 ? (r.fund / r.floatCap * 100).toFixed(3) : '', fmtTime(r.firstLimit), fmtTime(r.lastLimit), r.zbc, r.turnover, r.floatCap, r.totalCap, r.reason, (r.concepts || []).map((c) => c.name).join(' / ')]));
  } else if (pool === 'zb') {
    downloadCsv('limitup-zb', ['股票代码', '名称', '涨幅(%)', '炸板次数', '首次封板', '换手率(%)', '流通市值(元)', '总市值(元)', '行业', '振幅(%)'],
      rows.map((r) => [r.code, r.name, r.pct, r.zbc, fmtTime(r.firstLimit), r.turnover, r.floatCap, r.totalCap, r.industry, r.amplitude]));
  } else {
    downloadCsv('limitup-dt', ['股票代码', '名称', '涨跌幅(%)', '连续跌停(天)', '最后封板', '封单金额(元)', '换手率(%)', '流通市值(元)', '总市值(元)', '行业'],
      rows.map((r) => [r.code, r.name, r.pct, r.days, fmtTime(r.lastLimit), r.fund, r.turnover, r.floatCap, r.totalCap, r.industry]));
  }
}

function exportHotCsv() {
  if (state.hot.source !== 'comp') {
    const list = M.listByKey.get(state.hot.source);
    if (!list) return;
    const rows = getHotSourceRows(list);
    downloadCsv(`hot-${state.hot.source}`, ['排名', '代码', '名称', '热度值', '排名变动', '涨跌幅(%)', '人气标签', '概念'],
      rows.map((it) => [it.rank, it.code, it.name, it.heat ?? '', it.rankChange ?? '', it.pct ?? '', it.popularity || '', (it.concepts || []).map((c) => c.name).join(' / ')]));
    return;
  }
  const rows = filterHotStocks(M.hotStocks);
  downloadCsv('hot-composite', ['序号', '代码', '名称', '综合热度分', '上榜数', '最佳名次', '平均名次', '共识度', '涨跌幅(%)', '涨停连板', '封单金额(元)', '概念', '同花顺1H', '同花顺24H', '东财人气', '雪球热股'],
    rows.map((s, i) => [i + 1, s.code, s.name, s.score, s.appear, s.best, s.avg == null ? '' : s.avg.toFixed(2), s.consensus ?? '', s.pct ?? '', s.limitUp ? (s.lbc >= 2 ? s.highDays : '涨停') : '', s.fund ?? '', (s.concepts || []).map((c) => c.name).join(' / '), s.ranks?.ths_h1 ?? '', s.ranks?.ths_24h ?? '', s.ranks?.em ?? '', s.ranks?.xq ?? '']));
}

function exportRadarCsv() {
  const tab = state.radar.tab || 'double';
  const rows = getRadarRows(tab, buildSurgingRows());
  if (tab === 'diverge') {
    downloadCsv('radar-diverge', ['序号', '代码', '名称', '同花顺1H', '同花顺24H', '东财人气', '雪球热股', '名次标准差', '共识度', '名次区间', '涨跌幅(%)', '概念'],
      rows.map((s, i) => {
        const rks = Object.values(s.ranks || {}).filter((v) => v != null);
        return [i + 1, s.code, s.name, s.ranks?.ths_h1 ?? '', s.ranks?.ths_24h ?? '', s.ranks?.em ?? '', s.ranks?.xq ?? '', s.sd.toFixed(2), s.consensus ?? '', rks.length ? `${Math.min(...rks)}-${Math.max(...rks)}` : '', s.pct ?? '', (s.concepts || []).map((c) => c.name).join(' / ')];
      }));
  } else if (tab === 'surging') {
    downloadCsv('radar-surging', ['序号', '代码', '名称', '名次上升', '来自榜单', '综合热度分', '涨跌幅(%)', '概念'],
      rows.map((s, i) => [i + 1, s.code, s.name, s.rise, HOT_META.find((x) => x.key === s.riseSource)?.short || s.riseSource, s.score, s.pct ?? '', (s.concepts || []).map((c) => c.name).join(' / ')]));
  } else {
    downloadCsv(`radar-${tab}`, ['序号', '代码', '名称', '连板', '同花顺1H', '同花顺24H', '东财人气', '雪球热股', '综合热度分', '共识度', '封单金额(元)', '涨跌幅(%)', '概念'],
      rows.map((s, i) => [i + 1, s.code, s.name, s.limitUp ? (s.lbc >= 2 ? s.lbc + '板' : '首板') : '', s.ranks?.ths_h1 ?? '', s.ranks?.ths_24h ?? '', s.ranks?.em ?? '', s.ranks?.xq ?? '', s.score, s.consensus ?? '', s.fund ?? '', s.pct ?? '', (s.concepts || []).map((c) => c.name).join(' / ')]));
  }
}

function exportThemesCsv() {
  const rows = filteredThemes();
  downloadCsv('themes', ['序号', '题材', '信号', '涨停池命中', '同花顺标注涨停家数', '人气标的数', '热榜名次', '热度值', '板块涨跌(%)', '热度标签', '代表标的'],
    rows.map((t, i) => [i + 1, t.name, themeSignal(t).label, t.limitCount, t.officialLimitCount ?? '', t.hotCount, t.rank ?? '', t.heat ?? '', t.pct ?? '', t.hotTag || '', [...new Set([...(t.limitNames || []), ...(t.hotNames || [])])].join(' / ')]));
}

function exportWatchCsv() {
  const items = state.watchlist.map((w) => resolveStock(w.code)).filter(Boolean);
  downloadCsv('watchlist', ['代码', '名称', '今日状态', '涨跌幅(%)', '综合热度分', '上榜数', '最新价', '概念'],
    items.map((s) => [s.code, s.name, s.limitUp ? (s.lbc >= 2 ? s.highDays : '涨停') : s.isBroken ? '炸板' : s.isLimitDown ? '跌停' : s.isHot ? '人气在榜' : '未入榜', s.pct ?? '', s.score ?? '', s.appear ?? '', s.price ?? '', (s.concepts || []).map((c) => c.name).join(' / ')]));
}

/* ==========================================================================
   Event delegation
   ========================================================================== */

document.addEventListener('click', (e) => {
  const navLink = e.target.closest('a.nav-item, a.side-brand');
  if (navLink) closeSidebar();
  const el = e.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  switch (action) {
    case 'toggle-sidebar': document.body.classList.toggle('sidebar-open'); break;
    case 'close-sidebar': closeSidebar(); break;
    case 'open-search': openSearch(); break;
    case 'close-modal': closeModal(); break;
    case 'open-weights': openWeights(); break;
    case 'close-drawer': closeDrawer(); break;
    case 'open-stock': openDrawer(el.dataset.code); break;
    case 'toggle-watch': toggleWatch(el.dataset.code); break;
    case 'refresh': loadBootstrap(true); break;
    case 'toggle-theme': toggleTheme(); break;
    case 'toggle-auto': toggleAuto(); break;
    case 'toggle-alerts':
      state.alerts = !state.alerts;
      writeStored(LS.alerts, state.alerts ? '1' : '0');
      renderSidebar();
      showToast(state.alerts ? '自选异动提醒已开启（页面打开时生效）' : '自选异动提醒已关闭', 'info');
      break;
    case 'retry-boot': boot(); break;
    case 'search-open': {
      const code = el.dataset.code;
      if (code) { state.modal = null; state.searchQuery = ''; state.drawerCode = code; renderModal(); renderDrawer(); syncBodyLock(); }
      break;
    }
    case 'goto-radar': gotoRadar(el.dataset.tab || 'double'); break;
    case 'goto-limitup': gotoLimitupLatest(true); break;
    case 'goto-themes':
      state.themes.query = ''; state.themes.filter = 'all'; state.themes.sortKey = 'limitCount'; state.themes.sortDir = -1;
      navigateTo('themes'); break;
    case 'open-theme': gotoTheme(el.dataset.name || ''); break;
    case 'set-hot-source': setHotSource(el.dataset.source); break;
    case 'set-hot-filter': state.hot.filter = el.dataset.filter; state.mobileShown = 20; renderView(); break;
    case 'sort-hot': sortHotBy(el.dataset.key); break;
    case 'set-limit-filter': state.limit.filter = el.dataset.filter; state.mobileShown = 20; renderView(); break;
    case 'sort-limit': sortLimitBy(el.dataset.key); break;
    case 'switch-pool': setLimitPool(el.dataset.pool); break;
    case 'limit-date-prev': if (el.dataset.date) selectLimitDate(el.dataset.date); break;
    case 'limit-date-next': if (el.dataset.date) selectLimitDate(el.dataset.date); break;
    case 'limit-date-latest': selectLimitDate(M.meta.latestTradeDate); break;
    case 'retry-limit-date': retryLimitDate(); break;
    case 'set-radar-tab': switchRadarTab(el.dataset.tab); break;
    case 'set-radar-scope': state.radar.scope = el.dataset.scope; state.mobileShown = 20; renderView(); break;
    case 'sort-radar': sortRadarBy(el.dataset.key); break;
    case 'set-theme-filter': state.themes.filter = el.dataset.filter; state.mobileShown = 20; renderView(); break;
    case 'sort-theme': sortThemeBy(el.dataset.key); break;
    case 'reset-theme-filter': state.themes.query = ''; state.themes.filter = 'all'; state.themes.sortKey = 'limitCount'; state.themes.sortDir = -1; state.mobileShown = 20; renderView(); break;
    case 'set-weight-preset': applyWeightPreset(el.dataset.preset); break;
    case 'reset-weights': resetWeights(); break;
    case 'clear-watchlist': clearWatchlist(); break;
    case 'copy-code': copyStockCode(el.dataset.code); break;
    case 'export-limit': exportLimitCsv(); break;
    case 'export-hot': exportHotCsv(); break;
    case 'export-hot-source': exportHotCsv(); break;
    case 'export-radar': exportRadarCsv(); break;
    case 'export-themes': exportThemesCsv(); break;
    case 'export-watch': exportWatchCsv(); break;
    case 'mobile-show-more': state.mobileShown += 20; renderView(); break;
    default: break;
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (!t) return;
  if (t.id === 'limitSearch') { state.limit.query = t.value; state.mobileShown = 20; rerenderViewKeepFocus('limitSearch'); }
  else if (t.id === 'hotSearch') { state.hot.query = t.value; state.mobileShown = 20; rerenderViewKeepFocus('hotSearch'); }
  else if (t.id === 'radarSearch') { state.radar.query = t.value; state.mobileShown = 20; rerenderViewKeepFocus('radarSearch'); }
  else if (t.id === 'themesSearch') { state.themes.query = t.value; state.mobileShown = 20; rerenderViewKeepFocus('themesSearch'); }
  else if (t.id === 'globalSearchInput') { state.searchQuery = t.value; state.searchIndex = 0; updateSearchResults(); }
  else if (t.dataset?.weightRange) { applyWeightChange(t.dataset.weightRange, t.value); }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (!t) return;
  if (t.id === 'limitDate') {
    const key = keyFromIso(t.value);
    if (key) selectLimitDate(key);
  } else if (t.dataset?.weightNumber) {
    applyWeightChange(t.dataset.weightNumber, t.value);
  }
});

document.addEventListener('keydown', (e) => {
  if (state.modal === 'search') {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!state.searchResultCodes.length) return;
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      state.searchIndex = (state.searchIndex + delta + state.searchResultCodes.length) % state.searchResultCodes.length;
      updateSearchResults();
      return;
    }
    if (e.key === 'Enter' && document.activeElement?.id === 'globalSearchInput') {
      const code = state.searchResultCodes[state.searchIndex];
      if (code) {
        e.preventDefault();
        state.modal = null; state.searchQuery = ''; state.drawerCode = code;
        renderModal(); renderDrawer(); syncBodyLock();
      }
      return;
    }
  }
  if (e.key === 'Escape') {
    if (state.modal) { e.preventDefault(); closeModal(); return; }
    if (state.drawerCode) { e.preventDefault(); closeDrawer(); return; }
    if (document.body.classList.contains('sidebar-open')) { e.preventDefault(); closeSidebar(); return; }
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (!state.modal) openSearch();
    return;
  }
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable;
  if (e.key === '/' && !typing && !state.modal && M) {
    e.preventDefault();
    openSearch();
  }
});

window.addEventListener('hashchange', () => {
  state.view = parseHash();
  state.modal = null;
  state.drawerCode = null;
  state.searchQuery = '';
  state.mobileShown = 20;
  closeSidebar();
  renderAll();
  syncBodyLock();
  window.scrollTo({ top: 0, behavior: 'auto' });
});

mobileCardsMedia.addEventListener?.('change', () => {
  if (M) renderView();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && state.auto && M && !state.loading && !state.modal && Date.now() >= state.nextRefreshAt) {
    loadBootstrap(false, { silent: true });
  }
});

function tick() {
  updateCountdown();
  if (!M || !state.auto || !state.nextRefreshAt || state.loading) return;
  if (Date.now() < state.nextRefreshAt) return;
  if (state.modal) { state.nextRefreshAt = Date.now() + 10000; return; }
  if (document.hidden) { state.nextRefreshAt = Date.now() + 30000; return; }
  loadBootstrap(false, { silent: true });
}

/* ==========================================================================
   Start
   ========================================================================== */

state.view = parseHash();
document.documentElement.dataset.theme = state.theme;
boot();
setInterval(tick, 1000);
