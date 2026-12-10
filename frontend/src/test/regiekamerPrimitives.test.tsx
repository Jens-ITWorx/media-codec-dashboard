import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { Check } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DataRows, HealthLine, NowPlaying, Pipeline, PosterThumb, StepBar, Tag, type DataColumn, type DataGroup, type HealthItem, type NowPlayingTask, type PipelineStage, type Step } from "../components/ui";

// This project runs Vitest without globals, so Testing Library does not clean up by itself.
afterEach(cleanup);

describe("Tag", () => {
  it("shows its text, an optional icon and its tone", () => {
    const { container } = render(<><Tag>wachtrij</Tag><Tag icon={Check} tone="ok">omgezet</Tag></>);
    const [plain, ok] = [...container.querySelectorAll(".ds-tag")];
    expect(plain).toHaveTextContent("wachtrij");
    expect(plain!.className).toBe("ds-tag");
    expect(ok!.className).toBe("ds-tag ds-tag--ok");
    expect(ok!.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});

describe("PosterThumb", () => {
  it("keeps a row thumbnail decorative", () => {
    const { container } = render(<PosterThumb src="/art/zorro.jpg" title="Zorro" />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    expect(container.firstElementChild!.className).toBe("ds-poster ds-poster--thumb");
  });

  it("shows the title instead of artwork that is missing or fails to load", () => {
    const { container, rerender } = render(<PosterThumb size="grid" src={null} title="Zorro" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("Zorro");
    rerender(<PosterThumb size="grid" src="/art/kapot.jpg" title="Zorro" />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("Zorro");
  });

  it("offers more than one image size only when asked and keeps the fallbacks", () => {
    const { container, rerender } = render(<PosterThumb size="grid" src="/art/zorro.jpg" title="Zorro" />);
    expect(container.querySelector("img")).not.toHaveAttribute("srcset");
    expect(container.querySelector("img")).not.toHaveAttribute("sizes");
    rerender(<PosterThumb size="grid" sizes="20vw" src="/art/zorro.jpg" srcSet="/art/zorro-s.jpg 185w, /art/zorro.jpg 342w" title="Zorro" />);
    const image = container.querySelector("img")!;
    expect(image).toHaveAttribute("src", "/art/zorro.jpg");
    expect(image).toHaveAttribute("srcset", "/art/zorro-s.jpg 185w, /art/zorro.jpg 342w");
    expect(image).toHaveAttribute("sizes", "20vw");
    expect(image).toHaveAttribute("alt", "Zorro");
    // Whichever candidate failed, the title takes over.
    fireEvent.error(image);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("Zorro");
    // Missing artwork ignores the candidates.
    rerender(<PosterThumb size="grid" sizes="20vw" src={null} srcSet="/art/zorro-s.jpg 185w" title="Zorro" />);
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent("Zorro");
    // A row thumbnail stays decoration, with or without candidates.
    rerender(<PosterThumb sizes="40px" src="/art/rij.jpg" srcSet="/art/rij.jpg 185w" title="Zorro" />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    expect(container.querySelector("img")).toHaveAttribute("srcset", "/art/rij.jpg 185w");
  });

  it("shows a quiet icon instead of the title when the title is text next to the poster", () => {
    const { container, rerender } = render(<PosterThumb size="grid" src={null} title="Zorro" titled />);
    // Nothing to read or announce twice: no title text, only a hidden glyph.
    expect(container).not.toHaveTextContent("Zorro");
    expect(container.firstElementChild).toHaveClass("ds-poster--titled");
    const placeholder = container.querySelector(".ds-poster > span:not(.ds-poster__badge)")!;
    expect(placeholder).toHaveAttribute("aria-hidden", "true");
    expect(placeholder.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    // Artwork next to its title is decoration; a failed image falls back to the same glyph.
    rerender(<PosterThumb size="grid" src="/art/kapot.jpg" title="Zorro" titled />);
    expect(container.querySelector("img")).toHaveAttribute("alt", "");
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container).not.toHaveTextContent("Zorro");
    expect(container.querySelector(".ds-poster svg")).not.toBeNull();
    // A poster that stands alone keeps the title as text.
    rerender(<PosterThumb size="hero" src={null} title="Zorro" />);
    expect(container).toHaveTextContent("Zorro");
    expect(container.firstElementChild).not.toHaveClass("ds-poster--titled");
  });

  it("renders a badge only when given", () => {
    const { container, rerender } = render(<PosterThumb size="grid" src={null} title="Zorro" />);
    expect(container.querySelector(".ds-poster__badge")).toBeNull();
    rerender(<PosterThumb badge="35 %" size="grid" src={null} title="Zorro" />);
    expect(container.querySelector(".ds-poster__badge")).toHaveTextContent("35 %");
  });
});

describe("StepBar", () => {
  const steps: Step[] = [
    { label: "Scannen", state: "done" },
    { label: "Kwaliteit meten", percent: 56.6, state: "current" },
    { label: "Omzetten", state: "todo" },
  ];

  it("names every step state in words and marks the current one", () => {
    render(<StepBar label="Voortgang" steps={steps} />);
    const items = within(screen.getByRole("list", { name: "Voortgang" })).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Scannen klaar");
    expect(items[1]).toHaveTextContent(/Kwaliteit meten · 57\s% bezig/);
    expect(items[1]!.textContent).toContain(`57${String.fromCharCode(160)}%`);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[2]).toHaveTextContent("Omzetten nog te doen");
  });

  it.each([[undefined, null], [Number.NaN, null], [140, "100%"], [-5, "0%"]])("handles percent %s", (percent, fill) => {
    const { container } = render(<StepBar label="Voortgang" steps={[{ label: "Omzetten", percent, state: "current" }]} />);
    const step = container.querySelector<HTMLElement>(".ds-steps__step")!;
    expect(step.textContent).not.toContain("NaN");
    expect(step.style.getPropertyValue("--ds-step-fill") || null).toBe(fill);
  });

  it("shows a stopped step with its detail", () => {
    render(<StepBar label="Weg van het bestand" steps={[{ detail: "wacht op jouw keuze", label: "Bronprobleem", state: "stopped" }]} />);
    expect(screen.getByRole("listitem")).toHaveTextContent("Bronprobleem gestopt wacht op jouw keuze");
  });
});

describe("Pipeline", () => {
  const stages: PipelineStage[] = [
    { href: "/series", key: "library", label: "Bibliotheek", note: "bestanden", value: 37108 },
    { href: "/quality", key: "ready", label: "Klaar", value: null },
    { href: "/processing", key: "queued", label: "In wachtrij", value: 0 },
    { current: true, href: "/processing", key: "active", label: "Bezig", note: "van 1 plaats", value: 1 },
  ];

  it("links every known stage, formats counts and skips unknown ones", () => {
    render(<Pipeline stages={stages} />);
    const links = within(screen.getByRole("navigation", { name: "Pijplijn" })).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual(["Bibliotheek37.108bestanden", "In wachtrij0", "Bezig1van 1 plaats"]);
    expect(links[0]).toHaveAttribute("href", "/series");
    expect(links[2]).toHaveAttribute("aria-current", "step");
  });

  it("hands the click to the caller and renders nothing without known stages", () => {
    const onFollow = vi.fn();
    const { container, rerender } = render(<Pipeline onFollow={onFollow} stages={stages} />);
    fireEvent.click(screen.getByRole("link", { name: /Bezig/ }));
    expect(onFollow).toHaveBeenCalledWith(expect.anything(), stages[3]);
    rerender(<Pipeline stages={[stages[1]!]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("HealthLine", () => {
  const ok: HealthItem[] = [
    { key: "automation", label: "Automatisering aan", tone: "ok" },
    { key: "storage", label: "978 GB vrij, 268 GB nodig", tone: "ok" },
  ];
  const blocked: HealthItem[] = [...ok, { href: "/processing", key: "worker", label: "Tdarr-worker gepauzeerd", tone: "danger" }, { key: "window", label: "Buiten het tijdvenster", tone: "warning" }];

  it("puts blockers first and links them to their cause", () => {
    render(<HealthLine items={blocked} />);
    const items = within(screen.getByRole("list", { name: "Voorwaarden" })).getAllByRole("listitem");
    expect(items.map((item) => item.textContent)).toEqual(["Tdarr-worker gepauzeerd", "Buiten het tijdvenster", "Automatisering aan", "978 GB vrij, 268 GB nodig"]);
    expect(screen.getByRole("link", { name: "Tdarr-worker gepauzeerd" })).toHaveAttribute("href", "/processing");
    expect(items.every((item) => item.querySelector("svg"))).toBe(true);
  });

  it("summarises only when every condition is met", () => {
    render(<HealthLine compact items={ok} />);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["2 van 2 voorwaarden in orde"]);
  });

  it("never hides a blocker behind the compact summary", () => {
    render(<HealthLine compact items={blocked} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByText("Tdarr-worker gepauzeerd")).toBeVisible();
    expect(screen.queryByText(/voorwaarden in orde/)).toBeNull();
  });

  it("renders nothing without conditions", () => {
    const { container } = render(<HealthLine items={[]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lets the screen follow a link itself", () => {
    const onFollow = vi.fn((event: { preventDefault(): void }, item: HealthItem) => { event.preventDefault(); return item; });
    render(<HealthLine items={blocked} onFollow={onFollow} />);
    fireEvent.click(screen.getByRole("link", { name: "Tdarr-worker gepauzeerd" }));
    expect(onFollow).toHaveBeenCalledOnce();
    expect(onFollow.mock.calls[0]![1]).toMatchObject({ key: "worker" });
  });
});

describe("DataRows", () => {
  type Item = { id: string; outcome: string; title: string };
  const columns: DataColumn<Item>[] = [
    { header: "Titel", key: "title", render: (row) => row.title },
    { align: "end", header: "Uitkomst", key: "outcome", render: (row) => row.outcome },
  ];
  const groups: DataGroup<Item>[] = [
    { key: "nov7", rows: [{ id: "a", outcome: "omgezet", title: "Young Sheldon · S04E07" }], title: "Zaterdag 7 november" },
    { key: "leeg", rows: [], title: "Vrijdag 6 november" },
    { key: "okt28", rows: [{ id: "b", outcome: "behouden", title: "Zorro · S02E09" }], title: "Woensdag 28 oktober" },
  ];

  it("renders a captioned table with a heading per non-empty group", () => {
    render(<DataRows caption="Geschiedenis" columns={columns} groups={groups} rowKey={(row) => row.id} />);
    const table = screen.getByRole("table", { name: "Geschiedenis" });
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Titel", "Uitkomst"]);
    expect(within(table).getByText("Zaterdag 7 november")).toBeInTheDocument();
    expect(within(table).queryByText("Vrijdag 6 november")).toBeNull();
    expect(within(table).getByText("omgezet").closest("td")!.className).toContain("ds-rows__cell--end");
    expect(within(table).queryByRole("button")).toBeNull();
  });

  it("lets the caller name the select control and take it out of the tab order", () => {
    const onSelect = vi.fn();
    render(<DataRows caption="Bibliotheek" columns={columns} groups={groups} onSelect={onSelect} rowKey={(row) => row.id} selectProps={(row) => ({ "aria-label": `${row.title}, ${row.outcome}`, "data-row": row.id, tabIndex: row.id === "a" ? 0 : -1 })} />);
    const first = screen.getByRole("button", { name: "Young Sheldon · S04E07, omgezet" });
    expect(first).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("data-row", "a");
    expect(screen.getByRole("button", { name: "Zorro · S02E09, behouden" })).toHaveAttribute("tabindex", "-1");
    // The caller cannot replace what the control does or what it reports as pressed.
    fireEvent.click(first);
    expect(onSelect).toHaveBeenCalledWith(groups[0]!.rows[0]);
    expect(first).toHaveAttribute("aria-pressed", "false");
  });

  it("selects a row from the keyboard-reachable first cell", () => {
    const onSelect = vi.fn();
    render(<DataRows caption="Open beslissingen" columns={columns} groups={groups} onSelect={onSelect} rowKey={(row) => row.id} selectedKey="b" />);
    fireEvent.click(screen.getByRole("button", { name: "Young Sheldon · S04E07" }));
    expect(onSelect).toHaveBeenCalledWith(groups[0]!.rows[0]);
    // The open row is stated on the control itself, where assistive technology announces it.
    expect(screen.getByRole("button", { name: "Zorro · S02E09" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Young Sheldon · S04E07" })).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector("[aria-selected]")).toBeNull();
  });

  it("renders nothing when there are no rows at all", () => {
    const { container } = render(<DataRows caption="Wachtrij" columns={columns} groups={[{ key: "leeg", rows: [] }]} rowKey={(row) => row.id} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("NowPlaying", () => {
  const task: NowPlayingTask = {
    meta: "Seizoen 2, aflevering 2 · H.264 naar AV1",
    posterSrc: null,
    steps: [{ label: "Scannen", state: "done" }, { label: "Kwaliteit meten", percent: 57, state: "current" }],
    title: "The Walking Dead: Dead City",
  };

  it("shows the running task with its steps", () => {
    render(<NowPlaying aside={<p>1 van 1 bezet</p>} eyebrow="Nu bezig · GPU" task={task} />);
    const region = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(region).getByRole("heading", { level: 2, name: "The Walking Dead: Dead City" })).toBeInTheDocument();
    expect(within(region).getByText("Nu bezig · GPU")).toBeInTheDocument();
    expect(within(region).getByRole("list", { name: "Voortgang" })).toBeInTheDocument();
    expect(within(region).getByText("1 van 1 bezet")).toBeInTheDocument();
  });

  it("explains why nothing is running instead of showing an empty bar", () => {
    render(<NowPlaying eyebrow="Verwerking" idleReason="Wacht op het nachtvenster, start om 01:00." task={null} />);
    const region = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(region).getByRole("heading", { level: 2, name: "Er loopt nu niets" })).toBeInTheDocument();
    expect(within(region).getByText("Wacht op het nachtvenster, start om 01:00.")).toBeInTheDocument();
    expect(within(region).queryByRole("list")).toBeNull();
  });

  it("does not claim that nothing runs when the caller cannot confirm it", () => {
    render(<NowPlaying eyebrow="Verwerking" idleReason="Tdarr-status onbekend" idleTitle="Lopende taak nog niet bevestigd" task={null} />);
    const region = screen.getByRole("region", { name: "Lopende taak" });
    expect(within(region).getByRole("heading", { level: 2, name: "Lopende taak nog niet bevestigd" })).toBeInTheDocument();
    expect(within(region).queryByText("Er loopt nu niets")).toBeNull();
  });
});

it("has no serious or critical axe violations across the Regiekamer primitives", async () => {
  render(<main>
    <HealthLine items={[{ key: "a", label: "Automatisering aan", tone: "ok" }, { href: "/processing", key: "w", label: "Tdarr-worker gepauzeerd", tone: "danger" }]} />
    <Pipeline stages={[{ current: true, href: "/processing", key: "active", label: "Bezig", value: 1 }]} />
    <NowPlaying eyebrow="Nu bezig" task={{ posterSrc: null, steps: [{ label: "Omzetten", percent: 10, state: "current" }], title: "Zorro" }} />
    <DataRows caption="Wachtrij" columns={[{ header: "Titel", key: "t", render: () => <><PosterThumb src={null} title="Zorro" /> Zorro <Tag tone="warning">laatste kans</Tag></> }]} groups={[{ key: "g", rows: [{ id: "1" }] }]} onSelect={() => undefined} rowKey={(row: { id: string }) => row.id} selectedKey="1" />
  </main>);
  const results = await axe.run(document.body, { rules: { "color-contrast": { enabled: false } } });
  expect(results.violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious")).toEqual([]);
});

describe("review fixes", () => {
  it("keeps a lone warning in full under the compact summary, blocker first", () => {
    render(<HealthLine compact items={[{ key: "a", label: "Automatisering aan", tone: "ok" }, { key: "w", label: "Buiten het tijdvenster", tone: "warning" }]} />);
    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Buiten het tijdvenster", "Automatisering aan"]);
  });

  it("only narrows the step bar to one step when there is a current or stopped step to show", () => {
    const { container, rerender } = render(<StepBar label="Weg" steps={[{ label: "Geïmporteerd", state: "done" }, { label: "Omgezet", state: "done" }]} />);
    expect(container.querySelector(".ds-steps")!.className).toBe("ds-steps");
    rerender(<StepBar label="Weg" steps={[{ label: "In wachtrij", state: "todo" }]} />);
    expect(container.querySelector(".ds-steps")!.className).toBe("ds-steps");
    rerender(<StepBar label="Weg" steps={[{ label: "Geïmporteerd", state: "done" }, { label: "Bronprobleem", state: "stopped" }]} />);
    expect(container.querySelector(".ds-steps")!.className).toBe("ds-steps ds-steps--focus");
  });

  it("leaves out a pipeline stage whose count is not a real number", () => {
    const broken = [
      { href: "/a", key: "nan", label: "Klaar", value: Number.NaN },
      { href: "/b", key: "missing", label: "Wachtrij", value: undefined as unknown as number },
      { href: "/c", key: "ok", label: "Bezig", value: 1 },
    ];
    render(<Pipeline stages={broken} />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Bezig1"]);
  });
});
