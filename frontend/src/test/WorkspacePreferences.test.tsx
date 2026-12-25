import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspacePreferences } from "../components/WorkspacePreferences";
import { applyWorkspacePreferences, readWorkspacePreferences, updateWorkspacePreference } from "../lib/preferences";

const STORAGE_KEY = "media-fidelity:workspace-preferences";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  for (const name of ["density", "contrast", "light", "motion"]) document.documentElement.removeAttribute(`data-${name}`);
});

describe("WorkspacePreferences", () => {
  it("offers the existing choices with the stored value pressed", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ contrast: "high", density: "compact", motion: "reduced" }));

    render(<WorkspacePreferences />);

    const density = screen.getByRole("group", { name: "Informatiedichtheid" });
    expect(within(density).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "ComfortabelMeer ademruimte en context. Beste keuze voor dagelijks gebruik.",
      "CompactMeer informatie tegelijk zichtbaar op grotere schermen.",
    ]);
    expect(within(density).getByRole("button", { name: /^Compact/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(density).getByRole("button", { name: /^Comfortabel/ })).toHaveAttribute("aria-pressed", "false");
    const motion = screen.getByRole("group", { name: "Beweging" });
    expect(within(motion).getAllByRole("button")).toHaveLength(3);
    expect(within(motion).getByRole("button", { name: /^Rustig/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(screen.getByRole("group", { name: "Contrast" })).getByRole("button", { name: /^Hoog contrast/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Wijzigingen worden meteen toegepast en alleen op dit apparaat bewaard\./)).toBeInTheDocument();
  });

  it("stores and applies a choice at once, on this device only", () => {
    render(<WorkspacePreferences />);

    fireEvent.click(screen.getByRole("button", { name: /^Compact/ }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "standard", density: "compact", light: "off", motion: "system" });
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(screen.getByRole("button", { name: /^Compact/ })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: /^Volledig/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Hoog contrast/ }));
    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "high", density: "compact", light: "off", motion: "full" });
    expect(document.documentElement.dataset.motion).toBe("full");
    expect(document.documentElement.dataset.contrast).toBe("high");
  });

  it("restores the defaults on request", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ contrast: "high", density: "compact", light: "on", motion: "full" }));
    applyWorkspacePreferences(readWorkspacePreferences());
    render(<WorkspacePreferences />);

    fireEvent.click(screen.getByRole("button", { name: "Standaard herstellen" }));

    expect(JSON.parse(window.localStorage.getItem(STORAGE_KEY)!)).toEqual({ contrast: "standard", density: "balanced", light: "off", motion: "system" });
    expect(document.documentElement.dataset.density).toBe("balanced");
    expect(document.documentElement.dataset.light).toBe("off");
    expect(document.documentElement).not.toHaveAttribute("data-motion");
    expect(screen.getByRole("button", { name: /^Comfortabel/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Automatisch/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /^Standaard$|^Standaard[A-Z]/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("switches the light off and on, next to the other choices", () => {
    render(<WorkspacePreferences />);

    expect(screen.getAllByRole("group").map((group) => group.querySelector("legend")!.textContent)).toEqual(["Informatiedichtheid", "Beweging", "Contrast", "Licht"]);
    const light = screen.getByRole("group", { name: "Licht" });
    const [on, off] = [within(light).getByRole("button", { name: /^Aan/ }), within(light).getByRole("button", { name: /^Uit/ })];
    expect(on).toHaveAttribute("aria-pressed", "false");
    expect(off).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(on);
    expect(readWorkspacePreferences().light).toBe("on");
    expect(document.documentElement.dataset.light).toBe("on");
    expect(on).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(off);
    expect(document.documentElement.dataset.light).toBe("off");
  });

  it("has the light off (obsidian) for storage from before the choice existed, and for an unknown value", () => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ motion: "full" }));
    expect(readWorkspacePreferences()).toMatchObject({ light: "off", motion: "full" });
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ light: "dim" }));
    expect(readWorkspacePreferences().light).toBe("off");

    updateWorkspacePreference("light", "on");
    expect(document.documentElement.dataset.light).toBe("on");
    expect(readWorkspacePreferences().light).toBe("on");
  });

  it("leaves the group title to the settings screen", () => {
    render(<WorkspacePreferences />);

    // The screen names the group once ("Weergave op dit apparaat"); the anchor id sits on that group.
    expect(screen.queryByRole("heading", { level: 2 })).not.toBeInTheDocument();
    expect(document.getElementById("preferences")).toBeNull();
  });
});
