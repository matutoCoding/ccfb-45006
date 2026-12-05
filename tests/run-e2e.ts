/**
 * e2e 启动器：自动起 dev server、定位 Chromium、运行 Playwright 测试后清理。
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const PORT = 5199;
const localAppData = process.env.LOCALAPPDATA ?? '';
const candidates = [
  process.env.CHROMIUM_PATH,
  join(localAppData, 'ms-playwright/chromium-1255/chrome-win64/chrome.exe'),
  join(localAppData, 'ms-playwright/chromium-1194/chrome-win64/chrome.exe'),
].filter(Boolean) as string[];
const chromiumPath = candidates.find((p) => existsSync(p));
if (!chromiumPath) {
  console.error('未找到 Chromium，请先运行 npx playwright install chromium');
  process.exit(1);
}

const server = spawn('npx', ['vite', '--port', String(PORT), '--strictPort'], {
  stdio: 'ignore',
  shell: true,
});

async function waitForServer(retries = 30) {
  for (let i = 0; i < retries; i++) {
    try {
      const res = await fetch(`http://localhost:${PORT}/`);
      if (res.ok) return;
    } catch {
      /* 未就绪，重试 */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('dev server 启动超时');
}

async function main() {
  await waitForServer();
  process.env.CHROMIUM_PATH = chromiumPath;
  const mod = await import('./e2e.ts');
  await mod.runE2e();
}

main()
  .then(() => {
    server.kill();
    process.exit(0);
  })
  .catch((e) => {
    console.error(e);
    server.kill();
    process.exit(1);
  });
