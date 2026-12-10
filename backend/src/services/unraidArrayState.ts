import { readFileSync } from "node:fs";

/** One assigned data disk that is not DISK_OK. */
export type ArrayDiskProblem = { slot: number; disk: string; status: string };

/**
 * The Unraid array as far as data disks go. `known` is false off Unraid (no
 * md driver state); then nothing is guarded and `dataHealthy` stays true.
 */
export type ArrayState = { known: boolean; dataHealthy: boolean; problems: ArrayDiskProblem[] };

/** Unraid data slots. Slot 0 is parity, slot 29 parity2; neither holds files. */
const FIRST_DATA_SLOT = 1;
const LAST_DATA_SLOT = 28;

const UNKNOWN: ArrayState = { known: false, dataHealthy: true, problems: [] };

/**
 * Parses the Unraid md driver's key=value lines. The array is data-healthy
 * only when it is STARTED and every assigned data slot reports DISK_OK. The
 * mdNumDisabled/mdNumInvalid counters are deliberately ignored: an unassigned
 * parity2 slot raises them while every data disk is fine.
 */
export function parseArrayState(content: string): ArrayState {
  const values = new Map<string, string>();
  for (const line of content.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    values.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim());
  }
  const mdState = values.get("mdState");
  if (!mdState) return UNKNOWN;
  const problems: ArrayDiskProblem[] = [];
  for (let slot = FIRST_DATA_SLOT; slot <= LAST_DATA_SLOT; slot += 1) {
    const diskState = values.get(`diskState.${slot}`);
    const status = values.get(`rdevStatus.${slot}`);
    if (diskState === undefined && status === undefined) continue;
    const unassigned = (diskState === undefined || diskState === "0") && (status === undefined || status === "DISK_NP");
    if (unassigned || status === "DISK_OK") continue;
    problems.push({ slot, disk: `disk${slot}`, status: status ?? "UNKNOWN" });
  }
  return { known: true, dataHealthy: mdState === "STARTED" && problems.length === 0, problems };
}

/** Unraid md driver statuses in words (the frontend's `arrayStatus.ts` uses the same words). */
const DISK_STATUS_WORDS: Record<string, string> = {
  DISK_DSBL: "uitgeschakeld", DISK_NP_DSBL: "uitgeschakeld", DISK_DSBL_NEW: "uitgeschakeld",
  DISK_NP_MISSING: "ontbreekt", DISK_INVALID: "ongeldig", DISK_WRONG: "verkeerd",
};

/**
 * Admission gate (user decision 2026-11-20): while a data disk is down or the
 * array is not started, no NEW conversion may be admitted to Tdarr. Returns the
 * refusal reason, or null when nothing blocks. Unknown (off Unraid) never
 * blocks. Work that is already running is never touched by this gate.
 */
export function arrayAdmissionBlocker(state: ArrayState | null | undefined): string | null {
  if (!state?.known || state.dataHealthy) return null;
  const wait = "nieuwe omzettingen wachten tot alle dataschijven in orde zijn.";
  if (state.problems.length === 0) return `Array niet gestart; ${wait}`;
  const disks = state.problems.map((problem) => `${problem.disk} ${DISK_STATUS_WORDS[problem.status] ?? "niet in orde"}`).join(", ");
  return `Array niet volledig: ${disks}; ${wait}`;
}

/**
 * Reads the array state read-only; any read failure means unknown (never blocks).
 * `onReadError` hears every failure except a missing file (off Unraid), by error code.
 */
export function readArrayState(path = "/proc/mdstat", onReadError?: (code: string) => void): ArrayState {
  let content: string;
  try { content = readFileSync(path, "utf8"); } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code ?? "UNKNOWN";
    if (code !== "ENOENT") onReadError?.(code);
    return UNKNOWN;
  }
  return parseArrayState(content);
}

/**
 * One reader for the whole process. Unknown stays non-blocking (fail open), so a
 * file that exists but cannot be read is worth one warning: from then on the
 * array gate and the recovery-review guard are silently off. Logs only the path
 * and the error code.
 */
export function createArrayStateReader(options: { path?: string; warn: (message: string) => void }): () => ArrayState {
  const path = options.path ?? "/proc/mdstat";
  let warned = false;
  return () => readArrayState(path, (code) => {
    if (warned) return;
    warned = true;
    options.warn(`Unraid array state cannot be read from ${path} (${code}); the array admission gate and the recovery-review guard are off until it can.`);
  });
}
