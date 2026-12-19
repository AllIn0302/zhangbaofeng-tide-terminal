/**
 * Zhang Baofeng · 短线情绪终端 · 纯函数数据模型
 * 不依赖 DOM，可独立用于 Node 回归测试。
 */

export const HOT_META = [
  { key: 'ths_h1', tiny: '同1H', short: '同花顺 1H', name: '同花顺人气 · 1小时', color: '#e76445', defaultWeight: 10 },
  { key: 'ths_24h', tiny: '同24H', short: '同花顺 24H', name: '同花顺人气 · 24小时', color: '#e3a33e', defaultWeight: 40 },
  { key: 'em', tiny: '东财', short: '东财人气', name: '东方财富人气榜', color: '#3c82c4', defaultWeight: 40 },
  { key: 'xq', tiny: '雪球', short: '雪球热股', name: '雪球热股榜', color: '#198b79', defaultWeight: 10 },
];

export const DEFAULT_WEIGHTS = Object.fromEntries(HOT_META.map((x) => [x.key, x.defaultWeight]));
export const WEIGHT_PRESETS = [
  { id: 'classic', label: '经典配比', desc: '文章同款 · 10 / 40 / 40 / 10', weights: { ths_h1: 10, ths_24h: 40, em: 40, xq: 10 } },
  { id: 'short', label: '短线快照', desc: '更重视 1 小时热度 · 40 / 25 / 25 / 10', weights: { ths_h1: 40, ths_24h: 25, em: 25, xq: 10 } },
  { id: 'even', label: '全网均衡', desc: '让四张榜更平均地发声 · 25 / 30 / 30 / 15', weights: { ths_h1: 25, ths_24h: 30, em: 30, xq: 15 } },
];

const WEIGHTED_FACTORS = [
  ['封板质量', 0.20],
  ['接力溢价', 0.20],
  ['晋级动能', 0.15],
  ['连板高度', 0.15],
  ['人气共振', 0.15],
  ['涨跌停强弱', 0.15],
];

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function clamp(v, min, max) {
  const n = Number(v);
  return Math.max(min, Math.min(max, Number.isFinite(n) ? n : 0));
}

export function fmtPct(v, digits = 2) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  if (Math.abs(n) < 0.0005) return (0).toFixed(digits) + '%';
  return (n > 0 ? '+' : '') + n.toFixed(digits) + '%';
}

export function fmtPlainPct(v, digits = 1) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return Number(v).toFixed(digits) + '%';
}

export function pctClass(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) < 0.0005) return 'flat';
  return n > 0 ? 'up' : 'down';
}

export function fmtPrice(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  return Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function fmtMoney(v) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  if (abs >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (abs >= 1e4) return Math.round(n / 1e4).toLocaleString('zh-CN') + '万';
  return Math.round(n).toLocaleString('zh-CN');
}

export function fmtHeat(v) {
  if (v == null || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const abs = Math.abs(n);
  if (abs >= 1e8) return (n / 1e8).toFixed(2) + '亿';
  if (abs >= 1e4) return (n / 1e4).toFixed(1) + '万';
  return Math.round(n).toLocaleString('zh-CN');
}

export function fmtTime(v, withSeconds = false) {
  if (v == null || v === '') return '—';
  const s = String(Math.round(Number(v))).padStart(6, '0');
  return `${s.slice(0, 2)}:${s.slice(2, 4)}${withSeconds ? ':' + s.slice(4, 6) : ''}`;
}

export function keyFromIso(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  return m ? `${m[1]}${m[2]}${m[3]}` : '';
}

export function isoFromKey(key) {
  return /^\d{8}$/.test(String(key || '')) ? `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6, 8)}` : '';
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function weekdayFromKey(key) {
  if (!/^\d{8}$/.test(String(key || ''))) return '';
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  return WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function fmtDateKey(key, opts = {}) {
  if (!/^\d{8}$/.test(String(key || ''))) return '—';
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(4, 6));
  const d = Number(key.slice(6, 8));
  if (opts.short) return `${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  return `${opts.year ? y + '年' : ''}${m}月${d}日 ${weekdayFromKey(key)}`;
}

export function fmtGenerated(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('hour')}:${get('minute')}:${get('second')}`;
}

export function fmtGeneratedDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value || '';
  return `${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

export function medianOf(values) {
  const a = values.filter((v) => v != null && Number.isFinite(Number(v))).map(Number).sort((x, y) => x - y);
  if (!a.length) return null;
  return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
}

function conceptName(c) {
  return String(typeof c === 'string' ? c : c?.name || '').trim();
}

function normalizeThemeText(s) {
  return String(s || '').toLowerCase().normalize('NFKC').replace(/[\s\-_·/\\（）()【】[\]]/g, '');
}

export function themeMatch(a, b) {
  const na = normalizeThemeText(a);
  const nb = normalizeThemeText(b);
  if (!na || !nb) return false;
  if (na === nb || na.includes(nb) || nb.includes(na)) return true;
  let i = 0;
  const min = Math.min(na.length, nb.length);
  while (i < min && na[i] === nb[i]) i++;
  if (i >= 3) return true;
  if (i >= 2 && /[\u4e00-\u9fff]/.test(na[i - 1])) return true;
  return false;
}

function normalizeWeightsFor(keys, weightsInput) {
  const input = weightsInput && typeof weightsInput === 'object' ? weightsInput : {};
  const raw = {};
  let sum = 0;
  for (const k of keys) {
    const v = Number(input[k] ?? DEFAULT_WEIGHTS[k] ?? 0);
    raw[k] = Number.isFinite(v) ? clamp(v, 0, 100) : 0;
    sum += raw[k];
  }
  if (sum <= 0 && keys.length) {
    for (const k of keys) {
      raw[k] = 1;
      sum += 1;
    }
  }
  const normalized = {};
  for (const k of keys) normalized[k] = sum > 0 ? raw[k] / sum : 0;
  return { raw, normalized, sum };
}

function rawScoreFor(stock, normalizedWeights, listLenByKey) {
  let raw = 0;
  for (const [key, rank] of Object.entries(stock.ranks)) {
    const len = listLenByKey[key] || 1;
    raw += (normalizedWeights[key] || 0) * (1 - (rank - 1) / Math.max(1, len));
  }
  return raw;
}

function sentimentFor(stats, previous, hotStocks, nLists) {
  const factors = [];
  const push = (id, label, value, score, weight) => factors.push({ id, label, value, score: Math.round(clamp(score, 0, 100)), weight });
  if (stats.sealRate != null) push('seal', '封板质量', `${stats.sealRate.toFixed(1)}%`, stats.sealRate, 0.20);
  if (previous && previous.avgPct != null) {
    push('premium', '接力溢价', fmtPct(previous.avgPct), clamp(50 + Number(previous.avgPct) * 8, 0, 100), 0.20);
  }
  if (previous && previous.promotionRate != null) {
    push('promotion', '晋级动能', `${Number(previous.promotionRate).toFixed(1)}%`, Number(previous.promotionRate) * 2.5, 0.15);
  }
  push('height', '连板高度', `${stats.maxLbc} 板`, (stats.maxLbc / 7) * 100, 0.15);
  if (hotStocks.length) {
    const threshold = Math.max(2, nLists - 1);
    const resonant = hotStocks.filter((s) => s.appear >= threshold).length;
    push('resonance', '人气共振', `${resonant}/${hotStocks.length}`, (resonant / hotStocks.length) * 100, 0.15);
  }
  if (stats.ztCount + stats.dtCount > 0) {
    push('breadth', '涨跌停强弱', `${stats.ztCount}/${stats.dtCount}`, (stats.ztCount / (stats.ztCount + stats.dtCount)) * 100, 0.15);
  }
  if (stats.breadthUp + stats.breadthDown > 0) {
    push('advance', '个股涨跌', `${stats.breadthUp}/${stats.breadthDown}`, stats.breadthUpRatio, 0.15);
  }
  const weightSum = factors.reduce((sum, f) => sum + f.weight, 0) || 1;
  const score = Math.round(factors.reduce((sum, f) => sum + f.score * f.weight, 0) / weightSum);
  let label = '冰点';
  let tone = 'cold';
  if (score >= 80) { label = '沸腾'; tone = 'hot'; }
  else if (score >= 65) { label = '偏热'; tone = 'warm'; }
  else if (score >= 50) { label = '偏暖'; tone = 'warm'; }
  else if (score >= 35) { label = '偏冷'; tone = 'cool'; }

  const chunks = [];
  if (stats.sealRate != null) chunks.push(`封板率 ${stats.sealRate.toFixed(1)}%`);
  if (previous && previous.avgPct != null) chunks.push(`昨日涨停溢价 ${fmtPct(previous.avgPct)}`);
  if (previous && previous.promotionRate != null) chunks.push(`晋级率 ${Number(previous.promotionRate).toFixed(1)}%`);
  if (stats.breadthUp != null && stats.breadthDown != null) chunks.push(`全市场涨 ${stats.breadthUp} / 跌 ${stats.breadthDown}`);
  const lead = chunks.join('，') || '核心数据待补齐';
  let narrative = '';
  if (score >= 65) {
    narrative = `${lead}，短线承接明显升温；最高 ${stats.maxLbc} 板，热度扩散的同时也要留意高位分歧。`;
  } else if (score >= 50) {
    narrative = `${lead}，短线承接改善；最高 ${stats.maxLbc} 板，情绪修复中，空间高度仍待打开。`;
  } else if (score >= 35) {
    narrative = `${lead}，情绪仍偏谨慎；最高 ${stats.maxLbc} 板，等待封板质量与接力溢价同步改善。`;
  } else {
    narrative = `${lead}，市场情绪处于冰点区域；最高 ${stats.maxLbc} 板，控制节奏、等待企稳信号。`;
  }
  return { score, label, tone, factors, narrative };
}

function percentileRank(value, values) {
  const list = values.filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
  if (value == null || !Number.isFinite(Number(value)) || !list.length) return null;
  return Math.round(list.filter((v) => v <= Number(value)).length / list.length * 100);
}

function buildCycle(stats, history) {
  const H = (history || []).filter((h) => h && Number.isFinite(Number(h.ztCount))).slice(-10);
  if (H.length < 3) return null;
  const prev = H[H.length - 2];
  const ztPct = percentileRank(stats.ztCount, H.map((h) => h.ztCount));
  const sealPct = percentileRank(stats.sealRate, H.map((h) => h.sealRate));
  const heightPct = percentileRank(stats.maxLbc, H.map((h) => h.maxLbc));
  const prevSeal = Number.isFinite(Number(prev.sealRate)) ? Number(prev.sealRate) : null;
  const prevZt = Number.isFinite(Number(prev.ztCount)) ? Number(prev.ztCount) : null;
  const prevDt = Number.isFinite(Number(prev.dtCount)) ? Number(prev.dtCount) : null;
  const ztChange = prevZt == null ? null : stats.ztCount - prevZt;
  const sealChange = stats.sealRate != null && prevSeal != null ? Math.round((stats.sealRate - prevSeal) * 10) / 10 : null;
  const dtChange = prevDt == null ? null : stats.dtCount - prevDt;
  let key = 'range';
  let label = '震荡';
  if (ztPct != null && ztPct <= 20 && (stats.sealRate ?? 0) < 55) { key = 'ice'; label = '冰点'; }
  else if (ztPct != null && ztPct >= 80 && (stats.sealRate ?? 0) >= 70 && stats.maxLbc >= 5) { key = 'peak'; label = '高潮'; }
  else if (ztChange != null && ztChange < 0 && ((dtChange != null && dtChange > 0) || (sealChange != null && sealChange < 0))) { key = 'retreat'; label = '退潮'; }
  else if (ztChange > 0 && sealChange != null && sealChange >= 0) {
    if (ztPct != null && ztPct >= 60 && stats.maxLbc >= 4) { key = 'ferment'; label = '发酵'; }
    else { key = 'repair'; label = '修复'; }
  } else if (ztChange != null && ztChange >= 0 && sealChange != null && sealChange < 0) { key = 'diverge'; label = '分歧'; }
  const bits = [];
  if (prevZt != null && prevZt !== stats.ztCount) bits.push(`涨停 ${prevZt}→${stats.ztCount}`);
  if (sealChange) bits.push(`封板率 ${sealChange > 0 ? '+' : ''}${sealChange.toFixed(1)}pt`);
  if (prevDt != null && dtChange) bits.push(`跌停 ${prevDt}→${stats.dtCount}`);
  if (!bits.length) bits.push('涨停家数与封板率较昨日基本持平');
  const description = `${bits.join('，')}。涨停家数处于近10日 ${ztPct ?? '—'}% 分位，封板率 ${sealPct ?? '—'}% 分位，最高 ${stats.maxLbc} 板。`;
  return { key, label, description, ztPct, sealPct, heightPct, ztChange, sealChange, dtChange };
}

function computeThemes(data, hotStocks) {
  const zt = data.zt || [];
  const plates = data.plates || [];
  const hotByCode = new Map(hotStocks.map((s) => [s.code, s]));
  const themes = [];
  const coveredByPlate = [];

  for (const p of plates) {
    const limitStocks = zt.filter((s) => (s.concepts || []).some((c) => themeMatch(conceptName(c), p.name)));
    const hotMatched = hotStocks.filter((s) => (s.concepts || []).some((c) => themeMatch(conceptName(c), p.name)));
    const officialCountRaw = /(\d+)\s*家涨停/.exec(p.tag || p.hotTag || '');
    const officialLimitCount = officialCountRaw ? Number(officialCountRaw[1]) : null;
    limitStocks.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.fund || 0) - (a.fund || 0));
    hotMatched.sort((a, b) => (b.score || 0) - (a.score || 0));
    const row = {
      name: p.name,
      code: p.code || '',
      rank: p.rank || null,
      heat: p.heat ?? null,
      pct: p.pct ?? null,
      rankChange: p.rankChange || 0,
      hotTag: p.hotTag || '',
      tag: p.tag || '',
      etfName: p.etfName || '',
      etfPct: p.etfPct ?? null,
      officialLimitCount,
      limitCount: limitStocks.length,
      hotCount: hotMatched.length,
      limitNames: limitStocks.slice(0, 5).map((s) => s.name),
      hotNames: hotMatched.slice(0, 4).map((s) => s.name),
      limitStocks: limitStocks.slice(0, 5).map((s) => ({ code: s.code, name: s.name })),
      hotStocks: hotMatched.slice(0, 4).map((s) => ({ code: s.code, name: s.name })),
      isPlate: true,
    };
    themes.push(row);
    coveredByPlate.push(row);
  }

  const extraCounts = new Map();
  for (const s of zt) {
    const seen = new Set();
    for (const c of s.concepts || []) {
      const name = conceptName(c);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      if (coveredByPlate.some((p) => themeMatch(name, p.name))) continue;
      if (!extraCounts.has(name)) extraCounts.set(name, []);
      extraCounts.get(name).push(s);
    }
  }

  const extras = [...extraCounts.entries()]
    .filter(([, stocks]) => stocks.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh'))
    .slice(0, 14);
  for (const [name, limitStocks] of extras) {
    const hotMatched = hotStocks.filter((s) => (s.concepts || []).some((c) => themeMatch(conceptName(c), name)));
    hotMatched.sort((a, b) => (b.score || 0) - (a.score || 0));
    limitStocks.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.fund || 0) - (a.fund || 0));
    themes.push({
      name,
      code: '',
      rank: null,
      heat: null,
      pct: null,
      rankChange: 0,
      hotTag: '',
      tag: '',
      etfName: '',
      etfPct: null,
      officialLimitCount: null,
      limitCount: limitStocks.length,
      hotCount: hotMatched.length,
      limitNames: limitStocks.slice(0, 5).map((s) => s.name),
      hotNames: hotMatched.slice(0, 4).map((s) => s.name),
      limitStocks: limitStocks.slice(0, 5).map((s) => ({ code: s.code, name: s.name })),
      hotStocks: hotMatched.slice(0, 4).map((s) => ({ code: s.code, name: s.name })),
      isPlate: false,
    });
  }
  return themes;
}

export function computeModel(data, weightsInput) {
  const lists = data?.hot?.lists || [];
  const listByKey = new Map(lists.map((l) => [l.key, l]));
  const keys = HOT_META.map((x) => x.key).filter((k) => listByKey.has(k));
  const nLists = keys.length;
  const listLenByKey = Object.fromEntries(lists.map((l) => [l.key, l.items?.length || 1]));
  const defaultNorm = normalizeWeightsFor(keys, DEFAULT_WEIGHTS).normalized;
  const weightInfo = normalizeWeightsFor(keys, weightsInput);
  const normWeights = weightInfo.normalized;

  const zt = data?.zt || [];
  const zb = data?.zb || [];
  const dt = data?.dt || [];
  const breadth = data?.breadth || null;
  const tenDay = data?.tenDay || null;
  const indexList = data?.indices || [];
  const ztByCode = new Map(zt.map((r) => [r.code, r]));

  const agg = new Map();
  for (const L of lists) {
    for (const it of L.items || []) {
      if (!it || !it.code) continue;
      if (!agg.has(it.code)) {
        agg.set(it.code, {
          code: it.code,
          symbol: it.symbol || '',
          name: it.name || it.code,
          ranks: {},
          pcts: {},
          metas: {},
          _hotConcepts: [],
          _prices: [],
        });
      }
      const s = agg.get(it.code);
      if (!s.symbol && it.symbol) s.symbol = it.symbol;
      if (!s.name && it.name) s.name = it.name;
      s.ranks[L.key] = Math.max(1, Number(it.rank) || 1);
      s.pcts[L.key] = it.pct == null ? null : Number(it.pct);
      s.metas[L.key] = {
        heat: it.heat ?? null,
        rankChange: it.rankChange ?? null,
        popularity: it.popularity || '',
        price: it.price ?? null,
        name: it.name || '',
      };
      if (it.price != null && Number.isFinite(Number(it.price))) s._prices.push(Number(it.price));
      for (const c of it.concepts || []) {
        const name = conceptName(c);
        if (name) s._hotConcepts.push(name);
      }
    }
  }

  const hotStocks = [];
  for (const s of agg.values()) {
    const rKeys = Object.keys(s.ranks);
    s.appear = rKeys.length;
    const ranks = rKeys.map((k) => s.ranks[k]);
    s.best = Math.min(...ranks);
    s.avg = ranks.reduce((a, b) => a + b, 0) / Math.max(1, ranks.length);
    const mean = s.avg;
    s.sd = Math.sqrt(ranks.reduce((sum, r) => sum + (r - mean) ** 2, 0) / Math.max(1, ranks.length));
    s.consensus = s.appear >= 2 ? Math.round(100 / (1 + s.sd / 7)) : null;
    s.defaultRaw = rawScoreFor(s, defaultNorm, listLenByKey);
    s.raw = rawScoreFor(s, normWeights, listLenByKey);
    s.pct = medianOf(rKeys.map((k) => s.pcts[k]));
    const validPcts = rKeys.map((k) => s.pcts[k]).filter((v) => v != null && Number.isFinite(Number(v))).map(Number);
    s.pctMin = validPcts.length ? Math.min(...validPcts) : null;
    s.pctMax = validPcts.length ? Math.max(...validPcts) : null;
    s.price = s._prices.length ? s._prices[0] : null;
    s.limitUp = false;
    s.floor = s.pct != null && s.pct <= -9.8;
    s.isBroken = false;
    s.isLimitDown = false;
    s.isHot = true;

    const ltc = ztByCode.get(s.code);
    if (ltc) {
      Object.assign(s, {
        limitUp: true,
        lbc: ltc.lbc,
        highDays: ltc.highDays,
        isOneWord: ltc.isOneWord,
        zbc: ltc.zbc,
        reopened: ltc.reopened,
        fund: ltc.fund,
        firstLimit: ltc.firstLimit,
        lastLimit: ltc.lastLimit,
        turnover: ltc.turnover,
        floatCap: ltc.floatCap,
        totalCap: ltc.totalCap,
        amount: ltc.amount,
        industry: ltc.industry,
        stats: ltc.stats,
      });
      if (ltc.price != null && Number.isFinite(Number(ltc.price))) s.price = Number(ltc.price);
      if (ltc.name && (!s.name || s.name === s.code)) s.name = ltc.name;
    }

    const cMap = new Map();
    if (ltc?.concepts?.length) {
      for (const c of ltc.concepts) {
        const name = conceptName(c);
        if (name) cMap.set(name, c.pct ?? null);
      }
    }
    for (const name of s._hotConcepts) if (!cMap.has(name)) cMap.set(name, null);
    s.concepts = [...cMap.entries()]
      .map(([name, pct]) => ({ name, pct }))
      .sort((a, b) => {
        const ap = a.pct == null ? -999 : a.pct;
        const bp = b.pct == null ? -999 : b.pct;
        return bp - ap || a.name.localeCompare(b.name, 'zh');
      });
    delete s._hotConcepts;
    delete s._prices;
    hotStocks.push(s);
  }

  // 默认权重下的“影子排名”，权重调整后用于提示排名迁移。
  const defaultSorted = [...hotStocks].sort((a, b) => b.defaultRaw - a.defaultRaw || b.appear - a.appear || a.best - b.best);
  defaultSorted.forEach((s, i) => { s.defaultRank = i + 1; });

  const maxRaw = hotStocks.reduce((max, s) => Math.max(max, s.raw), 0);
  for (const s of hotStocks) s.score = maxRaw > 0 ? Math.round((s.raw / maxRaw) * 1000) / 10 : 0;
  hotStocks.sort((a, b) => b.raw - a.raw || b.appear - a.appear || a.best - b.best || a.code.localeCompare(b.code));
  hotStocks.forEach((s, i) => { s.rank = i + 1; });
  const hotByCode = new Map(hotStocks.map((s) => [s.code, s]));

  const allByCode = new Map(hotStocks.map((s) => [s.code, s]));
  const stubFromZt = (r) => ({
    code: r.code,
    symbol: r.symbol,
    name: r.name,
    pct: r.pct,
    price: r.price,
    limitUp: true,
    lbc: r.lbc,
    highDays: r.highDays,
    isOneWord: r.isOneWord,
    zbc: r.zbc,
    reopened: r.reopened,
    fund: r.fund,
    firstLimit: r.firstLimit,
    lastLimit: r.lastLimit,
    turnover: r.turnover,
    floatCap: r.floatCap,
    totalCap: r.totalCap,
    amount: r.amount,
    industry: r.industry,
    concepts: r.concepts || [],
    stats: r.stats,
    appear: 0,
    ranks: {},
    pcts: {},
    metas: {},
    score: null,
    rank: null,
    best: null,
    avg: null,
    sd: null,
    consensus: null,
    isHot: false,
    isBroken: false,
    isLimitDown: false,
  });
  for (const r of zt) if (!allByCode.has(r.code)) allByCode.set(r.code, stubFromZt(r));
  for (const r of zb) {
    if (allByCode.has(r.code)) {
      allByCode.get(r.code).isBroken = true;
    } else {
      allByCode.set(r.code, {
        code: r.code,
        symbol: r.symbol,
        name: r.name,
        pct: r.pct,
        price: r.price,
        limitUp: false,
        isBroken: true,
        isLimitDown: false,
        isHot: false,
        zbc: r.zbc,
        firstLimit: r.firstLimit,
        turnover: r.turnover,
        floatCap: r.floatCap,
        totalCap: r.totalCap,
        industry: r.industry,
        concepts: [],
        appear: 0,
        ranks: {},
        pcts: {},
        metas: {},
        score: null,
        rank: null,
        best: null,
        avg: null,
        sd: null,
        consensus: null,
      });
    }
  }
  for (const r of dt) {
    if (allByCode.has(r.code)) {
      allByCode.get(r.code).isLimitDown = true;
    } else {
      allByCode.set(r.code, {
        code: r.code,
        symbol: r.symbol,
        name: r.name,
        pct: r.pct,
        price: r.price,
        limitUp: false,
        isBroken: false,
        isLimitDown: true,
        isHot: false,
        days: r.days,
        lastLimit: r.lastLimit,
        turnover: r.turnover,
        floatCap: r.floatCap,
        totalCap: r.totalCap,
        industry: r.industry,
        fund: r.fund,
        concepts: [],
        appear: 0,
        ranks: {},
        pcts: {},
        metas: {},
        score: null,
        rank: null,
        best: null,
        avg: null,
        sd: null,
        consensus: null,
      });
    }
  }

  // 把 10 日榜的标也放进统一股票索引，这样搜索结果、自选和详情抽屉都能直接打开。
  for (const r of tenDay?.topGainers || []) {
    if (!r?.code) continue;
    const stub = {
      code: r.code, symbol: r.symbol || '', name: r.name || r.code, pct: r.pct ?? null, price: r.price ?? null,
      limitUp: false, isHot: false, isBroken: false, isLimitDown: false, appear: 0,
      ranks: {}, pcts: {}, metas: {}, score: null, rank: null, best: null, avg: null, sd: null, consensus: null,
      concepts: [], tenDayRank: r.rank || null, pct5d: r.pct5d ?? null, pct10d: r.pct10d ?? null,
      pct20d: r.pct20d ?? null, spark: r.spark || [], listingDaysSeen: r.listingDaysSeen ?? null,
      rawPct10d: r.rawPct10d ?? null, adjustedForIpo: Boolean(r.adjustedForIpo), effectiveDays: r.effectiveDays ?? null,
    };
    if (!allByCode.has(r.code)) allByCode.set(r.code, stub);
    else Object.assign(allByCode.get(r.code), {
      tenDayRank: stub.tenDayRank, pct5d: stub.pct5d, pct10d: stub.pct10d, pct20d: stub.pct20d, spark: stub.spark,
      listingDaysSeen: stub.listingDaysSeen, rawPct10d: stub.rawPct10d, adjustedForIpo: stub.adjustedForIpo,
      effectiveDays: stub.effectiveDays,
    });
  }
  for (const r of tenDay?.cohesion?.leaders || []) {
    if (!r?.code) continue;
    const patch = {
      limitDays10: r.limitDays || 0, maxLbc10: r.maxLbc || 0, todayLbc: r.todayLbc || null,
      cohesionRank: r.rank || null,
    };
    if (!allByCode.has(r.code)) {
      allByCode.set(r.code, {
        code: r.code, symbol: r.symbol || '', name: r.name || r.code, pct: null, price: null,
        limitUp: false, isHot: false, isBroken: false, isLimitDown: false, appear: 0,
        ranks: {}, pcts: {}, metas: {}, score: null, rank: null, best: null, avg: null, sd: null, consensus: null,
        concepts: [], ...patch, pct10d: r.pct10d ?? null,
      });
    } else {
      Object.assign(allByCode.get(r.code), patch, { pct10d: allByCode.get(r.code).pct10d ?? r.pct10d ?? null });
    }
  }

  const sealRate = zt.length + zb.length > 0 ? Math.round((zt.length / (zt.length + zb.length)) * 1000) / 10 : null;
  const boardCounts = new Map();
  for (const r of zt) {
    const b = r.industry || '其他';
    boardCounts.set(b, (boardCounts.get(b) || 0) + 1);
  }
  const boardStat = [...boardCounts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'));
  const threshold = Math.max(2, nLists - 1);
  const asNum = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  const shIdx = indexList.find((x) => x.symbol === 'SH000001');
  const szIdx = indexList.find((x) => x.symbol === 'SZ399001');
  const shAmount = asNum(shIdx?.amount), szAmount = asNum(szIdx?.amount);
  const shPrevAmount = asNum(shIdx?.bars?.at(-2)?.amount), szPrevAmount = asNum(szIdx?.bars?.at(-2)?.amount);
  const marketAmount = shAmount != null && szAmount != null ? shAmount + szAmount : null;
  const marketAmountPrev = shPrevAmount != null && szPrevAmount != null ? shPrevAmount + szPrevAmount : null;
  const stats = {
    ztCount: zt.length,
    zbCount: zb.length,
    dtCount: dt.length,
    sealRate,
    lianCount: zt.filter((r) => r.lbc >= 2).length,
    maxLbc: zt.length ? Math.max(...zt.map((r) => r.lbc || 0)) : 0,
    yiziCount: zt.filter((r) => r.isOneWord).length,
    reopenCount: zt.filter((r) => (r.zbc || 0) > 0).length,
    fundTotal: zt.reduce((sum, r) => sum + (r.fund || 0), 0),
    boardCount: boardStat.length,
    boardStat,
    hotCount: hotStocks.length,
    resonanceThreshold: threshold,
    resonanceCount: hotStocks.filter((s) => s.appear >= threshold).length,
    fullCount: hotStocks.filter((s) => s.appear >= nLists && nLists > 0).length,
    limitHotCount: hotStocks.filter((s) => s.limitUp).length,
    limitHotStrong: hotStocks.filter((s) => s.limitUp && s.appear >= threshold).length,
    hotUpCount: hotStocks.filter((s) => (s.pct ?? 0) > 0.001).length,
    hotDownCount: hotStocks.filter((s) => (s.pct ?? 0) < -0.001).length,
    avgHotPct: medianOf(hotStocks.map((s) => s.pct)) ?? null,
    breadthUp: breadth?.up ?? null,
    breadthDown: breadth?.down ?? null,
    breadthFlat: breadth?.flat ?? null,
    breadthUpRatio: breadth?.upRatio ?? null,
    bigUpCount: breadth?.bigUp ?? null,
    bigDownCount: breadth?.bigDown ?? null,
    breadthDate: breadth?.date || null,
    marketAmount,
    marketAmountDeltaPct: marketAmount != null && marketAmountPrev ? Math.round((marketAmount / marketAmountPrev - 1) * 1000) / 10 : null,
  };

  const doubleEngine = hotStocks.filter((s) => s.limitUp && s.appear >= threshold).sort((a, b) => b.raw - a.raw);
  const previous = data?.previousPerformance || null;
  const sentiment = sentimentFor(stats, previous, hotStocks, nLists);
  const cycle = buildCycle(stats, data?.history || []);
  const themes = computeThemes(data, hotStocks);
  const themeStats = {
    total: themes.length,
    plates: data?.plates?.length || 0,
    doubleDrive: themes.filter((t) => t.isPlate && t.limitCount >= 2).length,
    strongLimit: themes.filter((t) => t.limitCount >= 2).length,
  };

  return {
    data,
    lists,
    listByKey,
    nLists,
    keys,
    weights: weightInfo,
    normWeights,
    stats,
    hotStocks,
    hotByCode,
    allByCode,
    allStocks: [...allByCode.values()],
    doubleEngine,
    themes,
    themeStats,
    sentiment,
    cycle,
    previous,
    history: data?.history || [],
    indices: data?.indices || [],
    breadth,
    tenDay,
    meta: data?.meta || {},
  };
}

export function computeWeightsSummary(M) {
  return M.keys.map((k) => {
    const meta = HOT_META.find((x) => x.key === k);
    return {
      key: k,
      label: meta?.tiny || k,
      pct: Math.round((M.normWeights[k] || 0) * 1000) / 10,
      color: meta?.color || '#999',
    };
  });
}

export function themeSignal(theme) {
  if (theme.isPlate && theme.limitCount >= 2) return { label: '双驱动', cls: 'red' };
  if (theme.limitCount >= 2) return { label: '涨停聚焦', cls: 'gold' };
  if (theme.isPlate) return { label: '热榜题材', cls: 'blue' };
  return { label: '概念共振', cls: 'neutral' };
}

export const MODEL_VERSION = '1.3.0';
