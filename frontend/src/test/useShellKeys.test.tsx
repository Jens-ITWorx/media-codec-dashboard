import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useShellKeys } from "../hooks/useShellKeys";
import { readWorkspacePreferences } from "../lib/preferences";

afterEach(() => {
  cleanup();
  localStorage.clear();
  for (const key of ["motion", "contrast", "density", "light"]) delete document.documentElement.dataset[key];
  document.body.innerHTML = "";
});

function Keys({ onSearch }: { onSearch: () => void }) {
  useShellKeys(onSearch);
  return <input aria-label="Filter" />;
}

function setup() {
  const onSearch = vi.fn();
  render(<Keys onSearch={onSearch} />);
  return onSearch;
}
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, { key, ...init });

describe("useShellKeys", () => {
  it("switches motion, contrast and light with M, C and L, and opens search with /", () => {
    const onSearch = setup();
    press("m");
    press("c");
    press("l");
    // The wall starts dark (Hybride v3), so L turns the light on.
    expect(readWorkspacePreferences()).toMatchObject({ motion: "reduced", contrast: "high", light: "on" });
    expect(document.documentElement.dataset.light).toBe("on");
    press("M");
    press("C");
    press("L");
    expect(readWorkspacePreferences()).toMatchObject({ motion: "full", contrast: "standard", light: "off" });
    expect(onSearch).not.toHaveBeenCalled();
    press("/");
    expect(onSearch).toHaveBeenCalledTimes(1);
  });

  it.each([["Ctrl", { ctrlKey: true }], ["Cmd", { metaKey: true }]])("opens search with %s+K, also from a field, and keeps the browser out of it", (_label, modifier) => {
    const onSearch = setup();
    const shortcut = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true, ...modifier });
    document.body.dispatchEvent(shortcut);
    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(shortcut.defaultPrevented).toBe(true);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Filter" }), { key: "K", ...modifier });
    expect(onSearch).toHaveBeenCalledTimes(2);
    // With Alt or Shift as well it is another shortcut.
    press("k", { ...modifier, altKey: true });
    press("k", { ...modifier, shiftKey: true });
    expect(onSearch).toHaveBeenCalledTimes(2);
  });

  it("does nothing while typing", () => {
    const onSearch = setup();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Filter" }), { key: "l" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Filter" }), { key: "/" });
    const area = document.createElement("textarea");
    document.body.append(area);
    fireEvent.keyDown(area, { key: "c" });
    expect(readWorkspacePreferences()).toMatchObject({ contrast: "standard", light: "off" });
    expect(onSearch).not.toHaveBeenCalled();
  });

  it("does nothing with a modifier", () => {
    setup();
    press("l", { ctrlKey: true });
    press("l", { metaKey: true });
    press("l", { altKey: true });
    press("L", { shiftKey: true });
    expect(readWorkspacePreferences().light).toBe("off");
  });

  it("does nothing while a dialog is open, the search dialog included", () => {
    const onSearch = setup();
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    document.body.append(dialog);
    press("l");
    press("/");
    press("k", { ctrlKey: true });
    press("k", { metaKey: true });
    expect(readWorkspacePreferences().light).toBe("off");
    expect(onSearch).not.toHaveBeenCalled();
  });

  it("leaves 1 to 4 and Escape alone: there are no lenses any more", () => {
    setup();
    for (const key of ["1", "2", "3", "4", "Escape"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(false);
    }
    expect(localStorage.getItem("media-fidelity:workspace-preferences")).toBeNull();
    expect(readWorkspacePreferences()).not.toHaveProperty("lens");
  });
});
