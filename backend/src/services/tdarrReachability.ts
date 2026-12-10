import type { ForwardedNotification } from "./notificationForwarder";

// Three monitor ticks in a row in which every status check failed (about 90 s)
// count as Tdarr being unreachable; the first healthy tick afterwards reports
// recovery once. A tick without active handoffs carries no signal either way.
export function createTdarrReachabilityTracker(deps: {
  notify: (notification: ForwardedNotification) => void;
  threshold?: number;
  now?: () => string;
}) {
  const threshold = deps.threshold ?? 3;
  const now = deps.now ?? (() => new Date().toISOString());
  let consecutiveFailures = 0;
  let reported = false;
  return {
    observe(result: { checked: number; failed: number }): void {
      if (result.checked === 0) return;
      if (result.failed < result.checked) {
        if (reported) deps.notify({ kind: "tdarr-recovered", severity: "info", title: "Tdarr is weer bereikbaar",
          message: `De wachtrijcontrole werkt opnieuw na ${consecutiveFailures} volledig mislukte controles.`, createdAt: now() });
        consecutiveFailures = 0;
        reported = false;
        return;
      }
      consecutiveFailures += 1;
      if (consecutiveFailures < threshold || reported) return;
      reported = true;
      deps.notify({ kind: "tdarr-unreachable", severity: "critical", title: "Tdarr is niet bereikbaar",
        message: `Alle statuscontroles van de wachtrij mislukten ${consecutiveFailures} keer na elkaar (${result.failed} van ${result.checked}).`, createdAt: now() });
    },
  };
}
