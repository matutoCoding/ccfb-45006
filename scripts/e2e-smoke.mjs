// 浏览器 E2E 冒烟（puppeteer-core + 本机 Chrome）：
// 启动预览服务后运行：node scripts/e2e-smoke.mjs
// 验证：页面无运行时错误、演示数据播种、Worker 拼接、WebGL 全景、病灶检测、随访对比。
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const URL = process.env.E2E_URL || 'http://127.0.0.1:4180/';
const OUT = 'tmp-e2e';
mkdirSync(OUT, { recursive: true });

const errors = [];
const consoleErrors = [];
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--enable-unsafe-swiftshader',
    '--use-angle=swiftshader',
    '--ignore-gpu-blocklist',
    '--window-size=1600,1000',
  ],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(name) {
  await page.screenshot({ path: `${OUT}/${name}.png` }).catch(() => {});
  console.log('screenshot', name);
}
async function text(sel) {
  return page.$eval(sel, (el) => el.textContent).catch(() => null);
}
async function clickButtonContaining(needle, timeout = 60000) {
  await page.waitForFunction((n) =>
    [...document.querySelectorAll('button')].some((b) => b.textContent.includes(n) && !b.disabled),
    { timeout, polling: 500 }, needle);
  const clicked = await page.evaluate((n) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.includes(n) && !x.disabled);
    if (!b) return false;
    b.click();
    return true;
  }, needle);
  if (!clicked) throw new Error('按钮点击失败: ' + needle);
  console.log('clicked button:', needle);
}

try {
  console.log('goto', URL);
  await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
  await page.waitForSelector('.nav-item', { timeout: 30000 });
  const navCount = await page.$$eval('.nav-item', (els) => els.length);
  console.log('nav items:', navCount);
  await shot('01-patients-empty');

  // 1) 播种演示数据（病人页工具栏按钮；等待异步渲染）
  await clickButtonContaining('生成演示数据', 30000);
  console.log('clicked seed, waiting for exams page + thumbnails…');
  await page.waitForFunction(() => location.hash.includes('exams') && document.querySelectorAll('.thumb').length >= 8,
    { timeout: 180000, polling: 1000 });
  await sleep(2000);
  await shot('02-exams-demo');
  console.log('seed OK, thumbs=', await page.$$eval('.thumb', (e) => e.length));

  // 2) 拼接 exam_demo_t0
  await page.goto(URL + '#/stitch/exam_demo_t0', { waitUntil: 'networkidle0' });
  await sleep(1500);
  await shot('03-stitch-ready');
  await clickButtonContaining('开始配准拼接', 30000).catch(async () => {
    await clickButtonContaining('重新配准', 10000);
  });
  console.log('clicked stitch run, waiting for QA seam metrics…');
  await page.waitForFunction(() => {
    const t = document.body.innerText;
    return t.includes('接缝错位均值') && /接缝错位均值（分叉）\s*[\d.]+/.test(t.replace(/\n/g, ' '));
  }, { timeout: 240000, polling: 2000 });
  await sleep(3000);
  const qaText = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.metric-row')].map((r) => r.innerText.replace(/\s+/g, ' '));
    return rows.filter((r) => r.includes('接缝') || r.includes('配准') || r.includes('内点'));
  });
  console.log('STITCH QA:\n' + qaText.join('\n'));
  const glOk = await page.evaluate(() => {
    const c = document.querySelector('.viewer-gl');
    return c ? { w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight } : null;
  });
  console.log('GL canvas:', JSON.stringify(glOk));
  await shot('04-stitch-done');

  // 3) 阅片 + 自动检测
  await page.goto(URL + '#/reading/exam_demo_t0', { waitUntil: 'networkidle0' });
  await sleep(2500);
  await shot('05-reading-loaded');
  await clickButtonContaining('自动检测病灶', 30000);
  console.log('clicked auto-detect, waiting for annotation items…');
  await page.waitForFunction(() => document.querySelectorAll('.ann-item').length > 0,
    { timeout: 180000, polling: 2000 });
  await sleep(2000);
  const annCount = await page.$$eval('.ann-item', (e) => e.length);
  console.log('annotation list items:', annCount);
  await shot('06-reading-detect');

  // 4) 随访对比
  await page.goto(URL + '#/followup', { waitUntil: 'networkidle0' });
  await sleep(2500);
  await shot('07-followup-ready');
  await clickButtonContaining('对齐并对比病灶变化', 30000);
  console.log('clicked followup compare, waiting for change summary…');
  await page.waitForFunction(() => document.body.innerText.includes('变化明细') && document.querySelectorAll('.ann-item').length > 0,
    { timeout: 480000, polling: 2000 });
  await sleep(2500);
  const changeStats = await page.evaluate(() => {
    const stats = [...document.querySelectorAll('.stat, [style*="text-align: center"]')].map((e) => e.innerText.replace(/\n/g, ':'));
    return stats.slice(0, 12);
  });
  console.log('FOLLOWUP stats:', JSON.stringify(changeStats, null, 1));
  await shot('08-followup-done');

  const summary = {
    navCount,
    errors,
    consoleErrors: consoleErrors.slice(0, 20),
    stitchQa: qaText,
    glOk,
    annCount,
  };
  writeFileSync(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
  console.log('\nE2E SUMMARY:', JSON.stringify(summary, null, 2));
  console.log(errors.length ? 'HAS PAGE ERRORS' : 'NO PAGE ERRORS');
} catch (e) {
  console.error('E2E FAILED:', e);
  await shot('99-error').catch(() => {});
  writeFileSync(`${OUT}/summary.json`, JSON.stringify({ fatal: String(e), errors, consoleErrors: consoleErrors.slice(0, 30) }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
}
