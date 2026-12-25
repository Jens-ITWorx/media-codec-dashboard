import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspacePreferences } from "../components/WorkspacePreferences";
import { LightToggle, MotionToggle } from "../components/ui/MotionToggle";

// Moved from SignalStrip.test.tsx when the strip went (De plank, task 4); the buttons now say what they do.
const STORAGE_KEY = "media-fidelity:workspace-preferences";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  for (const name of ["density", "contrast", "motion", "light"]) document.documentElement.removeAttribute(`data-${name}`);
});

describe("MotionToggle", () => {
  it("stores full and reduced and names what a press does", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ contrast: "high", density: "compact", motion: "full" }));
    render(<MotionToggle />);
    fireEvent.click(screen.getByRole("button", { name: "Beweging uit" }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "high", density: "compact", light: "off", motion: "reduced" });
    expect(document.documentElement.dataset.motion).toBe("reduced");
    fireEvent.click(screen.getByRole("button", { name: "Beweging aan" }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).motion).toBe("full");
    expect(document.documentElement.dataset.motion).toBe("full");
    expect(screen.getByRole("button", { name: "Beweging uit" })).toHaveAttribute("aria-keyshortcuts", "M");
  });

  it("shows what the system does while the preference is system", () => {
    const matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("matchMedia", matchMedia);
    render(<MotionToggle />);
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(screen.getByRole("button", { name: "Beweging aan" })).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it("shares one source with Instellingen › Weergave, so neither writes back a stale value", () => {
    render(<><MotionToggle /><LightToggle /><WorkspacePreferences /></>);
    // Motion off in the bar, then high contrast in Weergave: Motion stays off.
    fireEvent.click(screen.getByRole("button", { name: "Beweging uit" }));
    const motion = screen.getByRole("group", { name: "Beweging" });
    expect(within(motion).getByRole("button", { name: /^Rustig/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(screen.getByRole("group", { name: "Contrast" })).getByRole("button", { name: /^Hoog contrast/ }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "high", density: "balanced", light: "off", motion: "reduced" });
    // Light on in the bar keeps both (the wall starts dark).
    fireEvent.click(screen.getByRole("button", { name: "Licht aan" }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "high", density: "balanced", light: "on", motion: "reduced" });
    // And the other way: Volledig in Weergave turns the bar button around.
    fireEvent.click(within(motion).getByRole("button", { name: /^Volledig/ }));
    expect(screen.getByRole("button", { name: "Beweging uit" })).toBeInTheDocument();
  });
});

describe("LightToggle", () => {
  it("starts dark, stores on and off and names what a press does", () => {
    render(<LightToggle />);
    const button = screen.getByRole("button", { name: "Licht aan" });
    expect(button).toHaveAttribute("aria-keyshortcuts", "L");
    fireEvent.click(button);
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!).light).toBe("on");
    expect(document.documentElement.dataset.light).toBe("on");
    fireEvent.click(screen.getByRole("button", { name: "Licht uit" }));
    expect(document.documentElement.dataset.light).toBe("off");
  });
});
