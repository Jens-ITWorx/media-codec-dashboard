import { useId } from "react";

/** Below this many samples a line would only be a slope between two readings: a quiet baseline is drawn instead. */
const MIN_SAMPLES = 4;

/**
 * The measured encode speed as a soft, smooth line with a faint glow under it (Hybride v3 hero). Decoration next to
 * the progress bar: the numbers are said in text, so it is hidden from assistive technology.
 *
 * The line is a smooth curve through the readings (each segment a cubic Bézier with its control points halfway in
 * time), drawn over the full width. Small changes are not blown up into peaks: the vertical scale spans at least a
 * quarter of the highest reading.
 */
export function Sparkline({ samples, className = "ds-spark", split = null, title }: { samples: number[]; className?: string; split?: number | null; title?: string }) {
  const id = useId().replace(/:/g, "");
  const gradient = `ds-spark-fill-${id}`;
  if (samples.length < MIN_SAMPLES) return <span aria-hidden="true" className={`${className} ${className}--empty`} />;
  const width = 240;
  const height = 36;
  const max = Math.max(...samples);
  const min = Math.min(...samples);
  const span = Math.max(max - min, max * 0.25, 1);
  const floor = max - span;
  const step = width / (samples.length - 1);
  const cut = split != null && Number.isFinite(split) ? (Math.min(100, Math.max(0, split)) / 100) * width : null;
  const points = samples.map((value, index) => [index * step, height - 6 - ((value - floor) / span) * (height - 14)] as const);
  let line = `M${points[0]![0].toFixed(1)} ${points[0]![1].toFixed(1)}`;
  for (let index = 1; index < points.length; index += 1) {
    const [x0, y0] = points[index - 1]!;
    const [x1, y1] = points[index]!;
    const mid = (x0 + x1) / 2;
    line += ` C${mid.toFixed(1)} ${y0.toFixed(1)} ${mid.toFixed(1)} ${y1.toFixed(1)} ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }
  return <svg aria-hidden="true" className={className} preserveAspectRatio="none" viewBox={`0 0 ${width} ${height}`}>
    <defs>
      <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stopColor="currentColor" stopOpacity="0.16" />
        <stop offset="1" stopColor="currentColor" stopOpacity="0" />
      </linearGradient>
    </defs>
    {title ? <title>{title}</title> : null}
    {cut == null ? <>
      <path className={`${className}__area`} d={`${line} L${width} ${height} L0 ${height} Z`} fill={`url(#${gradient})`} />
      <path className={`${className}__line`} d={line} fill="none" stroke="currentColor" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
    </> : <>
      {/* Hybride v3 Overzicht: lit up to the progress of the running conversion, quiet after it. */}
      <clipPath id={`${gradient}-done`}><rect height={height + 8} width={cut} x="0" y="-4" /></clipPath>
      <clipPath id={`${gradient}-rest`}><rect height={height + 8} width={width - cut} x={cut} y="-4" /></clipPath>
      <path className={`${className}__area`} clipPath={`url(#${gradient}-done)`} d={`${line} L${width} ${height} L0 ${height} Z`} fill={`url(#${gradient})`} />
      <path className={`${className}__line`} clipPath={`url(#${gradient}-done)`} d={line} fill="none" stroke="currentColor" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />
      <path className={`${className}__rest`} clipPath={`url(#${gradient}-rest)`} d={line} fill="none" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" />
    </>}
  </svg>;
}
