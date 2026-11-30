import {
  ConcurrencyController,
  refToString,
  type ConcurrencyChange,
  type ConcurrencyControllerSnapshot,
  type ConcurrencyThrottleReason,
  type InstanceRef,
} from '@zcode/dynamic-workflow';

/** 自动增长上限相对默认并发 D 的倍数（与 ZCode WORKFLOW_CONCURRENCY_AUTO_GROWTH_FACTOR 一致）。 */
export const WORKFLOW_CONCURRENCY_AUTO_GROWTH_FACTOR = 2;

export function concurrencyKeyOf(route: Record<string, string | undefined> | undefined): string {
  const provider = route?.provider?.trim() || 'default';
  const model = route?.model?.trim() || 'default';
  return `${provider}/${model}`;
}

export interface ConcurrencyAdmissionTicket {
  succeeded(): void;
  throttled(reason: ConcurrencyThrottleReason, retryAfterMs?: number): void;
  failedTransient(): void;
  release(): void;
}

export interface WorkflowConcurrencyPort {
  tryAdmit(runId: string, key: string): ConcurrencyAdmissionTicket | undefined;
  admit(runId: string, key: string, signal: AbortSignal): Promise<ConcurrencyAdmissionTicket>;
  subscribe(runId: string, listener: (change: ConcurrencyChange) => void): () => void;
  setRunBound(runId: string, bound: number): void;
  clearRunBound(runId: string): void;
}

export interface WorkflowConcurrencyGovernor extends WorkflowConcurrencyPort {
  snapshot(key: string): ConcurrencyControllerSnapshot | undefined;
  dispose(): void;
}

export interface WorkflowConcurrencyGovernorOptions {
  defaultConcurrency: number;
  now?: () => number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
}

interface Waiter {
  runId: string;
  resolve: (ticket: ConcurrencyAdmissionTicket) => void;
  reject: (reason: unknown) => void;
  signal: AbortSignal;
  onAbort: () => void;
}

interface Bucket {
  readonly key: string;
  readonly controller: ConcurrencyController;
  readonly inFlightByRun: Map<string, number>;
  readonly queues: Map<string, Waiter[]>;
  lastGrantedRun?: string;
  readonly runs: Set<string>;
  cancelCooldownWake?: () => void;
}

function defaultSchedule(callback: () => void, delayMs: number): () => void {
  const timer = setTimeout(callback, Math.max(0, delayMs));
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    (timer as { unref?: () => void }).unref?.();
  }
  return () => clearTimeout(timer);
}

function abortedError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('Workflow concurrency admission aborted');
}

/**
 * 进程级共享 AIMD 并发治理器（按 `${provider}/${model}` 分桶 + run 间轮转公平队列）。
 * 复用 `@zcode/dynamic-workflow` 的纯状态机 `ConcurrencyController`，补齐跨 run 限流协同、
 * Retry-After 冷却唤醒、增长上界动态调节与 `concurrency-changed` 事件扇出。
 */
export function createWorkflowConcurrencyGovernor(
  options: WorkflowConcurrencyGovernorOptions,
): WorkflowConcurrencyGovernor {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? defaultSchedule;
  const defaultConcurrency = Math.max(1, Math.floor(options.defaultConcurrency));
  const baseGrowthLimit = WORKFLOW_CONCURRENCY_AUTO_GROWTH_FACTOR * defaultConcurrency;
  const buckets = new Map<string, Bucket>();
  const listeners = new Map<string, Set<(change: ConcurrencyChange) => void>>();
  const runBounds = new Map<string, number>();

  const bucketFor = (key: string): Bucket => {
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        key,
        controller: new ConcurrencyController(key, defaultConcurrency, baseGrowthLimit),
        inFlightByRun: new Map(),
        queues: new Map(),
        runs: new Set(),
      };
      buckets.set(key, bucket);
    }
    return bucket;
  };

  const waiterCount = (bucket: Bucket): number => {
    let total = 0;
    for (const queue of bucket.queues.values()) total += queue.length;
    return total;
  };

  const fanOut = (
    bucket: Bucket,
    changes: ConcurrencyChange[],
    alsoTo?: ReadonlySet<string>,
  ): void => {
    if (changes.length === 0) return;
    for (const [runId, set] of listeners) {
      const engaged =
        (bucket.inFlightByRun.get(runId) ?? 0) > 0
        || (bucket.queues.get(runId)?.length ?? 0) > 0
        || alsoTo?.has(runId) === true;
      if (!engaged) continue;
      for (const change of changes) {
        for (const listener of set) listener(change);
      }
    }
  };

  const refreshGrowthLimit = (bucket: Bucket): void => {
    let largestBound: number | undefined;
    for (const runId of bucket.runs) {
      const bound = runBounds.get(runId);
      if (bound !== undefined && (largestBound === undefined || bound > largestBound)) {
        largestBound = bound;
      }
    }
    const limit = Math.max(baseGrowthLimit, largestBound ?? 0);
    const changes = limit === bucket.controller.snapshot().growthLimit
      ? []
      : bucket.controller.setGrowthLimit(now(), limit);
    if (largestBound !== undefined) changes.push(...bucket.controller.seed(now(), largestBound));
    fanOut(bucket, changes, bucket.runs);
  };

  const noteRunUsed = (bucket: Bucket, runId: string): void => {
    if (bucket.runs.has(runId)) return;
    bucket.runs.add(runId);
    if (runBounds.has(runId)) refreshGrowthLimit(bucket);
  };

  const bumpInFlight = (bucket: Bucket, runId: string, delta: number): void => {
    const next = (bucket.inFlightByRun.get(runId) ?? 0) + delta;
    if (next <= 0) bucket.inFlightByRun.delete(runId);
    else bucket.inFlightByRun.set(runId, next);
  };

  const nextRunWithWaiters = (bucket: Bucket): string | undefined => {
    const runs = [...bucket.queues.keys()].filter(runId => (bucket.queues.get(runId)?.length ?? 0) > 0);
    if (runs.length === 0) return undefined;
    const last = bucket.lastGrantedRun;
    const lastIndex = last === undefined ? -1 : runs.indexOf(last);
    return runs[(lastIndex + 1) % runs.length];
  };

  const armCooldownWake = (bucket: Bucket): void => {
    bucket.cancelCooldownWake?.();
    bucket.cancelCooldownWake = undefined;
    if (waiterCount(bucket) === 0) return;
    const until = bucket.controller.snapshot().cooldownUntil;
    if (until === undefined) return;
    const delay = Math.max(0, until - now());
    bucket.cancelCooldownWake = schedule(() => {
      bucket.cancelCooldownWake = undefined;
      drain(bucket);
    }, delay);
  };

  const mintTicket = (bucket: Bucket, runId: string, epoch: number): ConcurrencyAdmissionTicket => {
    let settled = false;
    const settle = (signal: (at: number) => ConcurrencyChange[]): void => {
      if (settled) return;
      settled = true;
      const changes = signal(now());
      fanOut(bucket, changes);
      bumpInFlight(bucket, runId, -1);
      drain(bucket);
    };
    return {
      succeeded() {
        settle(at => bucket.controller.succeeded(at, epoch));
      },
      throttled(reason, retryAfterMs) {
        settle(at => bucket.controller.throttled(at, epoch, reason, retryAfterMs));
      },
      failedTransient() {
        settle(at => bucket.controller.failedTransient(at));
      },
      release() {
        settle(at => bucket.controller.ended(at));
      },
    };
  };

  const grant = (bucket: Bucket, runId: string): ConcurrencyAdmissionTicket => {
    fanOut(bucket, bucket.controller.observe(now()));
    const epoch = bucket.controller.admitted(now());
    bumpInFlight(bucket, runId, 1);
    bucket.lastGrantedRun = runId;
    return mintTicket(bucket, runId, epoch);
  };

  const drain = (bucket: Bucket): void => {
    fanOut(bucket, bucket.controller.observe(now()));
    for (;;) {
      fanOut(bucket, bucket.controller.waiters(now(), waiterCount(bucket)));
      if (!bucket.controller.canAdmit(now())) break;
      const runId = nextRunWithWaiters(bucket);
      if (runId === undefined) break;
      const queue = bucket.queues.get(runId)!;
      const waiter = queue.shift()!;
      if (queue.length === 0) bucket.queues.delete(runId);
      waiter.signal.removeEventListener('abort', waiter.onAbort);
      waiter.resolve(grant(bucket, runId));
    }
    fanOut(bucket, bucket.controller.waiters(now(), waiterCount(bucket)));
    armCooldownWake(bucket);
  };

  return {
    tryAdmit(runId, key) {
      const bucket = bucketFor(key);
      noteRunUsed(bucket, runId);
      fanOut(bucket, bucket.controller.observe(now()));
      if (waiterCount(bucket) > 0 || !bucket.controller.canAdmit(now())) return undefined;
      return grant(bucket, runId);
    },

    admit(runId, key, signal) {
      if (signal.aborted) return Promise.reject(abortedError(signal));
      const bucket = bucketFor(key);
      noteRunUsed(bucket, runId);
      return new Promise<ConcurrencyAdmissionTicket>((resolve, reject) => {
        const waiter: Waiter = { runId, resolve, reject, signal, onAbort: () => {} };
        waiter.onAbort = () => {
          const queue = bucket.queues.get(runId);
          if (queue !== undefined) {
            const index = queue.indexOf(waiter);
            if (index >= 0) queue.splice(index, 1);
            if (queue.length === 0) bucket.queues.delete(runId);
          }
          reject(abortedError(signal));
          fanOut(bucket, bucket.controller.waiters(now(), waiterCount(bucket)));
          armCooldownWake(bucket);
        };
        signal.addEventListener('abort', waiter.onAbort, { once: true });
        const queue = bucket.queues.get(runId) ?? [];
        queue.push(waiter);
        bucket.queues.set(runId, queue);
        drain(bucket);
      });
    },

    subscribe(runId, listener) {
      const set = listeners.get(runId) ?? new Set();
      set.add(listener);
      listeners.set(runId, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(runId);
      };
    },

    setRunBound(runId, bound) {
      runBounds.set(runId, Math.max(1, Math.floor(bound)));
      for (const bucket of buckets.values()) {
        if (bucket.runs.has(runId)) {
          refreshGrowthLimit(bucket);
          drain(bucket);
        }
      }
    },

    clearRunBound(runId) {
      runBounds.delete(runId);
      for (const bucket of buckets.values()) {
        if (bucket.runs.delete(runId)) {
          refreshGrowthLimit(bucket);
          drain(bucket);
        }
      }
    },

    snapshot(key) {
      return buckets.get(key)?.controller.snapshot();
    },

    dispose() {
      for (const bucket of buckets.values()) {
        bucket.cancelCooldownWake?.();
        bucket.cancelCooldownWake = undefined;
      }
      listeners.clear();
    },
  };
}

// ——————————————————————— run 级座位闸门（live retune） ———————————————————————

export interface SeatGateStats {
  limit: number;
  working: number;
  parked: number;
}

export interface WorkflowRunSeatGate {
  setLimit(limit: number): void;
  askStarted(key: string, instance: InstanceRef): void;
  askSettled(instance: InstanceRef): void;
  needsWait(key: string): boolean;
  acquireSeat(key: string, signal: AbortSignal | undefined): Promise<void>;
  stats(): SeatGateStats;
}

interface ParkedSeat {
  key: string;
  grant: () => void;
  refuse: (reason: unknown) => void;
}

/**
 * run 级座位闸门（对齐 ZCode workflow-seat-gate.ts）：
 * 实时调低 `max_concurrency` 时，已在飞的 ask 在下一次 turn / redrive 入口处停驻，
 * 直到在跑数量回落到新上界以内或上界再次调高。
 */
export function createWorkflowRunSeatGate(input: { limit: number }): WorkflowRunSeatGate {
  let limit = Math.max(1, Math.floor(input.limit));
  const working = new Set<string>();
  const parked: ParkedSeat[] = [];
  const instances = new Map<string, string>();

  const parkedIndexOf = (key: string): number => parked.findIndex(seat => seat.key === key);

  const unpark = (): void => {
    while (working.size < limit && parked.length > 0) {
      const seat = parked.shift()!;
      working.add(seat.key);
      seat.grant();
    }
  };

  return {
    setLimit(next) {
      limit = Math.max(1, Math.floor(next));
      unpark();
    },

    askStarted(key, instance) {
      instances.set(refToString(instance), key);
      if (parkedIndexOf(key) >= 0) return;
      working.add(key);
    },

    askSettled(instance) {
      const ref = refToString(instance);
      const key = instances.get(ref);
      if (key === undefined) return;
      instances.delete(ref);
      const parkedIndex = parkedIndexOf(key);
      if (parkedIndex >= 0) {
        const [seat] = parked.splice(parkedIndex, 1);
        seat?.refuse(new Error('Workflow ask settled while waiting for a concurrency seat'));
        return;
      }
      if (!working.delete(key)) return;
      unpark();
    },

    needsWait(key) {
      return working.has(key) && working.size > limit;
    },

    async acquireSeat(key, signal) {
      if (!working.has(key) || working.size <= limit) return;
      if (signal?.aborted === true) throw abortedError(signal);
      working.delete(key);
      await new Promise<void>((resolve, reject) => {
        const onAbort = (): void => {
          const index = parkedIndexOf(key);
          if (index >= 0) {
            parked.splice(index, 1);
            working.add(key);
          }
          reject(signal ? abortedError(signal) : new Error('Workflow seat wait aborted'));
        };
        const seat: ParkedSeat = {
          key,
          grant: () => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          },
          refuse: reason => {
            signal?.removeEventListener('abort', onAbort);
            reject(reason);
          },
        };
        parked.push(seat);
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },

    stats() {
      return { limit, working: working.size, parked: parked.length };
    },
  };
}
