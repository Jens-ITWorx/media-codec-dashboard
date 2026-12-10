import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { MediaEvidenceHeader } from "../components/MediaEvidenceHeader";

afterEach(cleanup);

const identity = { mediaId: 42, path: "/media/example.mkv", title: "Example" };

describe("MediaEvidenceHeader outcome language", () => {
  it("uses human outcome wording and avoids claiming an unconfirmed generation is historical", () => {
    render(<MediaEvidenceHeader identity={identity} attempt={{ id: "attempt-1", current: null, state: "completed", terminalOutcome: null, completedAt: null, comparisonCount: 0, comparisonFailures: 0, streamValidationPassed: null }} />);
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Generatie niet bevestigd · Afgerond");
    expect(dossier).not.toHaveTextContent("Historische poging");
    expect(dossier).not.toHaveTextContent("completed");
  });

  it("keeps unknown raw states in the technical disclosure only", () => {
    render(<MediaEvidenceHeader identity={identity} attempt={{ id: "attempt-2", current: true, state: "vendor-state-7", terminalOutcome: null, completedAt: null, comparisonCount: 0, comparisonFailures: 0, streamValidationPassed: null }} />);
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Actuele generatie · Uitkomst onbekend");
    const details = dossier.querySelector("details")!;
    expect(details).toHaveTextContent("vendor-state-7");
    expect(dossier.querySelector(".media-evidence-header__outcome")).not.toHaveTextContent("vendor-state-7");
  });

  it("explains known playback compatibility and keeps absent playback evidence unknown", () => {
    const { rerender } = render(<MediaEvidenceHeader identity={identity} playbackStatus="dolby-vision-only" />);
    const dossier = screen.getByRole("region", { name: "Gedeeld media- en kwaliteitsdossier" });
    expect(dossier).toHaveTextContent("Afspelen Alleen Dolby Vision");
    expect(dossier).toHaveTextContent("AfspeelcompatibiliteitAlleen Dolby Vision");
    rerender(<MediaEvidenceHeader identity={identity} />);
    expect(dossier).toHaveTextContent("Afspelen Onbekend");
    expect(dossier).toHaveTextContent("AfspeelcompatibiliteitOnbekend");
  });
});
