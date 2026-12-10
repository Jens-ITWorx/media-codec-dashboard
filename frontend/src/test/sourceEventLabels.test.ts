import { describe, expect, it } from "vitest";

import { sourceEventLabel } from "../lib/sourceEventLabels";

describe("sourceEventLabel", () => {
  it("names the event types Sonarr and Radarr send in Dutch, whatever their casing", () => {
    expect(sourceEventLabel("Download")).toBe("Bestand geïmporteerd");
    expect(sourceEventLabel("download")).toBe("Bestand geïmporteerd");
    expect(sourceEventLabel("Grab")).toBe("Download gestart");
    expect(sourceEventLabel("Rename")).toBe("Bestand hernoemd");
    expect(sourceEventLabel("Test")).toBe("Testbericht");
    expect(sourceEventLabel("MovieFileDelete")).toBe("Filmbestand verwijderd");
    expect(sourceEventLabel("EpisodeFileDelete")).toBe("Afleveringsbestand verwijderd");
    expect(sourceEventLabel("MovieFileImport")).toBe("Filmbestand geïmporteerd");
    expect(sourceEventLabel("EpisodeFileImport")).toBe("Afleveringsbestand geïmporteerd");
    expect(sourceEventLabel("SeriesAdd")).toBe("Serie toegevoegd");
    expect(sourceEventLabel("MovieAdded")).toBe("Film toegevoegd");
    expect(sourceEventLabel("Health")).toBe("Gezondheidsmelding");
  });

  it("keeps the token of an event type it does not know, so a diagnostic view still says which event arrived", () => {
    expect(sourceEventLabel("SomethingNew")).toBe("Ander bronbericht (SomethingNew)");
    expect(sourceEventLabel("toString")).toBe("Ander bronbericht (toString)");
  });

  it("says that no event type came with the message, instead of showing the server placeholder", () => {
    // "unknown" is what the server stores when a payload carries no event type.
    for (const raw of ["unknown", "Unknown", "", "  ", null, undefined]) expect(sourceEventLabel(raw)).toBe("Geen eventtype meegeleverd");
  });
});
