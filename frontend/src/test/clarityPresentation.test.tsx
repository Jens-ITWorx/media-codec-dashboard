import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceSkeleton } from "../components/WorkspaceSkeleton";
import { formatPercentage, titleWithEpisode, withoutRepeatedLead } from "../lib/formatters";

afterEach(() => cleanup());

describe("clarity presentation helpers", () => {
  it("adds the episode code from the file name to an ambiguous series title", () => {
    expect(titleWithEpisode("#LikeMe", "/Series/#LikeMe/Season 03/#LikeMe - S03E07 - TBA - HDTV-1080p.mkv")).toBe("#LikeMe · S03E07");
    expect(titleWithEpisode("Lisa", String.raw`\\nas\media\Series\Lisa S01E02 folder\Lisa - s1e11.mkv`)).toBe("Lisa · S01E11");
    expect(titleWithEpisode("Lisa · S01E11", "/Series/Lisa/Lisa - S01E11.mkv")).toBe("Lisa · S01E11");
    expect(titleWithEpisode("Gone in Sixty Seconds", "/Films/Gone in Sixty Seconds (2000)/movie.mkv")).toBe("Gone in Sixty Seconds");
    expect(titleWithEpisode("Klasse", "/Series/Classes/S2E04_x/other.mkv")).toBe("Klasse");
    expect(titleWithEpisode("No path", null)).toBe("No path");
  });

  it("drops a detail that only repeats its heading and keeps any new information", () => {
    expect(withoutRepeatedLead("NVIDIA-GPU niet beschikbaar", "NVIDIA-GPU niet beschikbaar; healthchecks kunnen blijven draaien")).toBe("Healthchecks kunnen blijven draaien");
    expect(withoutRepeatedLead("Tdarr offline", "Tdarr offline")).toBeNull();
    expect(withoutRepeatedLead("Opslag", "Minder dan 250 GiB vrij")).toBe("Minder dan 250 GiB vrij");
    expect(withoutRepeatedLead("Opslag", null)).toBeNull();
    expect(withoutRepeatedLead("Opslag", "Opslagpool offline")).toBe("Opslagpool offline");
  });

  it("formats percentages with a Dutch decimal comma", () => {
    expect(formatPercentage(51.8)).toBe("51,8%");
  });

  it("announces loading while showing the workspace shape", () => {
    render(<WorkspaceSkeleton label="Instellingen worden geladen" />);
    expect(screen.getByRole("status")).toHaveTextContent("Instellingen worden geladen");
    expect(screen.getByRole("status").parentElement).toHaveAttribute("aria-busy", "true");
  });

  it("shows Kwaliteit and Verwerking as a quiet shelf while their code loads, not as three empty boxes", () => {
    const { container, rerender } = render(<WorkspaceSkeleton label="Kwaliteitsaudit wordt geladen" shape="shelf" />);
    expect(screen.getByRole("status")).toHaveTextContent("Kwaliteitsaudit wordt geladen");
    expect(container.querySelector(".workspace-skeleton__row")).toBeNull();
    expect(container.querySelectorAll(".ds-shelf--ghost .ds-spine--ghost").length).toBeGreaterThanOrEqual(5);
    rerender(<WorkspaceSkeleton label="Verwerking wordt geladen" shape="lying" />);
    expect(container.querySelector(".workspace-skeleton__row")).toBeNull();
    expect(container.querySelector(".pw-lying--ghost .pw-lying__band")).not.toBeNull();
  });
});
