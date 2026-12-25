import type { CSSProperties } from "react";

import { useFpsHistory } from "../../hooks/useFpsHistory";
import { formatBytes, formatCodec, formatEstimate } from "../../lib/formatters";
import type { RunningSpine } from "../../lib/overviewShelf";
import { processingLine, processingLineLabel } from "../../lib/processingLine";
import type { TdarrWorkspace } from "../../lib/types";
import { Sparkline } from "./Sparkline";

const NBSP = " ";
const isKnown = (bytes: number | null | undefined): bytes is number => bytes != null && Number.isFinite(bytes) && bytes > 0;

/** "HEVC → AV1 · 40,0 GB → ~20,8 GB · −48 %": what the running conversion does, in one line (Hybride v3 hero). */
export function heroCodecLine(task: RunningSpine): string {
  return task.codec ? `${formatCodec(task.codec)} → AV1` : "Naar AV1";
}

export function heroSizes(task: RunningSpine): { text: string; saving: string | null } | null {
  if (!isKnown(task.bytes)) return null;
  if (task.share == null || !Number.isFinite(task.share)) return { text: formatBytes(task.bytes), saving: null };
  const share = Math.min(1, Math.max(0, task.share));
  const saving = Math.round((1 - share) * 100);
  const estimate = formatEstimate(task.bytes, share);
  const text = estimate === "ongeveer even groot" ? `${formatBytes(task.bytes)}, ongeveer even groot` : `${formatBytes(task.bytes)} → ~${estimate}`;
  return { text, saving: saving > 0 ? `−${saving}${NBSP}%` : null };
}

/**
 * The processing line (GPU encoder over the last hour, else the measured speed) with a glow, its progress in large figures and the sizes,
 * over a glowing progress bar (Hybride v3). The line holds only the fps Tdarr reported during this visit; no remaining
 * time is shown, Tdarr does not report one that can be trusted.
 */
export function HeroMeter({ bar = true, caption = false, history, readAt, task }: { bar?: boolean; caption?: boolean; history?: TdarrWorkspace["history"] | null; readAt?: string | null; task: RunningSpine }) {
  const fps = useFpsHistory(task.key ?? task.title, task.fps, readAt);
  // The line: the GPU encoder over the last hour, as the backend kept it; else the speed read during this visit.
  const line = processingLine(history);
  const progress = task.progress != null && Number.isFinite(task.progress) ? Math.min(100, Math.max(0, task.progress)) : null;
  const sizes = heroSizes(task);
  return <div className="ds-meter" style={{ "--meter-progress": `${progress ?? 0}%` } as CSSProperties}>
    <div className="ds-meter__top">
      <Sparkline samples={line ? line.values : fps} split={caption ? progress : null} title={line ? processingLineLabel(line) : undefined} />
      {!caption && progress != null ? <strong className="ds-meter__pct">{Math.round(progress)}{NBSP}%</strong> : null}
      {!caption && sizes ? <span className="ds-meter__sizes">{sizes.text}</span> : null}
    </div>
    {bar ? <span aria-hidden="true" className={progress == null ? "ds-meter__bar ds-meter__bar--unknown" : "ds-meter__bar"}><span className="ds-meter__fill" /></span> : null}
    {/* Overzicht: the figure stands under the bar, with the phase it belongs to. */}
    {caption ? <span className="ds-meter__caption">{progress != null ? `${Math.round(progress)}${NBSP}% verwerkt · ${task.phase}` : task.phase}</span> : null}
  </div>;
}
