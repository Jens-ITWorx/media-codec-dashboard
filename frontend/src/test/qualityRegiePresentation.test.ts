import { describe, expect, it } from "vitest";

import { collectionDecisionTags, decisionFilter, decisionSplit, deepMeasuredSummary, groupDecisionTags, dossierSource, dossierVerdict, getCollectionGroups, qualityPathSteps, verdictTone } from "../lib/qualityRegiePresentation";
import type { QualityAuditItem, QualityCollection, QualityReportFilters } from "../lib/types";

type PathInput = Parameters<typeof qualityPathSteps>[0];

const base: PathInput = {
  codecDisposition: { code: "ready-for-av1", label: "Klaar voor AV1-analyse", summary: "", tone: "ready" },
  decision: { code: "ready-for-av1", label: "Klaar voor automatische Tdarr-analyse", summary: "", nextAction: "", tone: "ready" },
  library: { mediaId: 1, posterUrl: null, sourceUpgrade: null } as QualityAuditItem["library"],
  probeError: "",
  sourceDisposition: { code: "accepted", label: "Bron aanvaard", summary: "", tone: "calm" },
};

const states = (item: PathInput) => qualityPathSteps(item)?.map((step) => `${step.label}:${step.state}`);

describe("qualityPathSteps", () => {
  it("shows the whole path for a file that is ready, with nothing marked as running", () => {
    expect(states(base)).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done", "Omzetten:todo", "Geverifieerd:todo"]);
    expect(qualityPathSteps(base)?.[2]?.detail).toBe("Klaar voor automatische Tdarr-analyse");
  });

  it("stops at the decision for a source that must be replaced and names that decision", () => {
    const blocked: PathInput = { ...base, codecDisposition: { code: "blocked", label: "Codecactie geblokkeerd", summary: "", tone: "review" }, decision: { code: "replace-source", label: "Bron vervangen", summary: "", nextAction: "", tone: "danger" }, sourceDisposition: { code: "replace-required", label: "Bron eerst vervangen", summary: "", tone: "danger" } };
    // A stopped file never shows conversion steps as still to do: they are not reachable from here.
    expect(states(blocked)).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:stopped"]);
    expect(qualityPathSteps(blocked)?.[2]?.detail).toBe("Bron vervangen");
  });

  it("gives no path when the scan could not judge the source", () => {
    const invalid = { ...base.sourceDisposition, code: "invalid" as const };
    expect(qualityPathSteps({ ...base, sourceDisposition: invalid })).toBeNull();
    expect(qualityPathSteps({ ...base, codecDisposition: { ...base.codecDisposition, code: "blocked" }, sourceDisposition: invalid })).toBeNull();
    expect(qualityPathSteps({ ...base, codecDisposition: { ...base.codecDisposition, code: "already-av1" }, sourceDisposition: invalid })).toBeNull();
  });

  it("gives no path when the decision is stopped while the codec state still says ready", () => {
    expect(qualityPathSteps({ ...base, sourceDisposition: { ...base.sourceDisposition, code: "replace-required" } })).toBeNull();
    expect(qualityPathSteps({ ...base, decision: { ...base.decision, code: "manual-review" } })).toBeNull();
  });

  it("stops at the decision for a manual review", () => {
    const review: PathInput = { ...base, decision: { code: "manual-review", label: "Handmatig controleren", summary: "", nextAction: "", tone: "review" }, codecDisposition: { code: "blocked", label: "Geblokkeerd", summary: "", tone: "review" } };
    expect(states(review)).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:stopped"]);
  });

  it("marks a running conversion and a pending verification as the current step", () => {
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "processing" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done", "Omzetten:current", "Geverifieerd:todo"]);
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "verification-pending" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done", "Omzetten:done", "Geverifieerd:current"]);
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "verified" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done", "Omzetten:done", "Geverifieerd:done"]);
  });

  it("leaves out conversion steps the platform never took for existing AV1 and retained files", () => {
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "already-av1" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done"]);
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "preserved" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:done"]);
    expect(states({ ...base, codecDisposition: { ...base.codecDisposition, code: "already-av1" }, sourceDisposition: { ...base.sourceDisposition, code: "replace-required" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:stopped"]);
  });

  it("stops at the decision for a proven Dolby Vision-only file, whatever the older decision says", () => {
    const proven: PathInput = { ...base, codecDisposition: { ...base.codecDisposition, code: "blocked" }, playbackCompatibility: { status: "dolby-vision-only", label: "Vervangen wegens afspelen", summary: "", profile: 5, compatibilityId: 0, baseLayerPresent: 0 } };
    expect(states(proven)).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:stopped"]);
    expect(qualityPathSteps(proven)?.[2]?.detail).toBe("Dolby Vision zonder HDR10-fallback");
    // The codec state still says ready: the bar would contradict the scan, so there is none.
    expect(qualityPathSteps({ ...proven, codecDisposition: base.codecDisposition })).toBeNull();
    expect(states({ ...proven, codecDisposition: { ...base.codecDisposition, code: "already-av1" } })).toEqual(["Geïmporteerd:done", "Gecontroleerd:done", "Besluit:stopped"]);
  });

  it("does not claim an import without a library link", () => {
    expect(states({ ...base, library: undefined })).toEqual(["Gecontroleerd:done", "Besluit:done", "Omzetten:todo", "Geverifieerd:todo"]);
  });

  it("gives no path rather than a guess after an analysis error or a contradictory state", () => {
    expect(qualityPathSteps({ ...base, probeError: "ffprobe failed" })).toBeNull();
    expect(qualityPathSteps({ ...base, codecDisposition: { ...base.codecDisposition, code: "processing" }, sourceDisposition: { ...base.sourceDisposition, code: "replace-required" } })).toBeNull();
    expect(qualityPathSteps({ ...base, codecDisposition: { ...base.codecDisposition, code: "mystery" as unknown as "verified" } })).toBeNull();
  });
});

describe("dossier and list presentation", () => {
  it("maps the decision tone to the edge of the verdict and a proven playback problem to red", () => {
    expect(verdictTone("danger", false)).toBe("danger");
    expect(verdictTone("warning", false)).toBe("warning");
    expect(verdictTone("review", false)).toBe("warning");
    expect(verdictTone("verified", false)).toBe("ok");
    expect(verdictTone("calm", false)).toBe("neutral");
    expect(verdictTone("calm", true)).toBe("danger");
  });

  it("names Sonarr or Radarr only for a linked series or film", () => {
    const library = { mediaId: 1, posterUrl: null, sourceUpgrade: null };
    expect(dossierSource({ collectionKind: "series-season", library })).toBe("Sonarr");
    expect(dossierSource({ collectionKind: "movie", library })).toBe("Radarr");
    expect(dossierSource({ collectionKind: "folder", library })).toBeNull();
    expect(dossierSource({ collectionKind: "movie", library: undefined })).toBeNull();
  });

  it("gives the main decisions of a title as tags that know what they filter on", () => {
    const decisions: QualityCollection["decisions"] = [
      { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", tone: "warning", count: 2 },
      { code: "replace-source", label: "Bron vervangen", tone: "danger", count: 3 },
      { code: "retained", label: "Optimaal behouden", tone: "calm", count: 1 },
    ];
    expect(collectionDecisionTags({ decisions })).toEqual([
      { code: "replace-source", key: "replace-source|Bron vervangen", label: "Bron vervangen", text: "Bron vervangen · 3", tone: "danger" },
      { code: "source-upgrade-optional", key: "source-upgrade-optional|Bronupgrade aanbevolen", label: "Bronupgrade aanbevolen", text: "Bronupgrade aanbevolen · 2", tone: "warning" },
    ]);
    expect(collectionDecisionTags({ decisions: decisions.slice(1, 2) })).toEqual([
      { code: "replace-source", key: "replace-source|Bron vervangen", label: "Bron vervangen", text: "Bron vervangen", tone: "danger" },
    ]);
    expect(collectionDecisionTags({ decisions: [] })).toEqual([]);
  });

  it("adds up the decisions of a shelf's titles per label, so a Dolby Vision reason stays its own tag", () => {
    const title = (decisions: QualityCollection["decisions"]) => ({ decisions }) as QualityCollection;
    const tags = groupDecisionTags([
      title([{ code: "replace-source", label: "Bron vervangen verplicht", tone: "danger", count: 4 }]),
      title([{ code: "replace-source", label: "Vervangen: Dolby Vision zonder HDR10", tone: "danger", count: 1 }, { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", tone: "warning", count: 2 }]),
      title([{ code: "replace-source", label: "Bron vervangen verplicht", tone: "danger", count: 3 }]),
    ]);
    expect(tags.map((tag) => tag.text)).toEqual(["Bron vervangen verplicht · 7", "Bronupgrade aanbevolen · 2", "Vervangen: Dolby Vision zonder HDR10 · 1"]);
    expect(new Set(tags.map((tag) => tag.key)).size).toBe(3);
  });

  it("splits the open decisions into what the operator decides, only when the parts add up to the count", () => {
    const decisions = { "replace-source": 4665, "source-upgrade-optional": 1909, "manual-review": 364, "av1-present": 22491, "ready-for-av1": 3 };
    expect(decisionSplit(decisions, 6938)).toEqual([
      { code: "replace-source", count: 4665, text: "bron vervangen" },
      { code: "source-upgrade-optional", count: 1909, text: "upgrade aanbevolen" },
      { code: "manual-review", count: 364, text: "handmatig controleren" },
    ]);
    // A part that is zero is left out; a split that does not add up (counts from different moments) is not shown.
    expect(decisionSplit({ ...decisions, "manual-review": 0 }, 6574).map((part) => part.code)).toEqual(["replace-source", "source-upgrade-optional"]);
    expect(decisionSplit(decisions, 8437)).toEqual([]);
    expect(decisionSplit(undefined, 6938)).toEqual([]);
    expect(decisionSplit(decisions, null)).toEqual([]);
  });

  it("filters on a tag: a Dolby Vision reason on its proven reason over all files, any other on its decision", () => {
    const filters = { workflow: "all", decision: "all", sourceReason: "all", collection: "abc", codec: "hevc" } as unknown as QualityReportFilters;
    expect(decisionFilter(filters, { code: "replace-source", label: "Vervangen: Dolby Vision zonder HDR10" })).toEqual({
      filters: { ...filters, workflow: "all", decision: "all", sourceReason: "playback-dolby-vision-only", collection: null }, mode: "all",
    });
    expect(decisionFilter(filters, { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen" })).toEqual({
      filters: { ...filters, workflow: "replace", decision: "source-upgrade-optional", sourceReason: "all", collection: null, codec: "all" }, mode: "collections",
    });
    // A weak AV1 file is a replacement of an AV1 file: the filter adds the codec, so it shows what the tag says.
    expect(decisionFilter({ ...filters, codec: "all" }, { code: "replace-source", label: "Betere AV1-versie zoeken" })).toEqual({
      filters: { ...filters, workflow: "replace", decision: "replace-source", sourceReason: "all", collection: null, codec: "av1" }, mode: "collections",
    });
  });

  it("takes each group's titles and files from the server's totals, so a heading never counts only one page", () => {
    const title = (id: string, total: number) => ({ id, total, decisions: [{ code: "replace-source", label: "x", tone: "danger", count: total }] }) as unknown as QualityCollection;
    const [group] = getCollectionGroups([title("a", 2), title("b", 3)], "all", { "source-required": { titles: 180, files: 1540 } });
    expect(group).toMatchObject({ titles: 180, files: 1540 });
    expect(group!.collections).toHaveLength(2);
    // Without totals, or with totals that are behind the loaded titles, the loaded titles count.
    expect(getCollectionGroups([title("a", 2), title("b", 3)], "all")[0]).toMatchObject({ titles: 2, files: 5 });
    expect(getCollectionGroups([title("a", 2), title("b", 3)], "all", { "source-required": { titles: 1, files: 2 } })[0]).toMatchObject({ titles: 2, files: 5 });
  });

  it("groups titles by the existing urgency order and keeps the blocking sentence", () => {
    const collection = (id: string, code: QualityCollection["decisions"][number]["code"], total: number) => ({ id, total, decisions: [{ code, label: code, tone: "calm" as const, count: total }] }) as unknown as QualityCollection;
    const groups = getCollectionGroups([collection("a", "source-upgrade-optional", 24), collection("b", "replace-source", 1), collection("c", "replace-source", 2)], "all");
    expect(groups.map((group) => group.label)).toEqual(["Bronactie vereist", "Aanbevolen verbetering"]);
    expect(groups[0]!.collections.map((item) => item.id)).toEqual(["b", "c"]);
    expect(groups[0]!.files).toBe(3);
    expect(groups[0]!.explanation).toBe("De scan blokkeert verwerking op basis van de getoonde bronreden; een risicoscore alleen bewijst geen afspeelfout.");
    expect(getCollectionGroups([collection("a", "retained", 1)], "dolby-vision-only").map((group) => group.label)).toEqual(["Bewezen afspeelprobleem"]);
  });
});

describe("deepMeasuredSummary (Afwerking slice 3)", () => {
  const title = (deepAnalyzed: number, total: number) => ({ deepAnalyzed, total });
  it("says none when no title has a deep-measured file, so the rows need no count", () => {
    expect(deepMeasuredSummary([title(0, 1), title(0, 8)])).toBe("none");
  });
  it("says all when every file of every title was deep-measured", () => {
    expect(deepMeasuredSummary([title(1, 1), title(8, 8)])).toBe("all");
  });
  it("says mixed when the counts differ, so each row keeps its own count", () => {
    expect(deepMeasuredSummary([title(0, 1), title(3, 8)])).toBe("mixed");
    expect(deepMeasuredSummary([])).toBe("mixed");
  });
});

describe("dossierVerdict (kort dossier)", () => {
  type VerdictInput = Parameters<typeof dossierVerdict>[0];
  const av1: VerdictInput = {
    codecDisposition: { code: "already-av1", label: "AV1 aanwezig", summary: "Geen codecconversie nodig.", tone: "calm" },
    decision: { code: "replace-source", label: "Betere AV1-versie zoeken", summary: "Dit bestand is al AV1 en wordt niet opnieuw geconverteerd. De bronanalyse signaleert wel dat deze specifieke AV1-versie waarschijnlijk te zwak of te sterk gecomprimeerd is.", nextAction: "Behoud dit bestand en zoek een aantoonbaar betere bron voor een nieuwe AV1-versie", tone: "danger" },
    playbackCompatibility: undefined,
    sourceDisposition: { code: "replace-required", label: "AV1-versie vanuit betere bron nodig", summary: "Geen codecconversie nodig.", tone: "danger", reasonCode: "source-risk-60-plus", reasonLabel: "Bronrisico 100/100 overschrijdt de vervangingsgrens 60" },
  };

  it("says an existing AV1 verdict once: title, the concrete signal, the next step and three short safeguards", () => {
    const verdict = dossierVerdict(av1);
    expect(verdict.label).toBe("Status in de laatste scan");
    expect(verdict.title).toBe("Betere AV1-versie zoeken");
    expect(verdict.why).toBe("Bronrisico 100/100 overschrijdt de vervangingsgrens 60.");
    expect(verdict.next).toBe("Behoud dit bestand en zoek een aantoonbaar betere bron voor een nieuwe AV1-versie");
    expect(verdict.safeguards).toEqual(["Al AV1: niet opnieuw transcoderen", "Risicosignaal, geen bewezen afspeelfout", "Verwerking geblokkeerd tot bronbeoordeling"]);
    // The longer wording moves behind "Uitleg"; nothing of it is lost.
    expect(verdict.explanation.join(" ")).toContain("te zwak of te sterk gecomprimeerd");
    expect(verdict.explanation.join(" ")).toContain("Het huidige bestand blijft intact tot er een aantoonbaar betere bron beschikbaar is.");
    expect(verdict.explanation.join(" ")).toContain("De bestaande broncontrole blijft verwerking blokkeren totdat een passende bronbeoordeling beschikbaar is.");
  });

  it("uses the decision summary as the reason when the source is accepted, and adds no safeguard that does not apply", () => {
    const ready: VerdictInput = {
      codecDisposition: { code: "ready-for-av1", label: "Klaar voor AV1-analyse", summary: "", tone: "ready" },
      decision: { code: "ready-for-av1", label: "Klaar voor automatische Tdarr-analyse", summary: "De broncontrole blokkeert niet.", nextAction: "Wordt automatisch aangeboden", tone: "ready" },
      sourceDisposition: { code: "accepted", label: "Bron aanvaard", summary: "Geen bronalarm.", tone: "calm", reasonCode: "no-source-alarm", reasonLabel: "Bronrisico 10/100, voldoende bronzekerheid en geen blokkerend signaal" },
    };
    const verdict = dossierVerdict(ready);
    expect(verdict.why).toBe("De broncontrole blokkeert niet.");
    expect(verdict.safeguards).toEqual([]);
    expect(verdict.explanation).toEqual([]);
  });

  it("keeps an optional upgrade free of a blocking claim", () => {
    const optional: VerdictInput = { ...av1, codecDisposition: { code: "blocked", label: "Codecactie geblokkeerd", summary: "", tone: "review" }, decision: { code: "source-upgrade-optional", label: "Bronupgrade aanbevolen", summary: "De huidige encode blijft bruikbaar.", nextAction: "Zoek een betere originele bron", tone: "warning" }, sourceDisposition: { code: "upgrade-optional", label: "Bronupgrade aanbevolen", summary: "", tone: "warning", reasonCode: "source-risk-40-59", reasonLabel: "Bronrisico 45/100 ligt in de optionele upgradezone 40–59" } };
    const verdict = dossierVerdict(optional);
    expect(verdict.why).toBe("Bronrisico 45/100 ligt in de optionele upgradezone 40–59.");
    expect(verdict.safeguards).toEqual([]);
    expect(verdict.explanation).toEqual(["De huidige encode blijft bruikbaar."]);
  });

  it("leads with the proven Dolby Vision problem and its measured summary", () => {
    const proven: VerdictInput = { ...av1, codecDisposition: { code: "blocked", label: "Codecactie geblokkeerd", summary: "", tone: "review" }, decision: { code: "replace-source", label: "Vervangen wegens afspelen", summary: "Profiel 5 heeft geen HDR10-fallback.", nextAction: "Zoek een HDR10(+)- of SDR-versie", tone: "danger" }, playbackCompatibility: { status: "dolby-vision-only", label: "Vervangen wegens afspelen", summary: "Profiel 5 heeft geen HDR10-fallback.", profile: 5, compatibilityId: 0, baseLayerPresent: 0 }, sourceDisposition: { code: "replace-required", label: "Vervangen wegens afspelen", summary: "Profiel 5 heeft geen HDR10-fallback.", tone: "danger", reasonCode: "playback-dolby-vision-only", reasonLabel: "Niet compatibel: Dolby Vision zonder HDR10-fallback" } };
    const verdict = dossierVerdict(proven);
    expect(verdict.label).toBe("Bewezen afspeelprobleem");
    expect(verdict.title).toBe("Dolby Vision zonder HDR10-fallback");
    expect(verdict.why).toBe("Profiel 5 heeft geen HDR10-fallback.");
    expect(verdict.next).toBe("Zoek een HDR10-, HDR10+- of SDR-release");
    // The same summary is never repeated behind Uitleg.
    expect(verdict.explanation).toEqual([]);
  });
});
