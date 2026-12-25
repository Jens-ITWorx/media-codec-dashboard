import { describe, expect, it } from "vitest";
import { plainIssueDetail } from "../lib/operationalIssueText";

describe("plainIssueDetail", () => {
  it("names a GPU memory failure in words, with the step, instead of the FFmpeg log", () => {
    const log = "Adaptieve kwaliteitssteekproef: c @ 0x5561ec133fc0] PPS changed between slices. [av1_nvenc @ 0x5561eb662200] InitializeEncoder failed: out of memory (10): [vf#0:0 @ 0x5561eb641a40] Error sending frames to consumers: Cannot allocate memory";
    expect(plainIssueDetail("The Mandalorian", log)).toBe("Adaptieve kwaliteitssteekproef: de GPU-encoder had te weinig videogeheugen om te starten. Dat is meestal tijdelijk: een nieuwe poging zodra de GPU vrij is, lukt doorgaans wel.");
  });

  it("translates a refused quality retry", () => {
    expect(plainIssueDetail("DC's Legends of Tomorrow", "Kwaliteitspoging voorbereiden: Quality retry not admitted (HTTP 409)"))
      .toMatch(/^Kwaliteitspoging voorbereiden: een nieuwe kwaliteitspoging werd niet toegelaten/);
  });

  it("leaves out a detail that repeats the title and keeps an ordinary sentence", () => {
    expect(plainIssueDetail("Stil", "Stil")).toBeNull();
    expect(plainIssueDetail("Wachtrij", "Twee bestanden wachten op Tdarr.")).toBe("Twee bestanden wachten op Tdarr.");
  });

  it("points an unknown tool log to the technical reason", () => {
    expect(plainIssueDetail("X", "Stap: [hevc @ 0x55] something odd")).toBe("Stap mislukte; de foutmelding van de encoder staat bij de technische reden.");
  });
});
