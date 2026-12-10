/**
 * The history entry a drawer pushes so the phone's Back button closes it (DialogDrawer). It sits on the same address
 * as the page under it; the app's router uses these helpers to leave such entries alone.
 */
export const DRAWER_HISTORY_KEY = "dialogDrawer";

/** True when a history state is the entry of an open drawer (any drawer, or the one with this token). */
export function isDrawerHistoryState(state: unknown, token?: string): boolean {
  if (typeof state !== "object" || state === null) return false;
  const value = (state as Record<string, unknown>)[DRAWER_HISTORY_KEY];
  return token === undefined ? typeof value === "string" : value === token;
}

/** The address the router compares: path and query, not the hash. */
export function currentRouteLocation(): string {
  return `${window.location.pathname}${window.location.search}`;
}
