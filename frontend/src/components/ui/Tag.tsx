import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Icon, type Tone } from "./index";
import "./ui.css";

export type TagTone = Tone | "accent";

/** Small angular label. The text carries the meaning; tone and icon only support it. */
export function Tag({ children, icon, tone }: { children: ReactNode; icon?: LucideIcon; tone?: TagTone }) {
  return (
    <span className={tone ? `ds-tag ds-tag--${tone}` : "ds-tag"}>
      {icon ? <Icon icon={icon} /> : null}
      {children}
    </span>
  );
}

export type Severity = "danger" | "warning" | "info";

const SEVERITY_LABELS: Record<Severity, string> = { danger: "Blokkeert", info: "Ter info", warning: "Aandacht" };

/** Shape carries the severity (filled square, outlined square, outlined circle); the sr-only label names it. */
export function SeverityMark({ severity }: { severity: Severity }) {
  return (
    <span className={`ds-mark ds-mark--${severity}`}>
      <span className="sr-only">{SEVERITY_LABELS[severity]}</span>
    </span>
  );
}
