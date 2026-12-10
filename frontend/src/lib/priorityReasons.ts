// The reasons of a codec chance (backend `priorityScoring.ts`). The first reason of a file often only restates its
// codec status, which the status label already says; the library row and the media detail leave that one out.
import type { DashboardStatus } from "./types";

const STATUS_REASONS: Partial<Record<DashboardStatus, RegExp>> = {
  av1: /\bAV1\b/i,
  "non-av1": /^Bekende niet-AV1-codec biedt een opslagkans$/,
  unknown: /^Codec vraagt handmatige controle$/,
};

/** Whether a reason only says what the codec status already says (an AV1 reason on an AV1 file included). */
export function restatesStatus(status: DashboardStatus | undefined, reason: string): boolean {
  const pattern = status ? STATUS_REASONS[status] : undefined;
  return pattern ? pattern.test(reason) : false;
}

/** The reasons that carry information beyond the status label, in their own order. */
export function ownReasons(status: DashboardStatus | undefined, reasons: readonly string[] | null | undefined): string[] {
  return (reasons ?? []).filter((reason) => !restatesStatus(status, reason));
}
