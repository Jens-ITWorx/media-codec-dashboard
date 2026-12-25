import { describe, expect, it } from "vitest";

import { processingLine, processingLineLabel } from "../lib/processingLine";

const at = (minute: number) => new Date(Date.parse("2026-12-19T10:00:00Z") + minute * 60_000).toISOString();

describe("processing line", () => {
  it("draws nothing from fewer than four readings, and leaves absent readings out", () => {
    expect(processingLine(undefined)).toBeNull();
    expect(processingLine({ windowMinutes: 60, samples: [0, 1, 2].map((minute) => ({ at: at(minute), encoder: 10, gpu: 10, fps: null, active: 1 })) })).toBeNull();
    const line = processingLine({ windowMinutes: 60, samples: [0, 1, 2, 3, 4].map((minute) => ({ at: at(minute), encoder: minute === 2 ? null : minute * 10, gpu: 5, fps: null, active: 1 })) });
    expect(line).toEqual({ values: [0, 10, 30, 40], now: 40, source: "encoder", minutes: 4 });
    expect(processingLineLabel(line!)).toBe("GPU-encoder, afgelopen 4 min · nu 40 %");
  });

  it("falls back to the GPU as a whole and averages an hour into at most the asked points", () => {
    const samples = Array.from({ length: 240 }, (_, index) => ({ at: at(index / 4), encoder: null, gpu: index % 2 ? 60 : 40, fps: null, active: 1 }));
    const line = processingLine({ windowMinutes: 60, samples }, 48)!;
    expect(line.source).toBe("gpu");
    expect(line.values).toHaveLength(48);
    expect(line.values.every((value) => value > 40 && value < 60)).toBe(true);
    expect(processingLineLabel(line)).toBe("GPU, afgelopen uur · nu 60 %");
  });
});
