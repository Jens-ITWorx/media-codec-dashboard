// The Unraid array as the dashboard shows it (Te doen, the recovery review; the conditions line shows it as the
// "array" admission gate, see processingReadiness.ts). Since 2026-11-20 a downed data disk blocks new conversions in the
// backend; nothing here decides that. Unknown (not on Unraid) and healthy show nothing here.
import type { ArrayState } from "./types";

type DiskProblem = ArrayState["problems"][number];

/** Unraid md driver statuses in words; anything else is "niet in orde". */
export const DISK_STATUS_WORDS: Record<string, string> = {
  DISK_DSBL: "uitgeschakeld", DISK_NP_DSBL: "uitgeschakeld", DISK_DSBL_NEW: "uitgeschakeld",
  DISK_NP_MISSING: "ontbreekt", DISK_INVALID: "ongeldig", DISK_WRONG: "verkeerd",
};

/** "disk7 uitgeschakeld", "disk3 ontbreekt". */
export function diskProblemPhrase(problem: DiskProblem): string {
  return `${problem.disk} ${DISK_STATUS_WORDS[problem.status] ?? "niet in orde"}`;
}

export type ArrayAttention = {
  /** The number of data disks that are not in order; undefined when the array is not started and no disk is named. */
  count?: number;
  /** The disks in words; null when none is named. */
  detail: string | null;
  title: "Array niet volledig" | "Array niet gestart";
};

/** What asks for attention in the array, or null when it is healthy or unknown. */
export function getArrayAttention(state: ArrayState | null | undefined): ArrayAttention | null {
  if (!state?.known || state.dataHealthy) return null;
  if (state.problems.length === 0) return { detail: null, title: "Array niet gestart" };
  return { count: state.problems.length, detail: state.problems.map(diskProblemPhrase).join(", "), title: "Array niet volledig" };
}
