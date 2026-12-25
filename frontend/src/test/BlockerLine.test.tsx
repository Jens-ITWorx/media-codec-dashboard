import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BlockerLine, blockerSuffix } from "../components/ui/BlockerLine";
import type { Freshness, SystemSignal } from "../lib/systemSignal";

afterEach(cleanup);

// 14:01 local time, the clock the stale line shows.
const LAST_SUCCESS = new Date(2026, 11, 14, 14, 1).getTime();
const FRESH: Freshness = { lastSuccessfulAt: LAST_SUCCESS, stale: false };
const STALE: Freshness = { lastSuccessfulAt: LAST_SUCCESS, stale: true };

const signal = (overrides: Partial<SystemSignal> = {}): SystemSignal => ({ status: "active", stages: [], event: null, todo: [], ...overrides });
const STORAGE_EVENT = { key: "array-state", title: "Te weinig vrije ruimte", detail: "Er start niets tot dat is opgelost.", route: "processing" as const };
const STORAGE_TODO = { key: "array-state", severity: "danger" as const, title: STORAGE_EVENT.title, target: { route: "processing" as const, tab: "problemen" as const } };

describe("BlockerLine", () => {
  it("names the blocker with its detail and one link to its route", () => {
    const onNavigate = vi.fn();
    render(<BlockerLine freshness={FRESH} onNavigate={onNavigate} signal={signal({ status: "attention", event: STORAGE_EVENT, todo: [STORAGE_TODO] })} />);
    const line = screen.getByRole("region", { name: "Blokkade" });
    expect(line).toHaveTextContent("Te weinig vrije ruimte");
    expect(line).toHaveTextContent("Er start niets tot dat is opgelost.");
    const link = screen.getByRole("link", { name: "Blokkade bekijken" });
    // The tab of Verwerking that holds the blocker is part of the address.
    expect(link).toHaveAttribute("href", "/processing?tab=problemen");
    fireEvent.click(link);
    expect(onNavigate).toHaveBeenCalledWith("processing");
  });

  it("leaves a click with a modifier to the browser", () => {
    const onNavigate = vi.fn();
    render(<BlockerLine freshness={FRESH} onNavigate={onNavigate} signal={signal({ event: STORAGE_EVENT, todo: [STORAGE_TODO] })} />);
    fireEvent.click(screen.getByRole("link", { name: "Blokkade bekijken" }), { ctrlKey: true });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("opens the section of Instellingen that holds the blocker", () => {
    const event = { key: "platform:sync", title: "Synchronisatie faalt", route: "settings" as const };
    const todo = [{ key: "platform:sync", severity: "danger" as const, title: event.title, target: { route: "settings" as const, section: "source-monitoring" as const } }];
    render(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal({ event, todo })} />);
    expect(screen.getByRole("link", { name: "Blokkade bekijken" })).toHaveAttribute("href", "/settings#source-monitoring");
    expect(blockerSuffix(signal({ event, todo }))).toBe("#source-monitoring");
    expect(blockerSuffix(signal())).toBe("");
  });

  it("says when the data was last read and that what comes from Tdarr is unknown", () => {
    render(<BlockerLine freshness={STALE} onNavigate={() => undefined} signal={signal()} />);
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Laatst bijgewerkt om 14:01. Wat van Tdarr komt, is onbekend.");
  });

  it("keeps the stale line next to a blocker", () => {
    render(<BlockerLine freshness={STALE} onNavigate={() => undefined} signal={signal({ event: STORAGE_EVENT, todo: [STORAGE_TODO] })} />);
    const line = screen.getByRole("region", { name: "Blokkade" });
    expect(line).toHaveTextContent("Te weinig vrije ruimte");
    expect(line).toHaveTextContent("Laatst bijgewerkt om 14:01.");
  });

  it("says that Tdarr does not answer when it is unreachable without a named event", () => {
    render(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal({ status: "unreachable" })} />);
    expect(screen.getByRole("region", { name: "Blokkade" })).toHaveTextContent("Tdarr antwoordt niet");
    expect(screen.getByRole("link", { name: "Blokkade bekijken" })).toHaveAttribute("href", "/processing");
  });

  it("renders the whole title of a long blocker as text, never only in a tooltip", () => {
    const title = "De algemene Tdarr-pauze staat aan en er start geen enkele nieuwe omzetting tot iemand haar opheft";
    render(<BlockerLine freshness={STALE} onNavigate={() => undefined} signal={signal({ event: { ...STORAGE_EVENT, title }, todo: [STORAGE_TODO] })} />);
    const shown = screen.getByText(title);
    expect(shown.textContent).toBe(title);
    expect(shown).not.toHaveAttribute("title");
    expect(screen.getByRole("region", { name: "Blokkade" })).not.toHaveAttribute("title");
  });

  it("hands its measured height to the shell, so the page starts below the line, and takes it back when it goes", () => {
    const observed: Element[] = [];
    const disconnect = vi.fn();
    vi.stubGlobal("ResizeObserver", class { observe(element: Element) { observed.push(element); } disconnect() { disconnect(); } });
    const shell = document.createElement("div");
    document.body.append(shell);
    const { rerender } = render(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal({ event: STORAGE_EVENT, todo: [STORAGE_TODO] })} />, { container: shell });
    expect(shell.style.getPropertyValue("--rk-blocker-height")).toMatch(/^\d+px$/);
    expect(observed).toEqual([screen.getByRole("region", { name: "Blokkade" })]);
    rerender(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal()} />);
    expect(shell.style.getPropertyValue("--rk-blocker-height")).toBe("");
    expect(disconnect).toHaveBeenCalled();
    vi.unstubAllGlobals();
    shell.remove();
  });

  it("renders nothing visible without an event and with fresh data, but the live region is already there", () => {
    const { container, rerender } = render(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal()} />);
    expect(screen.queryByRole("region", { name: "Blokkade" })).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/^$/);
    expect(container.textContent).toBe("");
    // A blocker arrives: announced through the region that was mounted before it.
    rerender(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal({ event: STORAGE_EVENT, todo: [STORAGE_TODO] })} />);
    expect(screen.getByRole("status")).toBe(status);
    expect(status).toHaveTextContent("Te weinig vrije ruimte. Er start niets tot dat is opgelost.");
    // The next poll brings the same blocker: the text node stays, so nothing is announced again.
    const text = status.firstChild;
    rerender(<BlockerLine freshness={FRESH} onNavigate={() => undefined} signal={signal({ event: { ...STORAGE_EVENT }, todo: [STORAGE_TODO] })} />);
    expect(status.firstChild).toBe(text);
  });
});
