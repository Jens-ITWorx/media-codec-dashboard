import type { ForwardedNotification } from "./notificationForwarder";

/**
 * Not sooner after a start: a release's short-lived proof container would
 * otherwise copy the whole database, and a start has enough to do.
 */
export const STARTUP_BACKUP_DELAY_MS = 15 * 60 * 1_000;

type BackupSource = {
  create: () => Promise<unknown>;
  newestBackupAt: () => Date | null;
};

const dutchDate = (date: Date) => date.toLocaleString("nl-BE", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Brussels" });

/**
 * Scheduled database backups that survive frequent restarts and do not fail
 * silently. The first run is due one interval after the newest backup (at
 * least STARTUP_BACKUP_DELAY_MS after the start), so a process that restarts
 * more often than the interval still backs up. A failure becomes a critical
 * notification that names the reason; the first success after it says so.
 */
export function createBackupSchedule(deps: {
  backups: BackupSource;
  intervalMs: number;
  notify: (notification: ForwardedNotification) => void;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let failing = false;

  function firstRunDelayMs(): number {
    const newest = deps.backups.newestBackupAt();
    if (newest === null) return STARTUP_BACKUP_DELAY_MS;
    return Math.max(STARTUP_BACKUP_DELAY_MS, newest.getTime() + deps.intervalMs - now());
  }

  async function run(): Promise<void> {
    try {
      await deps.backups.create();
    } catch (error) {
      failing = true;
      const reason = error instanceof Error ? error.message.replace(/^The SQLite backup failed its integrity check: /, "") : "onbekende fout";
      const newest = deps.backups.newestBackupAt();
      deps.notify({
        kind: "database-backup-failed",
        severity: "critical",
        title: "Databaseback-up mislukt",
        message: `Er is geen nieuwe back-up gemaakt (${reason}). Laatste geldige back-up: ${newest ? dutchDate(newest) : "geen"}.`,
        createdAt: new Date(now()).toISOString(),
      });
      throw error;
    }
    if (failing) {
      failing = false;
      deps.notify({
        kind: "database-backup-recovered",
        severity: "info",
        title: "Databaseback-up weer gelukt",
        message: "De geplande databaseback-up werkt opnieuw.",
        createdAt: new Date(now()).toISOString(),
      });
    }
  }

  return { run, firstRunDelayMs };
}
