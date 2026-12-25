import type { ProcessingSample, TdarrWorkspace } from "./types";

/** Fewer readings than this make a slope, not a line. */
const MIN_READINGS = 4;

/** `minutes`: the time the readings span, so the label never claims an hour it has not seen. */
export type ProcessingLine = { values: number[]; now: number | null; source: "encoder" | "gpu"; minutes: number };

const known = (samples: ProcessingSample[], field: "encoder" | "gpu") =>
  samples.map((sample) => sample[field]).filter((value): value is number => value != null && Number.isFinite(value));

/**
 * The processing line of the hero: how hard the GPU encoder worked over the last hour, from the readings the backend
 * keeps (Hybride v3). Without encoder readings it falls back to the GPU as a whole. Readings are averaged into at most
 * `points` buckets, so the line stays smooth; absent readings are left out, never drawn as zero.
 */
export function processingLine(history: TdarrWorkspace["history"] | null | undefined, points = 48): ProcessingLine | null {
  const samples = history?.samples ?? [];
  const encoder = known(samples, "encoder");
  const source = encoder.length >= MIN_READINGS ? "encoder" : "gpu";
  const values = source === "encoder" ? encoder : known(samples, "gpu");
  if (values.length < MIN_READINGS) return null;
  const size = Math.max(1, Math.ceil(values.length / points));
  const buckets: number[] = [];
  for (let index = 0; index < values.length; index += size) {
    const bucket = values.slice(index, index + size);
    buckets.push(bucket.reduce((sum, value) => sum + value, 0) / bucket.length);
  }
  const first = Date.parse(samples[0]!.at);
  const last = Date.parse(samples.at(-1)!.at);
  const minutes = Number.isFinite(first) && Number.isFinite(last) ? Math.max(1, Math.round((last - first) / 60_000)) : 1;
  return { values: buckets.length >= MIN_READINGS ? buckets : values, now: values.at(-1) ?? null, source, minutes };
}

/** "GPU-encoder, afgelopen uur · nu 64 %": the hover text of the line. */
export function processingLineLabel(line: ProcessingLine): string {
  const what = line.source === "encoder" ? "GPU-encoder" : "GPU";
  const span = line.minutes >= 58 ? "afgelopen uur" : `afgelopen ${line.minutes} min`;
  return line.now == null ? `${what}, ${span}` : `${what}, ${span} · nu ${Math.round(line.now)} %`;
}
