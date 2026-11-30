import type { RunRecord } from '@zcode/dynamic-workflow';

/** 重置时刻之后再等一分钟：服务端窗口按秒取整，各端时钟也有偏差。 */
export const WORKFLOW_QUOTA_RESUME_MARGIN_MS = 60_000;
/** setTimeout 的最大安全延迟（约 24.8 天）；更远的窗口先醒一次重新读行再排。 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** 冷启动扫描每个会话最多检查的最近 run 数。 */
const COLD_START_SCAN_LIMIT = 64;
/** 同一个 run 两次自动续跑之间的最短间隔，逐次翻倍直至上限。 */
export const WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS = 10 * 60_000;
export const WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS = 60 * 60_000;
/** 瞬态失败后的有界补做次数。 */
export const WORKFLOW_QUOTA_RESUME_RETRY_LIMIT = 2;

export interface QuotaResumeClock {
  now(): number;
  schedule(callback: () => void, delayMs: number): () => void;
}

export interface QuotaAutoResumeDeps {
  getRun(runId: string): RunRecord | undefined;
  listRunsByOwner(owner: string, limit: number): RunRecord[];
  resumeRun(owner: string, runId: string): Promise<{ ok: boolean; transient?: boolean; reason?: string }>;
  clock?: QuotaResumeClock;
  logger?: { info?: (...args: unknown[]) => void; warn?: (...args: unknown[]) => void };
}

export interface WorkflowQuotaAutoResume {
  considerRun(runId: string): void;
  scanOwner(owner: string): void;
  dispose(): void;
}

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, Math.max(0, delayMs));
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  return () => clearTimeout(timer);
}

/**
 * 这一行若是「额度停止且带重置时刻」，返回应当自动续跑的时刻（`resetAt + 60s`）；否则 undefined。
 */
export function quotaResumeAt(
  row: Pick<RunRecord, 'status' | 'stopReason' | 'failure'> | undefined,
): number | undefined {
  if (row?.status !== 'stopped' || row.stopReason !== 'provider') return undefined;
  const stop = (row.failure as { providerStop?: { kind?: unknown; resetAt?: unknown } } | undefined)?.providerStop;
  if (stop?.kind !== 'quota' || typeof stop.resetAt !== 'number' || !Number.isFinite(stop.resetAt)) return undefined;
  return stop.resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS;
}

/**
 * 额度停止的 run 到点自动续跑调度器（对齐 ZCode dynamic-workflow-quota-resume.ts）。
 * - journal 是唯一数据源：定时器到点后重新读行，仍是同一个 quota 停止才续跑。
 * - 防循环：resetAt 未前进时不再自动续跑。
 * - 拉开间隔：同一进程里反复自动续跑按 10m → 20m → 40m → 60m 拉开最小间隔。
 * - 瞬态失败有界补做（最多 2 次），异常绝不从定时器回调逃逸。
 */
export function createWorkflowQuotaAutoResume(deps: QuotaAutoResumeDeps): WorkflowQuotaAutoResume {
  const clock: QuotaResumeClock = deps.clock ?? { now: () => Date.now(), schedule: defaultSchedule };
  const timers = new Map<string, () => void>();
  const lastResumedAt = new Map<string, number>();
  const resumeStarts = new Map<string, { at: number; count: number }>();
  let disposed = false;

  const readRow = (runId: string): RunRecord | undefined => {
    try {
      return deps.getRun(runId);
    } catch (error) {
      deps.logger?.warn?.(`Workflow quota auto-resume could not read run ${runId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };

  const earliestNextStart = (runId: string): number => {
    const previous = resumeStarts.get(runId);
    if (previous === undefined) return Number.NEGATIVE_INFINITY;
    const spacing = Math.min(
      WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS * 2 ** (previous.count - 1),
      WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS,
    );
    return previous.at + spacing;
  };

  const retryLater = (runId: string, resumeAt: number, retriesLeft: number): void => {
    if (disposed || timers.has(runId)) return;
    if (retriesLeft <= 0) {
      deps.logger?.warn?.(`Workflow quota auto-resume gave up on ${runId} after retries`);
      return;
    }
    timers.set(
      runId,
      clock.schedule(() => fire(runId, resumeAt, retriesLeft - 1), WORKFLOW_QUOTA_RESUME_MARGIN_MS),
    );
  };

  const arm = (runId: string, resumeAt: number): void => {
    if (disposed) return;
    const previous = lastResumedAt.get(runId);
    if (previous !== undefined && resumeAt <= previous) {
      deps.logger?.warn?.(`Workflow quota auto-resume skipped for ${runId}: reset time did not advance`);
      timers.get(runId)?.();
      timers.delete(runId);
      return;
    }
    timers.get(runId)?.();
    const startAt = Math.max(resumeAt, earliestNextStart(runId));
    const delayMs = Math.min(Math.max(0, startAt - clock.now()), MAX_TIMER_DELAY_MS);
    timers.set(
      runId,
      clock.schedule(() => fire(runId, resumeAt, WORKFLOW_QUOTA_RESUME_RETRY_LIMIT), delayMs),
    );
  };

  const fire = (runId: string, expectedAt: number, retriesLeft: number): void => {
    timers.delete(runId);
    if (disposed) return;
    const row = readRow(runId);
    const resumeAt = quotaResumeAt(row);
    if (resumeAt === undefined) return;
    if (resumeAt !== expectedAt || resumeAt > clock.now()) {
      arm(runId, resumeAt);
      return;
    }
    const owner = row?.parentSessionId;
    if (!owner) return;
    lastResumedAt.set(runId, resumeAt);
    resumeStarts.set(runId, {
      at: clock.now(),
      count: (resumeStarts.get(runId)?.count ?? 0) + 1,
    });
    void Promise.resolve()
      .then(() => deps.resumeRun(owner, runId))
      .then(
        result => {
          if (result.ok) return;
          deps.logger?.warn?.(`Workflow quota auto-resume refused for ${runId}: ${result.reason ?? 'unknown'}`);
          if (result.transient) retryLater(runId, resumeAt, retriesLeft);
        },
        (error: unknown) => {
          deps.logger?.warn?.(`Workflow quota auto-resume failed for ${runId}: ${error instanceof Error ? error.message : String(error)}`);
          retryLater(runId, resumeAt, retriesLeft);
        },
      );
  };

  const considerRow = (row: RunRecord | undefined): void => {
    if (!row || disposed) return;
    const resumeAt = quotaResumeAt(row);
    if (resumeAt !== undefined) arm(row.runId, resumeAt);
  };

  return {
    considerRun(runId) {
      if (disposed) return;
      considerRow(readRow(runId));
    },

    scanOwner(owner) {
      if (disposed || !owner) return;
      try {
        for (const row of deps.listRunsByOwner(owner, COLD_START_SCAN_LIMIT)) {
          considerRow(row);
        }
      } catch (error) {
        deps.logger?.warn?.(`Workflow quota auto-resume scan failed for ${owner}: ${error instanceof Error ? error.message : String(error)}`);
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}
