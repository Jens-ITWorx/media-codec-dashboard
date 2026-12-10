// After a host reboot the dashboard can start before Sonarr/Radarr accept
// connections. Without a retry the failed startup sync leaves health on
// "error" until the next scheduled resync (hours). Retry a few times with
// growing delays; stop as soon as another sync has already made health ready.
export const STARTUP_SYNC_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000, 600_000];

export type StartupSyncRetryOptions = {
  run: () => Promise<void>;
  isSettled: () => boolean;
  isStopped?: () => boolean;
  delaysMs?: number[];
  sleep?: (ms: number) => Promise<void>;
  onFailure?: (attempt: number, message: string, nextDelayMs: number | null) => void;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
}

export async function runStartupSyncWithRetry(options: StartupSyncRetryOptions): Promise<boolean> {
  const delays = options.delaysMs ?? STARTUP_SYNC_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 0; ; attempt += 1) {
    try {
      await options.run();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Onbekende fout bij de volledige sync";
      const nextDelay = attempt < delays.length ? delays[attempt]! : null;
      options.onFailure?.(attempt + 1, message, nextDelay);
      if (nextDelay === null) return false;
      await sleep(nextDelay);
      if (options.isStopped?.()) return false;
      if (options.isSettled()) return true;
    }
  }
}
