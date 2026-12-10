import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { EMPTY_INTELLIGENCE, OllamaReportsModule } from "../components/QualityIntelligencePanels";
import { confidenceLabel, recommendationCategoryLabel } from "../lib/qualityIntelligenceLabels";
import type { QualityCorpusReport, QualityRecommendation, QualityReportsModule } from "../lib/types";

afterEach(cleanup);

const ollama = { configured: true, reachable: true, model: "qwen3.5:9b", modelAvailable: true, error: null };
const suggestion = (overrides: Partial<QualityRecommendation>): QualityRecommendation => ({
  key: "a".repeat(64), category: "measurement", title: "Meer HDR-pilots", rationale: "Nog weinig meetdata.", evidence: "Twee HDR-uitkomsten",
  confidence: "medium", proposedChange: "Voer tien HDR-pilots uit.", minimumSampleSize: 10, review: null, ...overrides,
});

function renderModule(recommendations: QualityRecommendation[], recentReports: QualityReportsModule["recentReports"] = []) {
  const corpus: QualityCorpusReport = {
    counts: { assessed: 1, nonAv1: 1, reacquireReview: 0, generated: 1, feedback: 0, useful: 0, needsAdjustment: 0 },
    cohorts: [], fingerprint: "f".repeat(64), analysis: null, ollama, safety: "Adviserend",
  };
  const reports: QualityReportsModule = {
    summary: { itemReports: recentReports.length, feedback: 0, pendingRecommendations: recommendations.length, acceptedRecommendations: 0, rejectedRecommendations: 0 },
    recommendations, reviewHistory: [], recentReports, model: "qwen3.5:9b", ollama, safety: "Adviserend",
  };
  return render(<OllamaReportsModule intelligence={{ ...EMPTY_INTELLIGENCE, corpus, reports }} onOpenReport={() => undefined} />);
}

describe("quality intelligence labels", () => {
  it("names every category and confidence the server can send in Dutch", () => {
    expect((["quality-target", "routing", "source-policy", "efficiency", "measurement"] as const).map(recommendationCategoryLabel))
      .toEqual(["Kwaliteitsdoel", "Routering", "Bronbeleid", "Efficiëntie", "Meting"]);
    expect((["high", "medium", "low"] as const).map(confidenceLabel)).toEqual(["Hoog vertrouwen", "Gemiddeld vertrouwen", "Laag vertrouwen"]);
  });

  it("falls back to neutral Dutch for a value it does not know, never the raw token", () => {
    expect(recommendationCategoryLabel("new-kind")).toBe("Andere categorie");
    expect(recommendationCategoryLabel(undefined)).toBe("Andere categorie");
    expect(confidenceLabel("very-high")).toBe("Vertrouwen onbekend");
    expect(confidenceLabel(null)).toBe("Vertrouwen onbekend");
  });
});

describe("OllamaReportsModule", () => {
  it("shows the category and confidence of a recommendation as Dutch labels", () => {
    const { container } = renderModule([
      suggestion({ key: "a".repeat(64), category: "quality-target", confidence: "high", title: "Eerste" }),
      suggestion({ key: "b".repeat(64), category: "source-policy", confidence: "low", title: "Tweede" }),
      suggestion({ key: "c".repeat(64), category: "future-kind" as QualityRecommendation["category"], confidence: "sure" as QualityRecommendation["confidence"], title: "Derde" }),
    ]);
    const heads = [...container.querySelectorAll(".ollama-recommendation > header > span")].map((node) => node.textContent);
    expect(heads).toEqual(["Kwaliteitsdoel · Hoog vertrouwen", "Bronbeleid · Laag vertrouwen", "Andere categorie · Vertrouwen onbekend"]);
    expect(container).not.toHaveTextContent(/quality.target|source.policy|future-kind|sure|\b(high|medium|low)\b/);
  });

  it("shows the confidence of a media report as a Dutch label", () => {
    const { container } = renderModule([], [{
      itemKey: "k1", path: "/films/Zorro (1998)/Zorro.mkv", model: "qwen3.5:9b", verdict: "keep", worthTranscoding: false, confidence: "medium",
      summary: "Behouden.", generatedAt: "2026-08-26T20:00:00.000Z", updatedAt: "2026-08-26T20:00:00.000Z", feedback: null,
    }]);
    fireEvent.click(screen.getByRole("button", { name: /Mediarapporten/ }));
    expect(container.querySelector(".ollama-media-reports small")).toHaveTextContent(/^qwen3\.5:9b · Gemiddeld vertrouwen · /);
    expect(container).not.toHaveTextContent(/\bmedium\b/);
  });
});
