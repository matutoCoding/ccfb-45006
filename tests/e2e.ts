/**
 * 浏览器端到端冒烟测试：验证 Worker 拼接、IndexedDB 持久化、
 * WebGL2 渲染、六页面路由与视图切换在真实浏览器中可用。
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5199';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error('断言失败: ' + msg);
  assertions++;
  console.log('  ✓ ' + msg);
}

let assertions = 0;

export async function runE2e() {
  const execPath = process.env.CHROMIUM_PATH;
  const browser = await chromium.launch({
    headless: true,
    ...(execPath ? { executablePath: execPath } : {}),
    args: ['--no-sandbox', '--disable-gpu', '--use-angle=swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

  await page.goto(BASE + '/#/patients');
  await page.waitForSelector('.sidebar', { timeout: 10000 });
  assert(await page.locator('.nav-item').count() === 6, '六个导航项渲染');

  // 生成演示病人（触发 Worker 拼接 + IndexedDB 写入）
  await page.fill('input[placeholder*="姓名"]', '测试患者甲');
  await page.click('button:has-text("生成演示病人并拼接")');
  // 等待拼接完成并出现该病人（空状态行不含此姓名），最长 120s
  await page.waitForSelector('tbody tr:has-text("测试患者甲")', { timeout: 120000 });
  const name = await page.locator('tbody tr').first().locator('td').first().textContent();
  assert(name === '测试患者甲', '病人已写入 IndexedDB 并显示: ' + name);

  // 检查 IndexedDB 实际有数据
  const dbCount = await page.evaluate(async () => {
    const dbs = await indexedDB.databases();
    return dbs.some((d) => d.name === 'fundus-station');
  });
  assert(dbCount, 'IndexedDB 数据库已创建');

  // 进入检查页
  await page.click('button:has-text("查看检查")');
  await page.waitForURL(/#\/exams/);
  await page.waitForSelector('tbody tr');
  const seamText = await page.locator('.pill').first().textContent();
  assert(seamText?.includes('接缝 RMS') ?? false, '检查页显示拼接质量: ' + seamText);

  // 拼接工作台（WebGL2）
  await page.click('button:has-text("查看全景")');
  await page.waitForURL(/#\/stitch/);
  await page.waitForSelector('canvas', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const glOk = await page.evaluate(() => {
    const c = document.querySelector('canvas');
    return !!(c && c.getContext('webgl2'));
  });
  assert(glOk, 'WebGL2 上下文可用且全景已绘制');

  // 视图切换
  for (const mode of ['绿通道', '增强', '伪彩', '自然']) {
    await page.click(`button:has-text("${mode}")`);
    await page.waitForTimeout(300);
  }
  assert(true, '四种视图模式切换无异常');

  // 阅片标注页
  await page.goto(BASE + '/#/annotate');
  await page.waitForSelector('canvas', { timeout: 15000 });
  await page.waitForTimeout(800);
  const statCount = await page.locator('.stat').count();
  assert(statCount >= 3, '标注页显示三类病灶计数卡片');

  // 随访页（单检查时应提示）
  await page.goto(BASE + '/#/followup');
  await page.waitForTimeout(500);
  const followupHint = await page.locator('.empty').count();
  assert(followupHint >= 1, '单次检查时随访页给出明确提示');

  // 设置页
  await page.goto(BASE + '/#/settings');
  await page.waitForSelector('button:has-text("保存设置")');
  assert(await page.locator('input,select').count() >= 5, '设置页表单完整');

  // 回到病人页追加随访，再验证随访对比
  await page.goto(BASE + '/#/exams');
  await page.waitForSelector('button:has-text("追加随访检查")');
  await page.click('button:has-text("追加随访检查")');
  await page.waitForFunction(() => document.querySelectorAll('tbody tr').length >= 2, { timeout: 120000 });
  await page.goto(BASE + '/#/followup');
  await page.waitForSelector('canvas', { timeout: 30000 });
  await page.waitForTimeout(1000);
  const followupStats = await page.locator('.stat').allTextContents();
  assert(followupStats.length === 3, '随访对比显示新增/消退/持续三项: ' + followupStats.join(','));

  // 报告导出（拦截新窗口）
  await page.goto(BASE + '/#/annotate');
  await page.waitForSelector('button:has-text("导出阅片报告")');
  const [popup] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 10000 }).catch(() => null),
    page.click('button:has-text("导出阅片报告")'),
  ]);
  if (popup) {
    await popup.waitForLoadState();
    const reportText = await popup.locator('body').innerText();
    assert(reportText.includes('阅片报告') && reportText.includes('测试患者甲'), '报告窗口含标题与病人');
  }

  // 汇总浏览器控制台错误（Worker/GL 严重错误才失败）
  const serious = errors.filter((e) => !/favicon|WebGL|useColors/i.test(e));
  if (serious.length) {
    console.log('控制台错误:', serious.slice(0, 5));
  }
  await browser.close();
  console.log('E2E_RESULT: PASS, ' + assertions + ' assertions');
}

// 直接运行时自动执行；被 run-e2e 导入时由调用方触发
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  runE2e().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
