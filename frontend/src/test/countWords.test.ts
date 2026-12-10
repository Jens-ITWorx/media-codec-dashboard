import { describe, expect, it } from "vitest";

import { countWords } from "../lib/formatters";

describe("countWords (Afwerking slice 6)", () => {
  it("uses the singular only for exactly one, with the nl-BE number format", () => {
    expect(countWords(1, "bestand", "bestanden")).toBe("1 bestand");
    expect(countWords(0, "bestand", "bestanden")).toBe("0 bestanden");
    expect(countWords(1250, "bestand", "bestanden")).toBe("1.250 bestanden");
  });
});
