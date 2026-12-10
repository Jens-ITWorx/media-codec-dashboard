import type { CSSProperties } from "react";

import "./regiekamer.css";

export type StepState = "done" | "current" | "todo" | "stopped";
export type Step = { detail?: string; label: string; percent?: number; state: StepState };

/** Non-breaking space: keeps the number and the percent sign on one line. */
const NBSP = String.fromCharCode(160);
const STATE_WORDS: Record<StepState, string> = { current: "bezig", done: "klaar", stopped: "gestopt", todo: "nog te doen" };

/** A whole percentage within 0–100, or null when the value is missing or not a number. */
function wholePercent(step: Step): number | null {
  if (step.state !== "current" || typeof step.percent !== "number" || !Number.isFinite(step.percent)) return null;
  return Math.min(100, Math.max(0, Math.round(step.percent)));
}

/** The path of a task or file as bars: done, current (with progress), stopped, still to do. Every state is also a word. */
export function StepBar({ label, steps }: { label: string; steps: Step[] }) {
  // On a phone only the current or stopped step is shown. Without one (all done,
  // or nothing started) every step stays visible, so the bar is never empty.
  const hasFocus = steps.some((step) => step.state === "current" || step.state === "stopped");
  return (
    <ol aria-label={label} className={hasFocus ? "ds-steps ds-steps--focus" : "ds-steps"}>
      {steps.map((step) => {
        const percent = wholePercent(step);
        const style = percent === null ? undefined : ({ "--ds-step-fill": `${percent}%` } as CSSProperties);
        return (
          <li aria-current={step.state === "current" ? "step" : undefined} className={`ds-steps__step ds-steps__step--${step.state}`} key={step.label} style={style}>
            <span aria-hidden="true" className="ds-steps__bar" />
            <span className="ds-steps__label">{step.label}{percent === null ? "" : ` · ${percent}${NBSP}%`}</span>
            {" "}<span className="ds-visually-hidden">{STATE_WORDS[step.state]}</span>
            {step.detail ? <>{" "}<span className="ds-steps__detail">{step.detail}</span></> : null}
          </li>
        );
      })}
    </ol>
  );
}
