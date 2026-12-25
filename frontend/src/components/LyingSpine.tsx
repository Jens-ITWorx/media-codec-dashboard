import type { CSSProperties, ReactNode } from "react";

import { useMotionAllowed } from "../hooks/useMotionAllowed";
import { useSpineColors } from "../hooks/useSpineColors";
import { toArtworkProxyUrl } from "../lib/artwork";
import { formatBytes, formatEstimate } from "../lib/formatters";
import type { RunningSpine } from "../lib/overviewShelf";
import type { ProcessStep } from "../lib/processingPresentation";
import type { RunningIdle } from "../lib/regiePresentation";
import type { TdarrWorkspace } from "../lib/types";
import { HeroMeter } from "./ui/HeroMeter";
import "./LyingSpine.css";

const NBSP = " ";
const STEP_WORDS: Record<ProcessStep["state"], string> = { active: "nu bezig", done: "klaar", unknown: "geen signaal" };

const isKnown = (bytes: number | null): bytes is number => bytes != null && Number.isFinite(bytes) && bytes > 0;
const round = (value: number): number => Math.round(value * 100) / 100;

/**
 * The running conversion on Verwerking (De plank): its spine lies on its side next to the cover and gets thinner from
 * left to right. The part on the left is done: as high as the estimated share that is left, striped because it is an
 * estimate, or as high as the source while there is no estimate. The rest carries the real source size. No remaining
 * time: Tdarr does not report one that can be trusted. Without a task the band stays empty; while the state is not
 * confirmed (`idle.title`) its outline is open.
 */
export function LyingSpine({ after, history, idle, lead, readAt, task }: { after?: ReactNode; history?: TdarrWorkspace["history"] | null; idle: RunningIdle; lead?: ReactNode; readAt?: string | null; task: RunningSpine | null }) {
  const moving = useMotionAllowed();
  const thumb = task ? toArtworkProxyUrl(task.posterUrl, "thumb") : null;
  const colorOf = useSpineColors(thumb ? [thumb] : []);
  const classes = ["pw-lying"];
  if (moving) classes.push("pw-lying--moving");

  if (!task) {
    classes.push("pw-lying--idle");
    if (idle.title) classes.push("pw-lying--unknown");
    return <section aria-label="Omzetting" className={classes.join(" ")}>
      <div className="pw-lying__row"><span aria-hidden="true" className="pw-lying__band" /></div>
      <p className="sr-only">{idle.title ?? "Er loopt nu niets"}</p>
    </section>;
  }

  const cover = toArtworkProxyUrl(task.posterUrl, "card");
  const color = colorOf(thumb, task.title);
  const progress = task.progress != null && Number.isFinite(task.progress) ? Math.min(100, Math.max(0, task.progress)) : null;
  const share = task.share != null && Number.isFinite(task.share) && isKnown(task.bytes) ? Math.min(1, Math.max(0, task.share)) : null;
  const style = {
    "--lying-bg": color.background,
    "--lying-progress": `${round(progress ?? 0)}%`,
    "--lying-share": `${round((share ?? 1) * 100)}%`,
    "--lying-text": color.text,
  } as CSSProperties;
  // The band carries its own facts: the title and the real size on the rest, the estimate on the done part.
  const estimate = share != null && isKnown(task.bytes) ? `geschat ${formatEstimate(task.bytes, share)}` : null;
  // Tdarr reports the progress of the current phase: only in the final encode is that share of the file converted.
  const percent = progress == null ? null : `${Math.round(progress)}${NBSP}%`;
  const progressFact = percent == null ? null : task.phase === "Definitieve encode" ? `${percent} omgezet` : `${task.phase}: ${percent}`;
  const facts = [progressFact, estimate ? null : "nog geen schatting"].filter(Boolean).join(" · ");
  const note = share != null && isKnown(task.bytes)
    ? `Nieuwe maat geschat ${formatEstimate(task.bytes, share)}. De gestreepte maat is een schatting tot de controle slaagt.`
    : "Nog geen schatting van de nieuwe maat.";
  // Hybride v3: with a lead the cover heads a hero; the title, the band and the steps stand in one column beside it.
  if (lead) classes.push("pw-lying--hero");
  return <section aria-label="Omzetting" className={classes.join(" ")}>
    <div className="pw-lying__row">
      {cover
        ? lead ? <span aria-hidden="true" className="pw-lying__art"><img alt="" className="pw-lying__glow" src={cover} /><img alt="" className="pw-lying__cover" src={cover} /></span> : <img alt="" className="pw-lying__cover" src={cover} />
        : <span aria-hidden="true" className="pw-lying__cover pw-lying__cover--empty">{task.title}</span>}
      <div className="pw-lying__main">
      {lead}
      {/* Hybride v3: the measured speed, the progress and the sizes over a slim glowing band. */}
      {lead ? <HeroMeter bar={false} history={history} readAt={readAt} task={task} /> : null}
      <div
        aria-label={`Omzetting van ${task.title}`}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={progress ?? undefined}
        aria-valuetext={percent != null ? `${task.phase}, ${task.phase === "Definitieve encode" ? `${percent} omgezet` : percent}` : `${task.phase}, nog geen percentage`}
        className="pw-lying__band"
        role="progressbar"
        style={style}
      >
        <span aria-hidden="true" className={share != null ? "pw-lying__done pw-lying__done--estimated" : "pw-lying__done"}>
          {estimate && progress != null && progress >= 22 ? <span className="pw-lying__estimate">{estimate}</span> : null}
        </span>
        <span aria-hidden="true" className="pw-lying__rest">
          <span className="pw-lying__title">{task.title}</span>
          <span className="pw-lying__size">{isKnown(task.bytes) ? formatBytes(task.bytes) : "grootte onbekend"}</span>
          {facts ? <span className="pw-lying__facts">{facts}</span> : null}
        </span>
        {progress != null ? <span aria-hidden="true" className="pw-lying__line" /> : null}
      </div>
      {after}
      </div>
    </div>
    <p className="pw-lying__note">{note}</p>
  </section>;
}

/** The short words the hero shows for the six steps (Hybride v3); the full label stays for assistive technology. */
const SHORT_STEPS = ["Bron", "Tdarr", "Encode", "VMAF", "Controle", "Klaar"];

/** The six real steps under the lying spine, each with its state in words. */
export function ProcessSteps({ steps }: { steps: ProcessStep[] }) {
  return <ol aria-label="Stappen van de omzetting" className="pw-steps">
    {steps.map((step, index) => <li aria-current={step.state === "active" ? "step" : undefined} className={`pw-steps__step pw-steps__step--${step.state}`} key={step.label}>
      {SHORT_STEPS[index] ? <span aria-hidden="true" className="pw-steps__short">{SHORT_STEPS[index]}</span> : null}
      <span className="pw-steps__label">{step.label}</span>
      <span className="pw-steps__state">{STEP_WORDS[step.state]}</span>
    </li>)}
  </ol>;
}
