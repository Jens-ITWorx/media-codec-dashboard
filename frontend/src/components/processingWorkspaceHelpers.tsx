import { Fragment, type ReactNode } from "react";

import type { LiveOperations, QualityControlItem } from "../lib/types";
import { getWorkflowStateLabel } from "../lib/statusDictionary";

export function StatePill({ state }: { state: QualityControlItem["workflowState"] }) {
  return <span className={`qc-state qc-state--${state}`}>{getWorkflowStateLabel(state)}</span>;
}

export function durationLabel(seconds: number | null | undefined): string {
  if (seconds == null) return "–";
  const hours = Math.floor(seconds / 3600),
    minutes = Math.floor((seconds % 3600) / 60),
    rest = seconds % 60;
  return hours > 0
    ? `${hours}u ${minutes}m`
    : `${minutes}:${String(rest).padStart(2, "0")}`;
}

export function fileName(path: string | null | undefined): string {
  return path?.split(/[\\/]/).pop() || "Bestand wordt toegewezen";
}

export function sourceUpgradeLabel(
  status: NonNullable<
    NonNullable<LiveOperations["tdarr"]>["sourceUpgrades"]
  >[number]["status"],
): string {
  if (status === "detected") return "Nieuwe bron gevonden";
  if (status === "failed") return "Actie nodig";
  if (status === "cancelled") return "Geen nieuwe bron gevonden";
  return status === "searching" ? "Bron wordt gezocht" : "Aangevraagd";
}

/**
 * A raw file name that may break after its separators (a hyphen, a dot or an underscore) as well as at its spaces:
 * "Bluray-" | "2160p", "DTS-" | "HD". It never breaks inside a word.
 */
export function breakableName(name: string): ReactNode {
  const parts = name.split(/(?<=[-._])/);
  return parts.map((part, index) => <Fragment key={index}>{part}{index < parts.length - 1 ? <wbr /> : null}</Fragment>);
}
