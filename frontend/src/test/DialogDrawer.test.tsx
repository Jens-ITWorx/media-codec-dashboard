import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DialogDrawer } from "../components/DialogDrawer";

function Harness({ onClosed }: { onClosed?: () => void }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button onClick={() => setOpen(true)} ref={triggerRef} type="button">Open beheer</button>
      <DialogDrawer id="drawer" labelledBy="drawer-title" onClose={() => { onClosed?.(); setOpen(false); }} open={open} returnFocusRef={triggerRef}>
        <h2 id="drawer-title">Beheer</h2>
        <button data-dialog-initial-focus type="button">Eerste actie</button>
        <a href="#elders">Elders</a>
        <button type="button">Laatste actie</button>
      </DialogDrawer>
    </>
  );
}

afterEach(() => { cleanup(); document.body.style.overflow = ""; });

describe("DialogDrawer", () => {
  it("moves and traps focus, locks the page, and restores the trigger after Escape", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Open beheer" });
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Beheer" });
    const first = screen.getByRole("button", { name: "Eerste actie" });
    const last = screen.getByRole("button", { name: "Laatste actie" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(first).toHaveFocus();
    expect(document.body.style.overflow).toBe("hidden");

    last.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(first).toHaveFocus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Beheer" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(document.body.style.overflow).toBe("");
  });

  it("leaves focus where the operator put it when the parent re-renders with a new onClose, and Escape calls the latest one", () => {
    const stale = vi.fn(), latest = vi.fn();
    const { rerender } = render(<Harness onClosed={stale} />);
    const trigger = screen.getByRole("button", { name: "Open beheer" });
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "Eerste actie" })).toHaveFocus();

    // The operator moves on inside the drawer; a poll then re-renders the parent, which passes a new inline onClose.
    const last = screen.getByRole("button", { name: "Laatste actie" });
    last.focus();
    rerender(<Harness onClosed={latest} />);
    expect(last).toHaveFocus();
    // The page stays locked and the trap still holds after the re-render.
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.keyDown(document, { key: "Tab" });
    expect(screen.getByRole("button", { name: "Eerste actie" })).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(latest).toHaveBeenCalledOnce();
    expect(stale).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Beheer" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes on a tap on the backdrop and does nothing else", () => {
    const onClosed = vi.fn();
    render(<Harness onClosed={onClosed} />);
    const trigger = screen.getByRole("button", { name: "Open beheer" });
    fireEvent.click(trigger);
    fireEvent.click(document.querySelector(".dialog-drawer-backdrop")!);
    expect(onClosed).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "Beheer" })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("closes on the Back button of the phone instead of leaving the page", async () => {
    window.history.replaceState({}, "", "/films?search=dune");
    const onClosed = vi.fn();
    render(<Harness onClosed={onClosed} />);
    const trigger = screen.getByRole("button", { name: "Open beheer" });
    fireEvent.click(trigger);
    // Opening adds one history entry on the same address, so the app's own routes read the same page.
    expect(window.location.pathname + window.location.search).toBe("/films?search=dune");
    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Beheer" })).not.toBeInTheDocument());
    expect(onClosed).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    expect(window.location.pathname + window.location.search).toBe("/films?search=dune");
  });

  it("takes its own history entry away again when it closes normally", async () => {
    window.history.replaceState({ marker: "page" }, "", "/ledger");
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open beheer" }));
    expect(window.history.state).not.toEqual({ marker: "page" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(window.history.state).toEqual({ marker: "page" }));
    expect(window.location.pathname).toBe("/ledger");
  });

  it("takes its own entry away before a link inside it leaves, so Back never seems to do nothing", async () => {
    window.history.replaceState({ marker: "page" }, "", "/processing");
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open beheer" }));
    const back = vi.spyOn(window.history, "back");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    screen.getByRole("link", { name: "Elders" }).dispatchEvent(click);
    // The link waits until the drawer's entry is gone, then goes where it points.
    expect(click.defaultPrevented).toBe(true);
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(window.location.hash).toBe("#elders"));
    expect(window.history.state?.dialogDrawer).toBeUndefined();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Beheer" })).not.toBeInTheDocument());
    back.mockRestore();
  });

  it("leaves a modified click on a link inside it alone", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open beheer" }));
    const back = vi.spyOn(window.history, "back");
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    screen.getByRole("link", { name: "Elders" }).dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    expect(back).not.toHaveBeenCalled();
    back.mockRestore();
  });
});
