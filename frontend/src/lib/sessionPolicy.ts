/** How long sessions last, as the server applies them (GET /api/auth/session). A remembered TTL of 0 means off. */
export type SessionPolicy = { idleMs: number; rememberedIdleMs: number; rememberedMaxMs: number };

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** "4 uur", "1 dag", "30 dagen": whole days when the value is a whole number of days, otherwise hours or minutes. */
export function formatSessionDuration(ms: number): string {
  if (ms >= DAY && ms % DAY === 0) return ms === DAY ? "1 dag" : `${ms / DAY} dagen`;
  if (ms >= HOUR && ms % HOUR === 0) return `${ms / HOUR} uur`;
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes === 1 ? "1 minuut" : `${minutes} minuten`;
}
