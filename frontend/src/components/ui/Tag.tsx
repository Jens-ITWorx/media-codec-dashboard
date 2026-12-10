import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { Icon, type Tone } from "./index";
import "./regiekamer.css";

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
