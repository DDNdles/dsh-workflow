import os from 'node:os';

/**
 * run 的默认并发：核心数减掉留给宿主的两个席位，再夹在 [4, 16] 里。
 *
 * 上界存在的理由与下界不同：下界保证小机器上仍能并行（8 核 → 6），上界保证一次 fan-out
 * 不会把 provider 的限流与宿主的 8 个 activation 席位一起打满。两个数都是「默认」，
 * 不是上限——CreateWorkflow/AmendWorkflow 仍可显式给更大的 max_concurrency。
 */
export const WORKFLOW_DEFAULT_CONCURRENCY_FLOOR = 4;
export const WORKFLOW_DEFAULT_CONCURRENCY_MAX = 16;
export const WORKFLOW_RESERVED_PARALLELISM = 2;

/**
 * 由 `availableParallelism` 推导默认并发。注入探测函数是为了让测试固定取值：
 * 8 → 6、4 → 4、32 → 16（见 tests/concurrency.test.ts）。
 */
export function resolveWorkflowDefaultConcurrency(
  availableParallelism: () => number = os.availableParallelism,
): number {
  const raw = availableParallelism();
  const usable = Number.isFinite(raw) ? Math.trunc(raw) : WORKFLOW_DEFAULT_CONCURRENCY_FLOOR;
  return Math.max(
    WORKFLOW_DEFAULT_CONCURRENCY_FLOOR,
    Math.min(WORKFLOW_DEFAULT_CONCURRENCY_MAX, usable - WORKFLOW_RESERVED_PARALLELISM),
  );
}

/**
 * 把模型面的 `max_concurrency` 归一成「将要生效的那个数」：
 * `undefined` = 沿用调用方给的默认（返回 undefined），`null` = 回到默认，数字 = 至少 1
 * （向下取整，没有上限）。官方三态（Create 缺席=默认、Amend 缺席=沿用/null=默认）共用这一个函数。
 */
export function normalizeRunConcurrency(
  value: number | null | undefined,
  defaultConcurrency: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (value === null) return defaultConcurrency;
  if (typeof value !== 'number' || !Number.isFinite(value)) return defaultConcurrency;
  return Math.max(1, Math.trunc(value));
}
