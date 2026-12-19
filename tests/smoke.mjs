/**
 * Zhang Baofeng · 短线情绪终端冒烟测试。
 * 运行前请先在项目目录启动：node server.mjs
 * 可用环境变量 TIDE_URL 指定服务地址；EDGE_PATH 指定 Edge 可执行文件。
 */

import assert from 'node:assert/strict';
import { computeModel } from '../public/js/model.js';

const BASE = process.env.TIDE_URL || 'http://127.0.0.1:4780';
const EDGE = process.env.EDGE_PATH || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err });
    console.error(`  ✗ ${name}: ${err.message}`);
    throw err;
  }
}

async function get(path, opts) {
  const res = await fetch(BASE + path, opts);
  let json = null;
  try { json = await res.json(); } catch {}
  if (!res.ok || !json?.ok) throw new Error(json?.error || `${path} → HTTP ${res.status}`);
  return json.data;
}

console.log('\nZhang Baofeng · smoke test');
console.log(`  base: ${BASE}\n`);

let snap;
let model;

await check('GET /api/health', async () => {
  const res = await fetch(BASE + '/api/health');
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.equal(j.service, 'tide-terminal');
});

await check('GET /api/bootstrap shape & sources', async () => {
  snap = await get('/api/bootstrap');
  assert.match(snap.meta.latestTradeDate, /^\d{8}$/);
  assert.ok(Array.isArray(snap.zt) && snap.zt.length > 0, 'limit-up pool is not empty');
  assert.ok(Array.isArray(snap.zb) && Array.isArray(snap.dt));
  assert.ok(Array.isArray(snap.hot.lists) && snap.hot.lists.length >= 3, 'hot lists present');
  assert.ok(snap.hot.lists.every((l) => l.items.length > 0));
  assert.ok(Array.isArray(snap.history) && snap.history.length >= 2);
  assert.ok(Array.isArray(snap.indices) && snap.indices.length >= 4);
  assert.ok(snap.meta.sources.filter((s) => s.status === 'ok').length >= 8, 'most sources are healthy');
  assert.equal(snap.meta.warnings.length, 0);
  assert.ok(snap.previousPerformance?.avgPct != null, 'yesterday limit-up premium is present');
  assert.equal(snap.previousPerformance.validQuoteCount, snap.previousPerformance.prevCount);
  assert.ok(snap.previousPerformance.quoteError === '', 'premium quote fallback should clear quote error');
  assert.ok(Number.isFinite(snap.previousPerformance.prevLimitDownCount), 'previous limit-up limit-down count present');
  assert.ok(Number.isFinite(snap.previousPerformance.brokenCount), 'broken promotion count present');
  assert.ok(Number.isFinite(snap.previousPerformance.prevZbRepairRate), 'previous broken-board repair rate present');
  assert.ok(snap.previousPerformance.highestBoard?.name, 'previous highest board present');
  assert.ok(snap.breadth && ['up', 'down', 'flat', 'total', 'upRatio'].every((k) => Number.isFinite(Number(snap.breadth[k]))), 'market breadth present');
  assert.equal(snap.breadth.up + snap.breadth.down + snap.breadth.flat, snap.breadth.total);
  assert.ok(snap.breadth.up > 0 && snap.breadth.down > 0);
  assert.ok(Array.isArray(snap.tenDay?.topGainers) && snap.tenDay.topGainers.length === 10, 'ten-day top gainers has 10 rows');
  assert.ok(snap.tenDay.topGainers.every((r, i, a) => i === 0 || a[i - 1].pct10d >= r.pct10d), 'ten-day gainers sorted');
  assert.ok(snap.tenDay.topGainers.every((r) => Number.isFinite(r.effectiveDays) && r.effectiveDays >= 2), 'gainers have a valid post-IPO window');
  assert.ok(snap.tenDay.topGainers.every((r) => r.adjustedForIpo
    ? r.effectiveDays === r.listingDaysSeen - 5 && r.rawPct10d != null
    : r.effectiveDays === 10), 'first-five-day data trimmed and recalculated');
  assert.ok(snap.tenDay.adjustedShort.every((r) => r.effectiveDays >= 2 && r.effectiveDays < 10), 'adjusted short-history rows are marked');
  assert.ok(snap.tenDay.cohesion?.leaders?.length > 0 && snap.tenDay.cohesion.totalHits > 0, 'ten-day cohesion present');
  assert.ok(snap.tenDay.cohesion.sectors?.length > 0, 'sector persistence present');
  assert.ok(snap.tenDay.cohesion.sectors.every((s) => Number.isFinite(s.hits3) && Number.isFinite(s.hits5) && ['升温', '降温', '平稳'].includes(s.trend)), '3/5/10-day sector persistence fields valid');
  assert.ok(Number.isFinite(snap.tenDay.liquidity?.top10Share), 'turnover concentration present');
  assert.equal(snap.tenDay.style?.boards?.length, 4, 'style rotation boards present');
  assert.ok(Number.isFinite(snap.tenDay.style?.limit20cm), '20cm limit-up count present');
  assert.ok(snap.history.length === 10, 'ten-day sentiment trace history present');
});

await check('pure model: sentiment / hot / resonance / themes', async () => {
  model = computeModel(snap, { ths_h1: 10, ths_24h: 40, em: 40, xq: 10 });
  assert.ok(model.sentiment.score >= 0 && model.sentiment.score <= 100);
  assert.equal(model.sentiment.factors.length, 7);
  assert.ok(model.sentiment.factors.some((f) => f.id === 'advance'));
  assert.ok(model.breadth && model.tenDay);
  assert.ok(model.cycle && ['冰点', '退潮', '修复', '分歧', '发酵', '高潮', '震荡'].includes(model.cycle.label), 'emotion cycle phase present');
  assert.ok(Number.isFinite(model.cycle.ztPct) && Number.isFinite(model.cycle.sealPct), 'emotion cycle percentile present');
  assert.equal(model.stats.breadthUp, snap.breadth.up);
  assert.ok(model.stats.marketAmount > 0, 'two-market turnover present');
  assert.equal(model.stats.hotCount, model.hotStocks.length);
  assert.ok(model.doubleEngine.length === model.stats.limitHotStrong);
  assert.ok(model.themes.length >= snap.plates.length);
  assert.ok(model.themes.every((t) => t.limitCount >= 0 && t.hotCount >= 0));
  assert.equal(model.hotStocks[0].rank, 1);
  assert.ok(model.hotStocks.every((s, i) => s.rank === i + 1));
});

await check('pure model: weights are real', async () => {
  const alt = computeModel(snap, { ths_h1: 0, ths_24h: 100, em: 0, xq: 0 });
  const source = snap.hot.lists.find((l) => l.key === 'ths_24h');
  const expected = source.items.slice(0, 3).map((x) => x.code);
  assert.deepEqual(alt.hotStocks.slice(0, 3).map((x) => x.code), expected);
  assert.equal(alt.hotStocks[0].ranks.ths_24h, 1);
});

await check('GET /api/day (previous trading day)', async () => {
  const prev = snap.meta.prevTradeDate;
  const day = await get(`/api/day?date=${prev}`);
  assert.equal(day.date, prev);
  assert.equal(day.nonTrading, false);
  assert.ok(day.zt.length > 0);
  assert.ok(Array.isArray(day.zb) && Array.isArray(day.dt));
  assert.ok(day.zt[0].concepts.length >= 0);
});

await check('GET /api/day (non-trading returns a clean flag)', async () => {
  // 用一个周末日期验证。若所选日期在历史范围外，接口仍会返回可解释结果。
  const prev = snap.meta.prevTradeDate;
  const y = Number(prev.slice(0, 4)), m = Number(prev.slice(4, 6)), d = Number(prev.slice(6, 8));
  let cursor = new Date(Date.UTC(y, m - 1, d));
  for (let i = 0; i < 7; i++) {
    cursor = new Date(cursor.getTime() - 86400000);
    if ([0, 6].includes(cursor.getUTCDay())) {
      const k = `${cursor.getUTCFullYear()}${String(cursor.getUTCMonth() + 1).padStart(2, '0')}${String(cursor.getUTCDate()).padStart(2, '0')}`;
      const r = await fetch(`${BASE}/api/day?date=${k}`);
      const j = await r.json();
      assert.equal(j.ok, true);
      assert.equal(j.data.nonTrading, true);
      return;
    }
  }
  throw new Error('未找到用于测试的周末日期');
});

await check('GET /api/watch', async () => {
  const first = snap.hot.lists[0].items[0];
  const res = await fetch(`${BASE}/api/watch?symbols=${encodeURIComponent(first.symbol)}`);
  const j = await res.json();
  assert.equal(j.ok, true);
  assert.equal(j.data[0].code, first.code);
  assert.equal(typeof j.data[0].pct, 'number');
});

await check('GET / returns the app shell', async () => {
  const html = await (await fetch(BASE + '/')).text();
  assert.match(html, /Zhang Baofeng · 短线情绪终端/);
  assert.match(html, /\/js\/app\.js/);
});

/* ----------------------------- browser ----------------------------- */

const { chromium } = await import('playwright-core');
const browser = await chromium.launch({ executablePath: EDGE, headless: true });
const pageErrors = [];
const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
const page = await context.newPage();
page.on('pageerror', (err) => pageErrors.push(err.message));
page.on('console', (msg) => { if (msg.type() === 'error') pageErrors.push(msg.text()); });

try {
  await check('browser: overview renders without errors', async () => {
    await page.goto(BASE + '/#overview', { waitUntil: 'networkidle' });
    await page.waitForSelector('.hero-card', { timeout: 12000 });
    assert.equal(await page.locator('.kpi-card').count(), 8);
    assert.equal(await page.locator('.res-row').count(), Math.min(6, model.doubleEngine.length));
    assert.ok((await page.locator('.gauge-value').textContent()).length > 0);
    assert.equal(await page.locator('.error-box').count(), 0);
    assert.ok((await page.locator('.kpi-grid').innerText()).includes(String(snap.breadth.up)));
    assert.equal(await page.locator('.index-card .breadth, .index-card .market-breadth').count(), 0, 'index card no longer repeats market breadth');
    assert.equal(await page.locator('.decade-teaser').count(), 1);
    assert.equal(await page.locator('.cycle-strip').count(), 1);
    assert.equal(await page.locator('.history-card').count(), 1);
    assert.equal(await page.locator('[data-action="toggle-alerts"]').count(), 1);
  });

  await check('browser: all eight views mount', async () => {
    for (const view of ['limitup', 'hot', 'radar', 'themes', 'decade', 'watchlist', 'method']) {
      await page.goto(BASE + '/#' + view, { waitUntil: 'networkidle' });
      await page.waitForTimeout(150);
      assert.equal(await page.locator('h1').innerText(), { limitup: '涨停梯队', hot: '人气热榜', radar: '共振雷达', themes: '主线题材', decade: '十日复盘', watchlist: '自选观察', method: '数据与方法' }[view]);
      assert.equal(await page.locator('.error-box').count(), 0);
    }
  });

  await check('browser: ten-day review renders gainers, cohesion and breadth', async () => {
    await page.goto(BASE + '/#decade', { waitUntil: 'networkidle' });
    await page.waitForSelector('.decade-head');
    assert.equal(await page.locator('.gainer-row').count(), 10);
    assert.ok((await page.locator('.cohesion-row').count()) > 0);
    assert.ok((await page.locator('.decade-head').innerText()).includes(String(snap.breadth.up)));
    assert.ok((await page.locator('.gainer-row').first().innerText()).includes(snap.tenDay.topGainers[0].name));
    assert.equal(await page.locator('.decade-tone .summary-cell').count(), 12);
    assert.equal(await page.locator('.style-row').count(), 4);
    assert.equal(await page.locator('.liq-summary').count(), 1);
    assert.equal(await page.locator('.cycle-strip').count(), 0, 'cycle strip is shown once on overview, not duplicated on decade');
    assert.equal(await page.locator('.history-card').count(), 0, 'ten-day trace stays on overview only');
    assert.ok((await page.locator('.sector-stats').first().innerText()).includes('3日'));
    assert.ok((await page.locator('.sector-trend').count()) > 0);
    await page.locator('.gainer-row').first().click();
    await page.waitForSelector('.drawer-title');
    assert.ok((await page.locator('.drawer').innerText()).includes('10日涨幅'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.drawer-layer'));
  });

  await check('browser: limit-up filter, pools, history date', async () => {
    await page.goto(BASE + '/#limitup', { waitUntil: 'networkidle' });
    await page.waitForSelector('.limit-table tbody tr');
    const all = await page.locator('.limit-table tbody tr').count();
    await page.locator('[data-action="set-limit-filter"][data-filter="lian"]').click();
    await page.waitForTimeout(80);
    assert.ok((await page.locator('.limit-table tbody tr').count()) < all);
    await page.locator('[data-action="set-limit-filter"][data-filter="all"]').click();
    await page.locator('#limitSearch').fill('海南');
    await page.waitForTimeout(80);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'limitSearch');
    await page.locator('#limitSearch').fill('');
    for (const pool of ['zb', 'dt', 'zt']) {
      await page.locator(`[data-action="switch-pool"][data-pool="${pool}"]`).click();
      await page.waitForTimeout(80);
      assert.ok((await page.locator('.limit-table tbody tr').count()) > 0);
    }

    const prev = snap.meta.prevTradeDate;
    const iso = `${prev.slice(0, 4)}-${prev.slice(4, 6)}-${prev.slice(6, 8)}`;
    await page.locator('#limitDate').fill(iso);
    let historyReady = false;
    for (let attempt = 0; attempt < 3 && !historyReady; attempt++) {
      try {
        await page.waitForSelector('.notice-banner', { timeout: 15000 });
        historyReady = true;
      } catch {
        // 上游历史接口偶发慢响应时，界面会给出重试按钮；测试也重试一次。
        if (await page.locator('[data-action="retry-limit-date"]').count()) await page.locator('[data-action="retry-limit-date"]').click();
        else await page.locator('#limitDate').fill(iso);
      }
    }
    assert.equal(historyReady, true, '历史日期应在重试窗口内加载');
    assert.match(await page.locator('.notice-banner').innerText(), /历史回看/);
    assert.ok((await page.locator('.limit-table tbody tr').count()) > 0);
    await page.locator('.notice-banner [data-action="limit-date-latest"]').click();
    await page.waitForFunction(() => !document.querySelector('.notice-banner'));
    assert.equal(await page.locator('.limit-table tbody tr').count(), all);
  });

  await check('browser: hot filters, source tab and CSV export', async () => {
    await page.goto(BASE + '/#hot', { waitUntil: 'networkidle' });
    await page.waitForSelector('.hot-table tbody tr');
    await page.locator('[data-action="set-hot-filter"][data-filter="full"]').click();
    await page.waitForTimeout(80);
    assert.ok((await page.locator('.hot-table tbody tr').count()) <= 20);
    await page.locator('[data-action="set-hot-filter"][data-filter="all"]').click();
    await page.locator('[data-action="set-hot-source"][data-source="xq"]').click();
    await page.waitForTimeout(80);
    assert.ok((await page.locator('.hot-source-table tbody tr').count()) <= 8);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.locator('[data-action="export-hot-source"]').click(),
    ]);
    assert.match(download.suggestedFilename(), /\.csv$/);
    await page.locator('[data-action="set-hot-source"][data-source="comp"]').click();
  });

  await check('browser: weight studio reorders, persists, resets', async () => {
    await page.goto(BASE + '/#hot', { waitUntil: 'networkidle' });
    await page.locator('[data-action="set-hot-source"][data-source="ths_24h"]').click();
    await page.waitForTimeout(80);
    const srcTop = await page.locator('.hot-source-table tbody tr .stock-name').allInnerTexts();
    await page.locator('[data-action="set-hot-source"][data-source="comp"]').click();
    await page.locator('.top-actions [data-action="open-weights"]').click();
    await page.waitForSelector('.weight-row');
    for (const [key, value] of [['ths_h1', 0], ['ths_24h', 100], ['em', 0], ['xq', 0]]) {
      await page.locator(`[data-weight-range="${key}"]`).evaluate((node, v) => {
        node.value = String(v);
        node.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
      await page.waitForTimeout(40);
    }
    assert.deepEqual(await page.locator('.podium-name').allInnerTexts(), srcTop.slice(0, 3));
    await page.locator('.modal-actions [data-action="close-modal"]').click();
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.podium-name');
    assert.deepEqual(await page.locator('.podium-name').allInnerTexts(), srcTop.slice(0, 3));
    await page.locator('.top-actions [data-action="open-weights"]').click();
    await page.locator('[data-action="reset-weights"]').click();
    await page.waitForTimeout(100);
    await page.locator('.modal-actions [data-action="close-modal"]').click();
  });

  await check('browser: radar tabs & themes', async () => {
    await page.goto(BASE + '/#radar', { waitUntil: 'networkidle' });
    for (const tab of ['resonance', 'diverge', 'surging', 'double']) {
      await page.locator(`[data-action="set-radar-tab"][data-tab="${tab}"]`).click();
      await page.waitForTimeout(60);
      assert.ok((await page.locator('.radar-table tbody tr').count()) > 0, `radar ${tab} has rows`);
    }
    await page.goto(BASE + '/#themes', { waitUntil: 'networkidle' });
    assert.ok((await page.locator('.theme-table tbody tr').count()) > 5);
    await page.locator('[data-action="set-theme-filter"][data-filter="double"]').click();
    await page.waitForTimeout(60);
    assert.ok((await page.locator('.theme-table tbody tr').count()) > 0);
    await page.locator('[data-action="reset-theme-filter"]').click();
  });

  await check('browser: global search → drawer → watchlist persist → remove', async () => {
    await page.goto(BASE + '/#overview', { waitUntil: 'networkidle' });
    const target = snap.hot.lists[0].items[0];
    await page.keyboard.press('/');
    await page.waitForSelector('#globalSearchInput');
    await page.locator('#globalSearchInput').fill(target.code);
    await page.waitForTimeout(100);
    assert.ok((await page.locator('.search-result').count()) > 0);
    await page.keyboard.press('Enter');
    await page.waitForSelector('.drawer-title');
    assert.equal((await page.locator('.drawer-title').innerText()).replace(/\s+/g, ''), target.name.replace(/\s+/g, ''));
    await page.locator('.drawer-star').click();
    await page.waitForTimeout(80);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.drawer-layer'));
    await page.goto(BASE + '/#watchlist', { waitUntil: 'networkidle' });
    await page.waitForSelector('.watch-table tbody tr');
    assert.equal(await page.locator('.watch-table tbody tr').count(), 1);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.watch-table tbody tr');
    assert.equal(await page.locator('.watch-table tbody tr').count(), 1);
    await page.locator('.watch-table tbody tr [data-action="toggle-watch"]').click();
    await page.waitForSelector('.watch-empty');
  });

  await check('browser: no console/page errors', async () => {
    assert.deepEqual(pageErrors, []);
  });

  await check('browser: mobile cards, paging, bottom nav & no overflow', async () => {
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    const p = await mobile.newPage();
    const mobileErrors = [];
    p.on('pageerror', (err) => mobileErrors.push(err.message));
    p.on('console', (msg) => { if (msg.type() === 'error') mobileErrors.push(msg.text()); });
    for (const view of ['overview', 'limitup', 'hot', 'radar', 'themes', 'decade', 'watchlist', 'method']) {
      await p.goto(BASE + '/#' + view, { waitUntil: 'networkidle' });
      await p.waitForTimeout(120);
      const dims = await p.evaluate(() => ({ w: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
      assert.ok(dims.w <= dims.c + 1, `${view}: scrollWidth ${dims.w} > clientWidth ${dims.c}`);
    }

    await p.goto(BASE + '/#limitup', { waitUntil: 'networkidle' });
    await p.waitForSelector('.mobile-cards .m-card');
    assert.equal(await p.locator('.desktop-data:visible').count(), 0);
    assert.ok((await p.locator('.mobile-cards .m-card').count()) >= 1);
    assert.equal(await p.locator('.mobile-tabbar .mtab').count(), 6);
    const firstPageCards = await p.locator('.mobile-cards .m-card').count();
    if (await p.locator('.mobile-more-btn').count()) {
      await p.locator('.mobile-more-btn').click();
      await p.waitForTimeout(100);
      assert.ok((await p.locator('.mobile-cards .m-card').count()) > firstPageCards);
    }

    await p.locator('.mobile-tabbar a[href="#hot"]').click();
    await p.waitForTimeout(250);
    assert.equal(await p.locator('h1').innerText(), '人气热榜');
    await p.waitForSelector('.mobile-cards .m-card');

    await p.locator('.mobile-tabbar [data-action="toggle-sidebar"]').click();
    await p.waitForTimeout(250);
    assert.equal(await p.evaluate(() => document.body.classList.contains('sidebar-open')), true);
    await p.locator('#sidebar a[href="#watchlist"]').click();
    await p.waitForTimeout(250);
    assert.equal(await p.locator('h1').innerText(), '自选观察');
    assert.equal(await p.evaluate(() => document.body.classList.contains('sidebar-open')), false);
    assert.deepEqual(mobileErrors, []);
    await mobile.close();
  });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} / ${results.length} checks passed.`);
if (failed.length) process.exitCode = 1;
