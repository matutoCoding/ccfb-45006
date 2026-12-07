// 核心浏览器链路 E2E（前台运行）：应用启动 -> 播种(Worker生成+IDB) -> 拼接(Worker+WebGL2)
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.env.E2E_URL || 'http://127.0.0.1:4180/';
const OUT = 'tmp-e2e-core';
const PROFILE = 'tmp-e2e-profile';
rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });

const errors = [];
const consoleErrors = [];
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-setuid-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist', '--no-first-run', '--disable-extensions', '--window-size=1600,1000'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log('[e2e]', ...a);

async function clickButton(needle, timeout = 60000) {
  await page.waitForFunction((n) => [...document.querySelectorAll('button')].some((b) => b.textContent.includes(n) && !b.disabled), { timeout, polling: 500 }, needle);
  const ok = await page.evaluate((n) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n) && !x.disabled); if (!b) return false; b.click(); return true; }, needle);
  if (!ok) throw new Error('click failed: ' + needle);
  log('clicked', needle);
}

const result = { steps: {} };
try {
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('.nav-item', { timeout: 30000 });
  result.steps.nav = await page.$$eval('.nav-item', (e) => e.length);
  log('nav items', result.steps.nav);

  // 播种
  await clickButton('生成演示数据', 30000);
  await page.waitForFunction(() => location.hash.includes('exams') && document.querySelectorAll('.thumb').length >= 8, { timeout: 240000, polling: 1000 });
  await sleep(1500);
  await page.screenshot({ path: `${OUT}/01-seeded-exams.png` });
  result.steps.thumbs = await page.$$eval('.thumb', (e) => e.length);
  log('seed OK thumbs', result.steps.thumbs);

  // 拼接 t0
  await page.goto(URL + '#/stitch/exam_demo_t0', { waitUntil: 'domcontentloaded' });
  await sleep(2000);
  await clickButton('开始配准拼接', 30000).catch(() => clickButton('重新配准', 15000));
  await page.waitForFunction(() => /接缝错位均值（分叉）[\s\S]{0,40}[\d.]+/.test(document.body.innerText.replace(/\n/g, ' ')), { timeout: 300000, polling: 2000 });
  await sleep(2500);
  result.stitchQa = await page.evaluate(() => [...document.querySelectorAll('.metric-row')].map((r) => r.innerText.replace(/\s+/g, ' ')).filter((r) => r.includes('接缝') || r.includes('配准') || r.includes('内点') || r.includes('有效')));
  result.gl = await page.evaluate(() => {
    const c = document.querySelector('.viewer-gl');
    if (!c) return null;
    let gl2 = null;
    try { gl2 = !!c.getContext('webgl2'); } catch { gl2 = false; }
    return { w: c.width, h: c.height, cssW: Math.round(c.clientWidth), cssH: Math.round(c.clientHeight), webgl2Again: gl2 };
  });
  await page.screenshot({ path: `${OUT}/02-stitch-done.png` });
  log('STITCH QA:', JSON.stringify(result.stitchQa, null, 1));
  log('GL:', JSON.stringify(result.gl));
  result.ok = true;
} catch (e) {
  result.fatal = String(e && e.stack || e);
  log('FAILED', result.fatal);
  await page.screenshot({ path: `${OUT}/99-error.png` }).catch(() => {});
} finally {
  result.errors = errors;
  result.consoleErrors = consoleErrors.filter((e) => !e.includes('favicon'));
  writeFileSync(`${OUT}/summary.json`, JSON.stringify(result, null, 2));
  log('errors:', errors.length, 'consoleErrors:', result.consoleErrors.length);
  await browser.close();
}
process.exit(result.ok ? 0 : 1);
