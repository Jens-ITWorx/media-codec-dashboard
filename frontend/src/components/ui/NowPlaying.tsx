import type { ReactNode } from "react";

import { PosterThumb } from "./PosterThumb";
import { StepBar, type Step } from "./StepBar";
import "./regiekamer.css";

export type NowPlayingTask = { meta?: string; posterSrc: string | null; steps: Step[]; subtitle?: string; title: string };

/**
 * What is running right now. Without a task it says so and gives the reason;
 * it never shows an empty progress bar. A caller that cannot confirm that nothing
 * runs passes its own `idleTitle`.
 */
export function NowPlaying({ aside, eyebrow, idleReason, idleTitle = "Er loopt nu niets", task }: {
  aside?: ReactNode; eyebrow: string; idleReason?: string; idleTitle?: string; task: NowPlayingTask | null;
}) {
  return (
    <section aria-label="Lopende taak" className={task ? "ds-now" : "ds-now ds-now--idle"}>
      {/* The title is the heading next to the poster: without artwork the poster is a quiet glyph, not the title again. */}
      {task ? <PosterThumb size="hero" src={task.posterSrc} title={task.title} titled={!task.posterSrc} /> : null}
      <div className="ds-now__body">
        <p className="ds-now__eyebrow">{eyebrow}</p>
        <h2>{task ? task.title : idleTitle}</h2>
        {task?.subtitle ? <p className="ds-now__meta ds-now__subtitle">{task.subtitle}</p> : null}
        {task?.meta ? <p className="ds-now__meta">{task.meta}</p> : null}
        {!task && idleReason ? <p className="ds-now__meta">{idleReason}</p> : null}
        {task ? <StepBar label="Voortgang" steps={task.steps} /> : null}
      </div>
      {aside ? <div className="ds-now__aside">{aside}</div> : null}
    </section>
  );
}
