export type SchedulerDeps = {
  intervalMs: number;
  run: () => Promise<void> | void;
  onError?: (error: unknown) => void;
  setIntervalImpl?: typeof setInterval;
  clearIntervalImpl?: typeof clearInterval;
  /**
   * Read at start(): when it returns less than intervalMs, the first run comes
   * after that many milliseconds and the interval counts from there.
   */
  firstRunDelayMs?: () => number | undefined;
};

export type SchedulerHandle = {
  start: () => void;
  stop: () => void;
  triggerNow: () => Promise<void>;
};

export type SyncCoordinator = {
  runExclusive: <T>(work: () => Promise<T> | T) => Promise<T>;
  stopAccepting: () => void;
  waitForIdle: () => Promise<void>;
};

export function createSyncCoordinator(): SyncCoordinator {
  let tail = Promise.resolve();
  let accepting = true;
  let pendingCount = 0;
  const idleWaiters = new Set<() => void>();

  function resolveIdleWaiters(): void {
    if (pendingCount !== 0) {
      return;
    }

    for (const resolve of idleWaiters) {
      resolve();
    }
    idleWaiters.clear();
  }

  return {
    runExclusive<T>(work: () => Promise<T> | T): Promise<T> {
      if (!accepting) {
        return Promise.reject(new Error("Sync coordinator is shutting down"));
      }

      pendingCount += 1;
      const result = tail.then(async () => work());

      tail = result.then(
        () => undefined,
        () => undefined,
      ).then(() => {
        pendingCount -= 1;
        resolveIdleWaiters();
      });

      return result;
    },

    stopAccepting() {
      accepting = false;
    },

    waitForIdle() {
      if (pendingCount === 0) {
        return Promise.resolve();
      }

      return new Promise<void>((resolve) => {
        idleWaiters.add(resolve);
      });
    },
  };
}

type CoalescedWork = () => Promise<void> | void;

export type CoalescingWorkQueue<Key> = {
  enqueue: (key: Key, work: CoalescedWork) => boolean;
  stopAccepting: () => void;
};

export type CoalescingWorkQueueDeps = {
  coordinator: SyncCoordinator;
  maxKeys?: number;
  onError?: (error: unknown) => void;
};

type CoalescedWorkState = {
  pending: CoalescedWork | null;
};

/**
 * Keeps at most one running coordinator task and one latest pending task per
 * key. This is intended for refresh-style work where newer requests supersede
 * intermediate requests but the final request must still run.
 */
export function createCoalescingWorkQueue<Key>(
  deps: CoalescingWorkQueueDeps,
): CoalescingWorkQueue<Key> {
  const maxKeys = deps.maxKeys ?? 32;

  if (!Number.isInteger(maxKeys) || maxKeys <= 0) {
    throw new Error("Coalescing work queue maxKeys must be a positive integer");
  }

  const states = new Map<Key, CoalescedWorkState>();
  let accepting = true;

  function reportError(error: unknown): void {
    try {
      deps.onError?.(error);
    } catch {
      // Error reporting must never prevent a pending refresh from running.
    }
  }

  function schedule(key: Key, state: CoalescedWorkState): void {
    void deps.coordinator
      .runExclusive(async () => {
        while (state.pending) {
          const nextWork = state.pending;
          state.pending = null;

          try {
            await nextWork();
          } catch (error) {
            reportError(error);
          }

          if (state.pending && accepting) {
            // Rejoin the coordinator tail so another source, a scheduled sync,
            // or a manual sync already in line gets a fair turn first.
            schedule(key, state);
            return;
          }
        }

        states.delete(key);
      })
      .catch((error) => {
        states.delete(key);
        reportError(error);
      });
  }

  return {
    enqueue(key, work) {
      if (!accepting) {
        return false;
      }

      const existingState = states.get(key);

      if (existingState) {
        existingState.pending = work;
        return true;
      }

      if (states.size >= maxKeys) {
        return false;
      }

      const state: CoalescedWorkState = {
        pending: work,
      };
      states.set(key, state);
      schedule(key, state);

      return true;
    },

    stopAccepting() {
      accepting = false;
    },
  };
}

export function createScheduler(deps: SchedulerDeps): SchedulerHandle {
  const setIntervalImpl = deps.setIntervalImpl ?? setInterval;
  const clearIntervalImpl = deps.clearIntervalImpl ?? clearInterval;
  const onError = deps.onError ?? (() => undefined);
  let timer: ReturnType<typeof setInterval> | null = null;
  let firstRun: ReturnType<typeof setTimeout> | null = null;
  let isRunning = false;

  async function runOnce(): Promise<void> {
    if (isRunning) {
      return;
    }

    isRunning = true;

    try {
      await deps.run();
    } catch (error) {
      onError(error);
    } finally {
      isRunning = false;
    }
  }

  return {
    start() {
      if (timer !== null || firstRun !== null) {
        return;
      }

      const startInterval = () => {
        timer = setIntervalImpl(() => {
          void runOnce();
        }, deps.intervalMs);
      };
      // A first run sooner than one interval, for work that would otherwise never
      // run when the process restarts more often than its interval.
      const firstDelayMs = deps.firstRunDelayMs?.();
      if (firstDelayMs === undefined || firstDelayMs >= deps.intervalMs) {
        startInterval();
        return;
      }
      firstRun = setTimeout(() => {
        firstRun = null;
        startInterval();
        void runOnce();
      }, Math.max(0, firstDelayMs));
      firstRun.unref?.();
    },

    stop() {
      if (firstRun !== null) {
        clearTimeout(firstRun);
        firstRun = null;
      }
      if (timer === null) {
        return;
      }

      clearIntervalImpl(timer);
      timer = null;
    },

    async triggerNow() {
      await runOnce();
    },
  };
}
