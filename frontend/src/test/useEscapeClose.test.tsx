import { cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { dialogOpen, useEscapeClose } from "../hooks/useEscapeClose";

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

/** A detail that is open in place, with Escape wired the way the screens do it. */
function openDetail() {
  const close = vi.fn();
  renderHook(() => useEscapeClose(true, close));
  return close;
}

function addToBody(html: string): HTMLElement {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host;
}

describe("useEscapeClose", () => {
  it("closes the detail on Escape", () => {
    const close = openDetail();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a modal dialog (role=dialog, aria-modal)", '<div role="dialog" aria-modal="true" aria-label="Bevestigen"><button>Annuleren</button></div>'],
    ["an alert dialog", '<div role="alertdialog" aria-modal="true" aria-label="Zeker?"><button>Nee</button></div>'],
    ["an open native dialog", '<dialog open aria-label="Bevestigen"><button>Annuleren</button></dialog>'],
  ])("leaves Escape to %s that is open, and the detail stays", (_name, html) => {
    const close = openDetail();
    const host = addToBody(html);
    expect(dialogOpen()).toBe(true);
    fireEvent.keyDown(host.querySelector("button")!, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    // Once the dialog is gone, Escape closes the detail again.
    host.remove();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not count a closed native dialog as open", () => {
    const close = openDetail();
    addToBody('<dialog aria-label="Dicht"><button>Annuleren</button></dialog>');
    expect(dialogOpen()).toBe(false);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("ignores an Escape that something else already handled", () => {
    const close = openDetail();
    const host = addToBody("<button>Iets</button>");
    const button = host.querySelector("button")!;
    button.addEventListener("keydown", (event) => event.preventDefault());
    fireEvent.keyDown(button, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });

  it("claims the Escape it handles, so nothing behind it closes as well", () => {
    openDetail();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves Escape to a field outside the detail, but lets go from a field inside it", () => {
    const close = vi.fn();
    const host = addToBody('<input aria-label="Zoeken" /><section><input aria-label="Notitie" /></section>');
    const inside = { current: host.querySelector("section") as HTMLElement };
    renderHook(() => useEscapeClose(true, close, inside));
    fireEvent.keyDown(host.querySelector('[aria-label="Zoeken"]')!, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    fireEvent.keyDown(host.querySelector('[aria-label="Notitie"]')!, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("listens only while the detail is open", () => {
    const close = vi.fn();
    renderHook(() => useEscapeClose(false, close));
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
  });
});
