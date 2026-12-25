import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { getLedgerExplanation, getLedgerSaving, ledgerFailureSummary, ledgerRowLines, ledgerRowReason, sharedLedgerReasons, groupLedgerByDay, ledgerDayHeading, ledgerDayKey, LEDGER_OUTCOME_LABELS, LEDGER_UNKNOWN_DAY } from "../lib/ledgerRegiePresentation";
import { formatCodec } from "../lib/formatters";
import type { LedgerItem } from "../lib/types";

declare const process: { env: Record<string, string | undefined> };

const item = (overrides: Partial<LedgerItem> = {}): LedgerItem => ({
  mediaId: 1, title: "Film", secondaryTitle: null, path: "/movies/film.mkv", currentCodec: "av1", sizeBytes: 1000,
  origin: "converted", outcome: "converted", sourceCodec: "h264", outputCodec: "av1", sourceSizeBytes: 4000, outputSizeBytes: 1000,
  savingPercent: 75, completedAt: "2026-11-11T10:00:00.000Z", reason: "Door dit platform omgezet naar AV1.", ...overrides,
});

describe("ledger day grouping in the local calendar", () => {
  it("uses the same day as the period filter for any local time", () => {
    // Local constructors: holds in every time zone the suite runs in.
    expect(ledgerDayKey(new Date(2026, 10, 11, 23, 59, 59).toISOString())).toBe("2026-11-11");
    expect(ledgerDayKey(new Date(2026, 10, 12, 0, 0, 0).toISOString())).toBe("2026-11-12");
    expect(ledgerDayKey(null)).toBeNull();
    expect(ledgerDayKey("geen datum")).toBeNull();
  });

  describe("around midnight in Europe/Brussels", () => {
    const previous = process.env.TZ;
    beforeAll(() => { process.env.TZ = "Europe/Brussels"; });
    afterAll(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });

    it.each([
      // Winter time (UTC+1): 22:59:59Z is 23:59:59 local, 23:00Z is the next local day.
      ["2026-11-11T22:59:59.000Z", "2026-11-11"],
      ["2026-11-11T23:00:00.000Z", "2026-11-12"],
      // Summer time (UTC+2).
      ["2026-07-01T21:59:59.000Z", "2026-07-01"],
      ["2026-07-01T22:00:00.000Z", "2026-07-02"],
      // 29 March 2026: the clock jumps from 02:00 to 03:00; the day starts at 23:00Z and lasts 23 hours.
      ["2026-03-28T22:59:59.000Z", "2026-03-28"],
      ["2026-03-28T23:00:00.000Z", "2026-03-29"],
      ["2026-03-29T01:30:00.000Z", "2026-03-29"],
      ["2026-03-29T21:59:59.000Z", "2026-03-29"],
      ["2026-03-29T22:00:00.000Z", "2026-03-30"],
      // 25 October 2026: 02:00–03:00 happens twice; the day starts at 22:00Z and lasts 25 hours.
      ["2026-10-24T21:59:59.000Z", "2026-10-24"],
      ["2026-10-24T22:00:00.000Z", "2026-10-25"],
      ["2026-10-25T00:30:00.000Z", "2026-10-25"],
      ["2026-10-25T01:30:00.000Z", "2026-10-25"],
      ["2026-10-25T22:59:59.000Z", "2026-10-25"],
      ["2026-10-25T23:00:00.000Z", "2026-10-26"],
    ])("puts %s on %s", (instant, day) => {
      expect(new Date("2026-11-11T23:00:00.000Z").getHours()).toBe(0);
      expect(ledgerDayKey(instant)).toBe(day);
    });

    it("names the day in words, with the year only when it is not the current one", () => {
      const now = new Date("2026-11-12T12:00:00.000Z");
      expect(ledgerDayHeading("2026-11-12", now)).toBe("Donderdag 12 november");
      expect(ledgerDayHeading("2026-10-25", now)).toBe("Zondag 25 oktober");
      expect(ledgerDayHeading("2025-12-31", now)).toBe("Woensdag 31 december 2025");
    });

    it("groups consecutive rows per day and keeps unknown completion times in a final group", () => {
      const rows = [
        item({ mediaId: 1, completedAt: null, outcome: "processing" }),
        item({ mediaId: 2, completedAt: "2026-11-11T23:00:00.000Z" }),
        item({ mediaId: 3, completedAt: "2026-11-11T22:59:59.000Z" }),
        item({ mediaId: 4, completedAt: "2026-11-11T08:00:00.000Z" }),
        item({ mediaId: 5, completedAt: "onleesbaar" }),
      ];
      const groups = groupLedgerByDay(rows, true, new Date("2026-11-12T12:00:00.000Z"));
      expect(groups.map((group) => [group.key, group.title, group.rows.map((row) => row.mediaId)])).toEqual([
        ["2026-11-12", "Donderdag 12 november", [2]],
        ["2026-11-11", "Woensdag 11 november", [3, 4]],
        [LEDGER_UNKNOWN_DAY, "Nog niet afgerond", [1, 5]],
      ]);
    });
  });

  it("keeps the server order in one untitled group when the list is not sorted by completion", () => {
    const rows = [item({ mediaId: 1, completedAt: "2026-11-11T08:00:00.000Z" }), item({ mediaId: 2, completedAt: null }), item({ mediaId: 3, completedAt: "2026-11-11T09:00:00.000Z" })];
    const groups = groupLedgerByDay(rows, false);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.title).toBeUndefined();
    expect(groups[0]!.rows.map((row) => row.mediaId)).toEqual([1, 2, 3]);
  });

  it("returns no groups for an empty page", () => {
    expect(groupLedgerByDay([], true)).toEqual([]);
  });
});

describe("ledger row explanation", () => {
  it("keeps the existing outcome words", () => {
    expect(LEDGER_OUTCOME_LABELS).toEqual({ converted: "Omgezet", retained: "Bewust behouden", failed: "Mislukt", processing: "In verwerking", "not-submitted": "Nog niet aangeboden" });
  });

  it("states the codec change for a conversion and never invents an output codec", () => {
    expect(getLedgerExplanation(item())).toEqual({ lead: "H.264 → AV1", detail: null });
    expect(getLedgerExplanation(item({ outputCodec: null })).lead).toBe("H.264 → niet vastgelegd");
    // No recorded source codec: say so in words; a lone dash as the only line of a row says nothing.
    expect(getLedgerExplanation(item({ sourceCodec: null }))).toEqual({ lead: "Codecroute niet vastgelegd", detail: null });
    // Without a recorded codec the reason itself leads; a lone dash above the reason says nothing.
    expect(getLedgerExplanation(item({ sourceCodec: null, outcome: "retained", reason: "Bewust behouden (no-quality-size-gain): detail" })).lead).not.toBe("—");
    expect(getLedgerExplanation(item({ sourceCodec: null, outcome: "retained", reason: "Bewust behouden (no-quality-size-gain): detail" })).detail).toBeNull();
  });

  it("says in plain words why a file was kept, and falls back to the recorded reason", () => {
    const kept = item({ outcome: "retained", outputCodec: null, reason: "Bewust behouden (quality-size-tradeoff): VMAF 93,1 onder de grens bij 82% van de bron." });
    expect(getLedgerExplanation(kept)).toEqual({ lead: "H.264 · behouden", detail: "Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren" });
    expect(getLedgerExplanation(item({ outcome: "retained", reason: "Bewust behouden (eigen-code): Handmatig besluit." })).detail).toBe("Handmatig besluit.");
    expect(getLedgerExplanation(item({ outcome: "retained", reason: "Bewust behouden (onbekend)." })).detail).toBe("Reden niet vastgelegd");
    // A code without plain wording and without text was still recorded: show it rather than deny it.
    expect(getLedgerExplanation(item({ outcome: "retained", reason: "Bewust behouden (nieuwe-code)." })).detail).toBe("Reden: nieuwe-code");
    expect(getLedgerExplanation(item({ outcome: "retained", sourceCodec: null, reason: "Bewust behouden (nieuwe-code)." }))).toEqual({ lead: "Reden: nieuwe-code", detail: null });
    expect(getLedgerExplanation(item({ outcome: "retained", reason: "Vrije tekst van de server." })).detail).toBe("Vrije tekst van de server.");
  });

  it("puts the failure reason in the row itself", () => {
    const failed = item({ outcome: "failed", origin: "not-converted", reason: "Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten" });
    expect(getLedgerExplanation(failed)).toEqual({ lead: "Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten", detail: null });
  });

  it("keeps the forensic reason of a file that was never offered out of the row", () => {
    expect(getLedgerExplanation(item({ outcome: "not-submitted", origin: "native-av1", reason: "Was al AV1 bij binnenkomst; nooit door dit platform omgezet." }))).toEqual({ lead: "Was al AV1", detail: null });
    // The source codec the former row showed is back beside the origin; an unknown codec adds nothing.
    expect(getLedgerExplanation(item({ outcome: "not-submitted", origin: "not-converted", reason: "Nog niet beoordeeld." }))).toEqual({ lead: "Niet omgezet · H.264", detail: null });
    expect(getLedgerExplanation(item({ outcome: "not-submitted", origin: "not-converted", sourceCodec: "hevc", reason: "Nog niet beoordeeld." })).lead).toBe(`Niet omgezet · ${formatCodec("hevc")}`);
    expect(getLedgerExplanation(item({ outcome: "not-submitted", origin: "not-converted", sourceCodec: null, reason: "Nog niet beoordeeld." })).lead).toBe("Niet omgezet");
    // "Was al AV1" already names the codec.
    expect(getLedgerExplanation(item({ outcome: "not-submitted", origin: "native-av1", sourceCodec: "av1", reason: "Was al AV1." })).lead).toBe("Was al AV1");
    expect(getLedgerExplanation(item({ outcome: "processing", reason: "Wordt op dit moment door Tdarr verwerkt." })).lead).toBe("Wordt op dit moment door Tdarr verwerkt.");
  });
});

describe("ledger saving", () => {
  it("shows a saving only for a verified conversion", () => {
    expect(getLedgerSaving(item())).toEqual({ known: true, text: "3 KB · 75%" });
    expect(getLedgerSaving(item({ savingPercent: null }))).toEqual({ known: true, text: "3 KB" });
    expect(getLedgerSaving(item({ sourceSizeBytes: null, outputSizeBytes: null }))).toEqual({ known: true, text: "75%" });
  });

  it("is a dash with its meaning in words when nothing was measured, never zero", () => {
    expect(getLedgerSaving(item({ sourceSizeBytes: null, outputSizeBytes: null, savingPercent: null }))).toEqual({ known: false, text: "Niet gemeten" });
  });

  it("does not present a rejected candidate or a kept source as a saving", () => {
    expect(getLedgerSaving(item({ outcome: "failed" }))).toEqual({ known: false, text: "Geen gerealiseerde winst" });
    expect(getLedgerSaving(item({ outcome: "retained" }))).toEqual({ known: true, text: "Geen omzetting" });
    expect(getLedgerSaving(item({ outcome: "not-submitted" })).text).toBe("Geen gerealiseerde winst");
  });
});

describe("shared ledger reasons (Afwerking slice 3)", () => {
  const tradeoff = "Bewust behouden (quality-size-tradeoff): VMAF 93,1 bij 82% van de bron.";
  const standard = "Kwaliteit en bestandsgrootte konden niet tegelijk verbeteren";
  const kept = (mediaId: number, reason = tradeoff) => item({ mediaId, outcome: "retained", origin: "not-converted", outputCodec: null, outputSizeBytes: null, savingPercent: null, reason });
  const failed = (mediaId: number, reason: string) => item({ mediaId, outcome: "failed", origin: "not-converted", reason });

  it("names the reason a kept or running row adds to its outcome; none for other outcomes", () => {
    expect(ledgerRowReason(kept(1))).toBe(standard);
    expect(ledgerRowReason(item({ outcome: "processing", reason: "Wacht op Tdarr" }))).toBe("Wacht op Tdarr");
    expect(ledgerRowReason(item())).toBeNull();
    expect(ledgerRowReason(failed(2, "Encoder kon niet starten"))).toBeNull();
  });

  it("finds the reason that several rows with the same outcome share, with its count on this page", () => {
    const rows = [kept(1), kept(2), kept(3), kept(4, "Bewust behouden (onbekend)"), item({ mediaId: 5 })];
    expect(sharedLedgerReasons(rows)).toEqual([{ count: 3, outcome: "retained", reason: standard, total: 5 }]);
  });

  it("never moves a failure reason out of its row, also when two failures share it", () => {
    expect(sharedLedgerReasons([failed(1, "Encoder kon niet starten"), failed(2, "Encoder kon niet starten")])).toEqual([]);
  });

  it("needs at least two rows before a reason is said once", () => {
    expect(sharedLedgerReasons([kept(1), item({ mediaId: 2 })])).toEqual([]);
  });

  it("leaves the shared reason out of a row and keeps every other line", () => {
    expect(ledgerRowLines(kept(1), standard)).toEqual(["H.264 · behouden"]);
    expect(ledgerRowLines(kept(1), null)).toEqual(["H.264 · behouden", standard]);
    expect(ledgerRowLines(kept(1, "Bewust behouden (onbekend)"), standard)).toEqual(["H.264 · behouden", "Reden niet vastgelegd"]);
    // Without a codec the reason led the row; when it is shared the row has no line of its own.
    expect(ledgerRowLines({ ...kept(1), sourceCodec: null }, standard)).toEqual([]);
    expect(ledgerRowLines(failed(2, "Encoder kon niet starten"), "Encoder kon niet starten")).toEqual(["Encoder kon niet starten"]);
  });
});

describe("ledgerFailureSummary (Afwerking slice 3 review)", () => {
  it("names a failed quality threshold in words, with the measured score rounded", () => {
    expect(ledgerFailureSummary("Mislukt (quality-threshold-failed) in fase Post-encode kwaliteitsvergelijking: VMAF 94.809 < 95; proefmeting=96.201; eindmeting=94.809; verschil=-1.392")).toBe("VMAF 94,8 onder de grens van 95");
  });
  it("shows the first clause of any other recorded detail", () => {
    expect(ledgerFailureSummary("Mislukt (encode-command-failed) in fase encode: Encoder kon niet starten")).toBe("Encoder kon niet starten");
    expect(ledgerFailureSummary("Mislukt (copy-failed) in fase kopiëren: Doelmap vol; vrij=0; nodig=4 GB")).toBe("Doelmap vol");
  });
  it("names the phase instead of a tool log that spans several lines", () => {
    expect(ledgerFailureSummary("Mislukt (quality-sample-failed) in fase Adaptieve kwaliteitssteekproef: pter #1:2: start 75.027000, end 420.206000\n      Metadata:\n        title : 00:08:48.027")).toBe("Mislukt in fase Adaptieve kwaliteitssteekproef");
  });
  it("names the phase when there is no detail, and the code when there is neither", () => {
    expect(ledgerFailureSummary("Mislukt (worker-lost) in fase transcode.")).toBe("Mislukt in fase transcode");
    expect(ledgerFailureSummary("Mislukt (worker-lost).")).toBe("Mislukt: worker-lost");
  });
  it("names a known English backend error in Dutch; the raw text stays in the dossier", () => {
    expect(ledgerFailureSummary("Quality retry not admitted (HTTP 409)")).toBe("Nieuwe kwaliteitspoging niet toegelaten");
    expect(ledgerFailureSummary("Mislukt (quality-retry-failed) in fase Kwaliteitspoging: Quality retry not admitted (HTTP 409); bron=x")).toBe("Nieuwe kwaliteitspoging niet toegelaten");
  });
  it("keeps a plain sentence and cuts a long one off with an ellipsis", () => {
    expect(ledgerFailureSummary("De encode werd afgekeurd door de objectieve kwaliteitscontrole.")).toBe("De encode werd afgekeurd door de objectieve kwaliteitscontrole.");
    const long = `Mislukt (x) in fase y: ${"woord ".repeat(40)}`;
    const summary = ledgerFailureSummary(long);
    expect(summary.length).toBeLessThanOrEqual(81);
    expect(summary.endsWith("…")).toBe(true);
  });
});
