import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LibraryListPanel } from "../components/LibraryListPanel";
import { getProcessingReadiness } from "../lib/processingReadiness";
import { getTdarrLiveCounts } from "../lib/tdarrStatus";
import type { TdarrWorkspace } from "../lib/types";

afterEach(() => { cleanup(); window.localStorage.clear(); vi.restoreAllMocks(); });

describe("media workspace interactions", () => {
  it("remembers an opted-in library view across remounts without changing other panels", () => {
    const props = { compact: true, defaultView: "posters" as const, rememberView: true, items: [], selectedId: null, title: "Films", meta: "", emptyMessage: "Geen films", onSelect: vi.fn() };
    const first = render(<LibraryListPanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Lijstweergave" }));
    first.unmount();
    const second = render(<LibraryListPanel {...props} />);
    expect(screen.getByRole("button", { name: "Lijstweergave" })).toHaveAttribute("aria-pressed", "true");
    second.unmount();
    render(<LibraryListPanel {...props} rememberView={false} />);
    expect(screen.getByRole("button", { name: "Posterweergave" })).toHaveAttribute("aria-pressed", "true");
  });

  it("still switches view when browser storage is unavailable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Unavailable"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Unavailable"); });
    render(<LibraryListPanel compact rememberView defaultView="posters" items={[]} selectedId={null} title="Films" meta="" emptyMessage="Geen films" onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Lijstweergave" }));
    expect(screen.getByRole("button", { name: "Lijstweergave" })).toHaveAttribute("aria-pressed", "true");
  });
  it("switches artwork and list views without losing selection or activation", () => {
    const onSelect = vi.fn();
    const onActivate = vi.fn();
    render(<LibraryListPanel compact items={[
      { id: 1, title: "Arrival", status: "non-av1", imageUrl: "https://example.test/poster.jpg" },
      { id: 2, title: "Dune", status: "av1" },
    ]} selectedId={2} title="Films" meta="2 films" emptyMessage="Geen films" onSelect={onSelect} onActivate={onActivate} />);
    fireEvent.click(screen.getByRole("button", { name: "Posterweergave" }));
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveAttribute("aria-pressed", "true");
    const arrivalPoster = screen.getByRole("button", { name: /Arrival/ });
    // Regiekamer slice 6: the card is a PosterThumb that offers the thumb and card variants and falls back to a quiet glyph; the title is the line under it.
    expect(arrivalPoster.querySelector(".ds-poster img")).toHaveAttribute("src", "/api/artwork?variant=card&url=https%3A%2F%2Fexample.test%2Fposter.jpg");
    expect(arrivalPoster.querySelector(".ds-poster img")).toHaveAttribute("srcset", "/api/artwork?variant=thumb&url=https%3A%2F%2Fexample.test%2Fposter.jpg 185w, /api/artwork?variant=card&url=https%3A%2F%2Fexample.test%2Fposter.jpg 342w");
    fireEvent.error(arrivalPoster.querySelector(".ds-poster img")!);
    expect(arrivalPoster.querySelector(".ds-poster img")).toBeNull();
    expect(arrivalPoster.querySelector(".ds-poster > span:not(.ds-poster__badge) svg")).not.toBeNull();
    expect(arrivalPoster.querySelector(".bib-card__title")).toHaveTextContent("Arrival");
    fireEvent.click(arrivalPoster);
    expect(onSelect).toHaveBeenCalledWith(1);
    expect(onActivate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Lijstweergave" }));
    expect(screen.getByRole("button", { name: /Dune/ })).toHaveAttribute("tabindex", "0");
  });
  it("does not call GPU-only processing ready while the GPU is unavailable", () => {
    const tdarr = {
      reachable: true,
      nodes: [{ workers: 1, gpuWorkers: 1, cpuWorkers: 0, paused: false }],
      gpu: { configured: true, available: false, devices: [], error: "Geen apparaten" },
      automation: { enabled: true, maintenanceActive: true, storage: { safe: true, availableBytes: 900e9 } },
      qualityReporting: { ready: true, configuredFlows: 2, requiredFlows: 2 },
    } as unknown as TdarrWorkspace;
    const readiness = getProcessingReadiness(tdarr);
    expect(readiness.allReady).toBe(false);
    expect(readiness.primaryBlocker?.detail).toMatch(/GPU/);
    expect(readiness.usableWorkers).toBe(0);
  });
  it("leaves conversion count unknown when Tdarr omits typed active jobs", () => {
    const tdarr = {
      reachable: true,
      queue: [],
      nodes: [{ activeWorkers: 1, active: [] }],
    } as unknown as TdarrWorkspace;

    expect(getTdarrLiveCounts(tdarr).processing).toBe(1);
    expect(getTdarrLiveCounts(tdarr).transcoding).toBeNull();
  });
});
