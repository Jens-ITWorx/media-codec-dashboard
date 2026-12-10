import type { DashboardShellSnapshot } from "./types";

const DASHBOARD_SHELL_KEY = "media-codec-dashboard:last-shell";

export function readCachedShell(): DashboardShellSnapshot | null {
  if (typeof window === "undefined") {
    return null;
  }

  const raw = window.sessionStorage.getItem(DASHBOARD_SHELL_KEY);

  if (!raw) {
    return null;
  }

  try {
    return JSON.parse(raw) as DashboardShellSnapshot;
  } catch {
    window.sessionStorage.removeItem(DASHBOARD_SHELL_KEY);
    return null;
  }
}

export function persistShell(snapshot: DashboardShellSnapshot): void {
  if (typeof window === "undefined") {
    return;
  }

  window.sessionStorage.setItem(DASHBOARD_SHELL_KEY, JSON.stringify(snapshot));
}
