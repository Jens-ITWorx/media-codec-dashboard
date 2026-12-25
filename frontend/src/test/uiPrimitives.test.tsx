import { render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { Inbox } from "lucide-react";
import { describe, expect, it } from "vitest";

import { EmptyState, PageHeader, SectionHeader, Skeleton, StatusChip } from "../components/ui";
import { SeverityMark } from "../components/ui/Tag";

describe("UI primitives", () => {
  it("names the page for assistive technology", () => {
    render(<><PageHeader actions={<button type="button">Vernieuwen</button>} description="Wat er nu loopt." title="Overzicht" /><p>Inhoud</p></>);
    expect(screen.getByRole("heading", { level: 1, name: "Overzicht" })).toBeInTheDocument();
  });

  it("never shows status as colour alone", () => {
    const { container } = render(<><StatusChip label="In orde" tone="ok" /><StatusChip label="Mislukt" tone="danger" /></>);
    expect(screen.getByText("In orde")).toBeInTheDocument();
    expect(container.querySelectorAll(".ds-status svg")).toHaveLength(2);
    // Each tone has its own icon shape, so the two can be told apart without colour.
    const [ok, danger] = [...container.querySelectorAll(".ds-status svg")].map((icon) => icon.innerHTML);
    expect(ok).not.toBe(danger);
  });

  it("announces a skeleton once and hides its bars", () => {
    const { container } = render(<Skeleton label="Status wordt geladen" lines={4} />);
    expect(screen.getByRole("status")).toHaveTextContent("Status wordt geladen");
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(4);
  });

  it("gives a section one heading, one visible line and the rest behind Uitleg", () => {
    const { container } = render(<SectionHeader actions={<button type="button">Kandidaten vernieuwen</button>} description="Wat nu volgt." explanation="De lange uitleg." id="sectie" level={2} title="Volgende kandidaten" />);
    const heading = screen.getByRole("heading", { level: 2, name: "Volgende kandidaten" });
    expect(heading).toHaveAttribute("id", "sectie");
    expect(screen.getByText("Wat nu volgt.")).toBeVisible();
    const more = screen.getByText("Uitleg").closest("details")!;
    expect(more).not.toHaveAttribute("open");
    expect(screen.getByText("De lange uitleg.")).not.toBeVisible();
    expect(screen.getByRole("button", { name: "Kandidaten vernieuwen" })).toBeInTheDocument();
    expect(container.querySelector(".ds-section-header")).not.toBeNull();
  });

  it("renders a section header without a number (De plank: no numbered headings)", () => {
    const { container } = render(<SectionHeader title="Te doen" level={2} />);
    const heading = within(container).getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe("Te doen");
    expect(heading.querySelector(".ds-section-header__index")).toBeNull();
  });

  it("gives each severity its own shape and label", () => {
    const { container } = render(<><SeverityMark severity="danger" /><SeverityMark severity="warning" /><SeverityMark severity="info" /></>);
    expect(screen.getByText("Blokkeert")).toHaveClass("sr-only");
    expect(screen.getByText("Aandacht")).toHaveClass("sr-only");
    expect(screen.getByText("Ter info")).toHaveClass("sr-only");
    for (const s of ["danger", "warning", "info"]) expect(container.querySelector(`.ds-mark.ds-mark--${s}`)).not.toBeNull();
  });

  it("defaults a section heading to level 3 and leaves out what is not given", () => {
    const { container } = render(<SectionHeader title="Tdarr-nodes" />);
    expect(screen.getByRole("heading", { level: 3, name: "Tdarr-nodes" })).toBeInTheDocument();
    expect(container.querySelector("p, details, .ds-section-header__actions")).toBeNull();
  });

  it("has no serious or critical axe violations", async () => {
    render(<main><PageHeader title="Geschiedenis" /><EmptyState icon={Inbox} title="Nog geen uitkomsten">Na de eerste omzetting verschijnt hier het resultaat.</EmptyState></main>);
    const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious")).toEqual([]);
  });
});
