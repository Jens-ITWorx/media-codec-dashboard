import { describe, it, expect } from "vitest";
import { workerPhase, workerTiming } from "../lib/workerPresentation";
describe("worker phase and timing", () => {
  it("separates samples, final encode and healthchecks", () => {
    expect(workerPhase({type:"transcodegpu", stage:"Adaptive AV1 Quality (VMAF / HDR XPSNR)"})).toBe("Proefencodes en kwaliteitsvergelijking");
    expect(workerPhase({type:"transcodegpu", stage:"Execute"})).toBe("Definitieve encode");
    expect(workerPhase({type:"healthcheckgpu", stage:"Execute"})).toBe("Bestandscontrole");
    expect(workerPhase({type:"transcodegpu", stage:"Notify TV (Sonarr)"})).toBe("Bibliotheek bijwerken");
    expect(workerPhase({type:"transcodegpu", stage:"Scanning"})).toBe("Bronbestand controleren");
  });
  it("does not display placeholder ETA and still shows elapsed activity", () => {
    expect(workerTiming({eta:"Calc...",startedAt:"2026-10-11T10:00:00Z"},Date.parse("2026-10-11T10:12:00Z"))).toBe("12 min bezig");
    expect(workerTiming({eta:"NaN",startedAt:null})).toBe("Nog geen betrouwbare tijdschatting");
    expect(workerTiming({eta:"01:20:00",startedAt:null})).toBe("Resterend circa 01:20:00");
  });
});
