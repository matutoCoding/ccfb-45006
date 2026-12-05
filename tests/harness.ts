/** 极简断言框架，零依赖，适配 node --experimental-strip-types */
export interface TestCase {
  name: string;
  fn: () => void | Promise<void>;
}

const cases: TestCase[] = [];
let passed = 0;
let failed = 0;

export function test(name: string, fn: () => void | Promise<void>): void {
  cases.push({ name, fn });
}

export function assert(cond: boolean, message: string): void {
  if (!cond) throw new Error(`断言失败: ${message}`);
}

export function assertClose(actual: number, expected: number, tol: number, label: string): void {
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`${label}: 期望 ${expected.toFixed(4)} ± ${tol}, 实际 ${actual.toFixed(4)}`);
  }
}

export async function runAll(): Promise<void> {
  for (const tc of cases) {
    try {
      await tc.fn();
      passed++;
      console.log(`  ✓ ${tc.name}`);
    } catch (err) {
      failed++;
      console.log(`  ✗ ${tc.name}`);
      console.log(`    ${(err as Error).message?.split('\n').join('\n    ')}`);
    }
  }
  console.log(`\n结果: ${passed} 通过, ${failed} 失败, 共 ${cases.length} 项`);
  if (failed > 0) process.exitCode = 1;
}
