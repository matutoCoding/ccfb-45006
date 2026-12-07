// 全路由挂载巡检：复用 e2e-core 的持久化 profile（已播种+已拼接 t0），逐页加载采集错误与渲染量
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const BASE = 'http://127.0.0.1:4180/';
const OUT = 'tmp-e2e-routes';
mkdirSync(OUT, { recursive: true });

const routes = [
  ['patients', '#/patients'],
  ['exams', '#/exams/patient_demo'],
  ['stitch', '#/stitch/exam_demo_t0'],
  ['reading', '#/reading/exam_demo_t0'],
  ['followup', '#/followup'],
  ['settings', '#/settings'],
];
const errors = [];
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true, userDataDir: 'tmp-e2e-profile',
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--no-first-run'],
  defaultViewport: { width: 1600, height: 1000 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push('CONSOLE: ' + m.text()); });
const report = {};
for (const [name, hash] of routes) {
  try {
    await page.goto(BASE + hash, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 3500));
    report[name] = await page.evaluate(() => ({
      viewChars: (document.getElementById('view')?.innerText || '').length,
      buttons: document.querySelectorAll('#view button').length,
      canvases: document.querySelectorAll('#view canvas').length,
      hasContent: (document.getElementById('view')?.children.length ?? 0) > 0,
    }));
    await page.screenshot({ path: `${OUT}/${name}.png` });
    console.log(name, JSON.stringify(report[name]));
  } catch (e) {
    report[name] = { error: String(e) };
    errors.push(name + ': ' + String(e));
  }
}
writeFileSync(`${OUT}/report.json`, JSON.stringify({ report, errors }, null, 2));
console.log('ERRORS:', errors.length);
await browser.close();
process.exit(errors.length ? 1 : 0);
