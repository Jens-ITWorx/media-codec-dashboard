// Shared UI primitives (audit slice 3). Pages adopt these when they are migrated;
// styling lives in ui.css and uses only design-system tokens.
import type { ReactNode } from "react";
import { CircleAlert, CircleCheck, CircleHelp, Info, TriangleAlert, type LucideIcon } from "lucide-react";

import "./ui.css";

export type Tone = "ok" | "warning" | "danger" | "info" | "unknown";

const TONE_ICONS: Record<Tone, LucideIcon> = {
  danger: CircleAlert,
  info: Info,
  ok: CircleCheck,
  unknown: CircleHelp,
  warning: TriangleAlert,
};

/** Decorative icon with the system size and stroke; the text next to it carries the meaning. */
export function Icon({ icon: Glyph, size = "md" }: { icon: LucideIcon; size?: "md" | "lg" }) {
  return <Glyph aria-hidden="true" className={`ds-icon ds-icon--${size}`} focusable="false" strokeWidth={1.75} />;
}

/** One compact heading per page: title, an optional one-line description and at most a few actions. */
export function PageHeader({ actions, description, title }: { actions?: ReactNode; description?: ReactNode; title: ReactNode }) {
  return (
    <header className="ds-page-header">
      <div className="ds-page-header__copy">
        <h1>{title}</h1>
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="ds-page-header__actions">{actions}</div> : null}
    </header>
  );
}

/**
 * One heading style for every section (Afwerking spec, section 3). The title is an h2, h3 (default) or h4; the
 * description is the one visible line of explanation; anything longer goes behind "Uitleg". Actions sit on the right.
 */
export function SectionHeader({ actions, description, explanation, id, level = 3, title }: {
  actions?: ReactNode; description?: ReactNode; explanation?: ReactNode; id?: string; level?: 2 | 3 | 4; title: ReactNode;
}) {
  const Heading = `h${level}` as "h2" | "h3" | "h4";
  return (
    <header className="ds-section-header">
      <div className="ds-section-header__copy">
        <Heading id={id}>{title}</Heading>
        {description ? <p>{description}</p> : null}
        {explanation ? <details className="ds-section-header__more"><summary>Uitleg</summary><div>{explanation}</div></details> : null}
      </div>
      {actions ? <div className="ds-section-header__actions">{actions}</div> : null}
    </header>
  );
}

/** Status is never colour alone: every tone has its own icon and a label. */
export function StatusChip({ label, tone }: { label: string; tone: Tone }) {
  return (
    <span className={`ds-status ds-status--${tone}`}>
      <Icon icon={TONE_ICONS[tone]} />
      {label}
    </span>
  );
}

/** What an empty view means and what to do next. */
export function EmptyState({ action, children, icon, title }: { action?: ReactNode; children: ReactNode; icon?: LucideIcon; title: string }) {
  return (
    <div className="ds-empty">
      {icon ? <Icon icon={icon} size="lg" /> : null}
      <strong>{title}</strong>
      <p>{children}</p>
      {action}
    </div>
  );
}

/** Placeholder in the final layout; the label is announced, the bars are not. */
export function Skeleton({ label, lines = 3 }: { label: string; lines?: number }) {
  return (
    <div aria-busy="true" className="ds-skeleton">
      <span className="ds-visually-hidden" role="status">{label}</span>
      {Array.from({ length: lines }, (_, index) => <span aria-hidden="true" className="ds-skeleton__line" key={index} />)}
    </div>
  );
}

export { Tag, type TagTone } from "./Tag";
export { PosterThumb, type PosterSize } from "./PosterThumb";
export { StepBar, type Step, type StepState } from "./StepBar";
export { Pipeline, type PipelineStage } from "./Pipeline";
export { HealthLine, type HealthItem } from "./HealthLine";
export { DataRows, type DataColumn, type DataDetail, type DataGroup, type DataSelectProps } from "./DataRows";
export { NowPlaying, type NowPlayingTask } from "./NowPlaying";
export { Shelf, ShelfGhost, shelfItemLabel, type ShelfItem, type ShelfProps } from "./Shelf";
export { BlockerLine } from "./BlockerLine";
