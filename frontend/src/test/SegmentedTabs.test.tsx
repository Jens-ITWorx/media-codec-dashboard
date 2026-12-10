import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SegmentedTabs } from "../components/SegmentedTabs";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const options = [
  { label: "Actie nodig 3", value: "attention" },
  { label: "Actief 1", value: "active" },
  { label: "Recent 24", value: "recent" },
];

function rect(left: number, right: number): DOMRect {
  return { left, right, top: 0, bottom: 44, width: right - left, height: 44, x: left, y: 0, toJSON: () => ({}) };
}

describe("SegmentedTabs", () => {
  it("brings a chosen tab that lies outside a scrolling row into view, without scrolling the page", () => {
    // The row is 300px wide; the last tab lies from 380 to 480.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute("role") === "tablist") return rect(0, 300);
      if (this.textContent === "Recent 24") return rect(380, 480);
      return rect(0, 100);
    });
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    render(<SegmentedTabs activeValue="recent" ariaLabel="Records" idPrefix="t" onChange={() => undefined} options={options} />);

    expect(screen.getByRole("tablist").scrollLeft).toBe(180);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("leaves the row alone when the chosen tab is already in view", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "tablist" ? rect(0, 300) : rect(100, 200);
    });
    render(<SegmentedTabs activeValue="active" ariaLabel="Records" idPrefix="t" onChange={() => undefined} options={options} />);
    expect(screen.getByRole("tablist").scrollLeft).toBe(0);
  });
  it("puts a count after the label as part of the tab name and marks a count that asks for action", () => {
    render(<SegmentedTabs activeValue="nu" ariaLabel="Verwerking" idPrefix="b" onChange={() => undefined} options={[
      { label: "Nu", value: "nu" }, { badge: "4", badgeTone: "warning", label: "Problemen", value: "problemen" }, { badge: "0", label: "Volgende", value: "volgende" },
    ]} />);
    const problems = screen.getByRole("tab", { name: "Problemen 4" });
    expect(problems.querySelector(".detail-tab__badge--warning")).toHaveTextContent("4");
    expect(screen.getByRole("tab", { name: "Volgende 0" }).querySelector(".detail-tab__badge--warning")).toBeNull();
    expect(screen.getByRole("tab", { name: "Nu" }).querySelector(".detail-tab__badge")).toBeNull();
  });

  it("lets a screen reader hear a word instead of a dash", () => {
    render(<SegmentedTabs activeValue="nu" ariaLabel="Verwerking" idPrefix="c" onChange={() => undefined} options={[
      { label: "Nu", value: "nu" }, { badge: "—", badgeLabel: "onbekend", badgeTone: "warning", label: "Problemen", value: "problemen" },
    ]} />);
    const tab = screen.getByRole("tab", { name: "Problemen onbekend" });
    expect(tab.querySelector('[aria-hidden="true"]')).toHaveTextContent("—");
  });
});
