import { useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { formatBytes, formatCount } from "../lib/formatters";
import type { StatisticsPayload } from "../lib/types";

type Point = { day: string; value: number; readout: string };
const dateLabel = new Intl.DateTimeFormat("nl-BE", { day: "numeric", month: "short", timeZone: "UTC" });
function date(day: string) {
  return dateLabel.format(new Date(day + "T00:00:00Z"));
}

// The measurement chart: a single bar encodes one unit. Related measurements belong in the readout, never on a second, hidden scale.
function DailyChart({ points, label, metric }: { points: Point[]; label: string; metric: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [hovering, setHovering] = useState(false);
  const max = Math.max(0, ...points.map(point => point.value));
  const last = points.length - 1;
  if (last < 0) return <p>Geen daggegevens beschikbaar.</p>;
  const selected = points.findIndex(point => point.day === picked);
  const index = selected < 0 ? last : selected;
  const point = points[index]!;
  const active = focused || hovering;
  const x = (index + 0.5) * 100 / points.length;
  const y = max ? 100 - point.value * 100 / max : 100;

  function move(event: MouseEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const next = width ? Math.floor((event.clientX - left) * points.length / width) : 0;
    setHovering(true);
    setPicked(points[Math.max(0, Math.min(last, next))]!.day);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    const next: Record<string, number> = {
      ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1,
      PageDown: index - 7, PageUp: index + 7, Home: 0, End: last,
    };
    const position = next[event.key];
    if (position === undefined) return;
    event.preventDefault();
    setPicked(points[Math.max(0, Math.min(last, position))]!.day);
  }

  return <div className="stats-chart">
    <div className="stats-chart__head" aria-hidden="true">
      <span>{max > 0 ? formatCount(max) : null}</span>
      <span>{active ? point.readout : metric}</span>
    </div>
    <div aria-label={metric} aria-valuemax={points.length} aria-valuemin={1}
      aria-valuenow={index + 1} aria-valuetext={point.readout} className="stats-chart__cursor"
      onBlur={() => setFocused(false)} onFocus={() => setFocused(true)} onKeyDown={navigate}
      onMouseLeave={() => setHovering(false)} onMouseMove={move} onClick={move}
      role="slider" tabIndex={0}>
      <div aria-hidden="true" className="stats-vmaf-chart">
        {points.map(({ day, value }, i) => {
          const height = max ? 100 * value / max : 0;
          return <svg key={day} viewBox="0 0 100 100" preserveAspectRatio="none" data-picked={active && i === index}>
            {height > 0
              ? <rect height={height} width="58" x="21" y={100 - height} style={{ "--order": i } as CSSProperties} />
              : <path className="stats-zero" d="M32 100 H68" vectorEffect="non-scaling-stroke" />}
          </svg>;
        })}
      </div>
      {active ? <div aria-hidden="true" className="stats-chart__cross" style={{ "--cross-x": x + "%", "--cross-y": y + "%" } as CSSProperties} /> : null}
    </div>
    <div aria-hidden="true" className="stats-chart__axis">
      <span>{date(points[0]!.day)}</span>
      {last >= 6 ? <span>{date(points[Math.floor(last / 2)]!.day)}</span> : null}
      {last > 0 ? <span>{date(points[last]!.day)}</span> : null}
    </div>
    <ul className="sr-only" aria-label={label}>{points.map(item => <li key={item.day}>{item.readout}</li>)}</ul>
  </div>;
}

/** The keys that move between the days, as offsets; Home and End go to the first and the last day. */
const DAY_KEYS: Record<string, number> = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -7, PageUp: 7 };

/**
 * Freed space per day: every day is a button with its date and its gain, one stop in the tab order (the arrow keys
 * walk the days). A day without any outcome was not measured and says so; it is never "0 B". The chosen day is read
 * out under the bars.
 */
export function SavingsChart({ days }: { days: StatisticsPayload["trend"] }) {
  const [picked, setPicked] = useState<string | null>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const last = days.length - 1;
  if (last < 0) return <p>Geen daggegevens beschikbaar.</p>;
  const max = Math.max(0, ...days.map((day) => day.savedBytes));
  const chosen = days.findIndex((day) => day.day === picked);
  const index = chosen < 0 ? last : chosen;
  const gain = (day: StatisticsPayload["trend"][number]) => day.runs === 0 ? "geen meting" : formatBytes(Math.max(0, day.savedBytes));
  const shown = days[index]!;
  const readout = shown.runs === 0
    ? `${date(shown.day)} · geen meting`
    : [
      date(shown.day), formatBytes(Math.max(0, shown.savedBytes)), formatCount(shown.completed) + " afgerond",
      shown.retained == null ? null : formatCount(shown.retained) + " behouden",
      formatCount(shown.failed) + " mislukt", formatCount(shown.runs) + " pogingen",
    ].filter(Boolean).join(" · ");

  function choose(next: number) {
    const target = Math.max(0, Math.min(last, next));
    setPicked(days[target]!.day);
    buttons.current[target]?.focus();
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const next = event.key === "Home" ? 0 : event.key === "End" ? last : DAY_KEYS[event.key] === undefined ? null : index + DAY_KEYS[event.key]!;
    if (next === null) return;
    event.preventDefault();
    choose(next);
  }

  return <div className="stats-chart stats-chart--days">
    <div aria-label="Vrijgekomen per dag" className="stats-trend" role="group">
      {days.map((day, i) => {
        const height = day.runs === 0 || max === 0 ? 0 : 100 * Math.max(0, day.savedBytes) / max;
        return <button aria-label={`${date(day.day)}: ${day.runs === 0 ? gain(day) : `${gain(day)} vrijgekomen`}`} aria-pressed={chosen === i}
          className={day.runs === 0 ? "stats-day stats-day--unmeasured" : "stats-day"} key={day.day} onClick={() => choose(i)} onKeyDown={navigate}
          ref={(element) => { buttons.current[i] = element; }} style={{ "--v": `${height}%` } as CSSProperties} tabIndex={i === index ? 0 : -1} type="button" />;
      })}
    </div>
    <div className="stats-chart__axis">
      <span aria-hidden="true">{date(days[0]!.day)}</span>
      <b aria-live="polite">{readout}</b>
      <span aria-hidden="true">{last > 0 ? date(days[last]!.day) : null}</span>
    </div>
  </div>;
}

export function MeasurementChart({ days }: { days: StatisticsPayload["vmafTrend"] }) {
  const points = days.map(({ day, measured, averageScore, minimumScore, failed }) => ({
    day, value: measured,
    readout: [
      date(day), formatCount(measured) + " metingen", "VMAF " + (averageScore?.toLocaleString("nl-BE") ?? "—"),
      "minimum " + (minimumScore?.toLocaleString("nl-BE") ?? "—"), formatCount(failed) + " mislukt",
    ].join(" · "),
  }));
  return <DailyChart points={points} label="VMAF-metingen per dag" metric="Metingen per dag" />;
}
