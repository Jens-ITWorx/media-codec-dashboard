import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaJourney } from "../components/MediaJourney";
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
describe("MediaJourney", () => {
  it("cycles illustrative stages, lets users select and pause, and cleans up timers", () => {
    vi.useFakeTimers();
    const view = render(<MediaJourney />);
    expect(screen.getByRole("button", { name: /01 Bibliotheek/ })).toHaveAttribute("aria-pressed", "true");
    act(() => vi.advanceTimersByTime(4800));
    expect(screen.getByRole("button", { name: /02 Analyse/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /04 Controle/ }));
    expect(screen.getByText("Vertrouwen in het resultaat")).toBeVisible();
    act(() => vi.advanceTimersByTime(9600));
    expect(screen.getByRole("button", { name: /04 Controle/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Animatie afspelen" }));
    act(() => vi.advanceTimersByTime(4800));
    expect(screen.getByRole("button", { name: /01 Bibliotheek/ })).toHaveAttribute("aria-pressed", "true");
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("honours reduced motion without losing manual exploration", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<MediaJourney />);
    expect(screen.getByRole("button", { name: "Beweging beperkt" })).toBeDisabled();
    act(() => vi.advanceTimersByTime(20000));
    expect(screen.getByRole("button", { name: /01 Bibliotheek/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: /03 Verwerking/ }));
    expect(screen.getByText("Ruimte maken, detail bewaken")).toBeVisible();
  });
  it("holds the current stage while keyboard focus is in the illustration", () => {
    vi.useFakeTimers(); render(<MediaJourney />);
    fireEvent.focus(screen.getByRole("button", { name: /02 Analyse/ }));
    act(() => vi.advanceTimersByTime(9600));
    expect(screen.getByRole("button", { name: /01 Bibliotheek/ })).toHaveAttribute("aria-pressed", "true");
  });
});
