import type { MouseEvent } from "react";
import { Check, CircleAlert, TriangleAlert, type LucideIcon } from "lucide-react";

import { Icon } from "./index";
import "./regiekamer.css";

export type HealthItem = { href?: string; key: string; label: string; tone: "ok" | "warning" | "danger" };

const TONE_ORDER: Record<HealthItem["tone"], number> = { danger: 0, warning: 1, ok: 2 };
const TONE_ICONS: Record<HealthItem["tone"], LucideIcon> = { danger: CircleAlert, ok: Check, warning: TriangleAlert };

/**
 * The conditions for work to start, as one line. Blockers come first.
 * Safety contract: `compact` may only summarise when every condition is met;
 * as soon as one is not, every condition is shown in full.
 * `onFollow` lets a screen route a link itself (prevent default and navigate).
 */
export function HealthLine({ compact = false, items, onFollow }: {
  compact?: boolean;
  items: HealthItem[];
  onFollow?: (event: MouseEvent<HTMLAnchorElement>, item: HealthItem) => void;
}) {
  if (items.length === 0) return null;
  const allOk = items.every((item) => item.tone === "ok");
  const shown: HealthItem[] = compact && allOk
    ? [{ key: "summary", label: `${items.length} van ${items.length} voorwaarden in orde`, tone: "ok" }]
    : [...items].sort((left, right) => TONE_ORDER[left.tone] - TONE_ORDER[right.tone]);
  return (
    <ul aria-label="Voorwaarden" className="ds-health">
      {shown.map((item) => (
        <li className={`ds-health__item ds-health__item--${item.tone}`} key={item.key}>
          <Icon icon={TONE_ICONS[item.tone]} />
          {item.href ? <a href={item.href} onClick={onFollow ? (event) => onFollow(event, item) : undefined}>{item.label}</a> : <span>{item.label}</span>}
        </li>
      ))}
    </ul>
  );
}
