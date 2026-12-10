import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SourceProblemsPanel, splitFirstSentence } from "../components/SourceProblemsPanel";
import { apiFetch } from "../lib/auth";
vi.mock("../lib/auth", async (load) => ({ ...await load<typeof import("../lib/auth")>(), apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const IRREGULAR = "De bron heeft onregelmatige tijdstempels (dubbele, ontbrekende of wisselende frames); daardoor kan Tdarr geen betrouwbare omzetting maken. Vervang de bron door een schone release.";
const irregular = (id: number, episode: string, failedAt: string) => ({
  queueItemId: id, mediaId: id, title: "The Walking Dead", sourcePath: `/Series/TWD/The Walking Dead - ${episode}.mkv`,
  tdarrPath: `/mnt/media/Series/TWD/The Walking Dead - ${episode}.mkv`, reasonCode: "source-irregular", summary: IRREGULAR,
  detail: `pts error ${id}`, action: "Vervang dit bestand door een nieuwe versie via Sonarr of Radarr.", failedAt,
});

it("lists damaged and irregular sources with their exact path and never offers a retry", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [
    { queueItemId: 7, mediaId: 1, title: "My Hero Academia", sourcePath: "/Series/MHA/My Hero Academia - S05E13 - Have a Merry Christmas!.mkv",
      tdarrPath: "/mnt/media/Series/MHA/My Hero Academia - S05E13 - Have a Merry Christmas!.mkv", reasonCode: "source-damaged",
      summary: "De bron is beschadigd: FFmpeg kon de video niet foutloos lezen.", detail: "[h264 @ 0x1] Error splitting the input into NAL units.",
      action: "Vervang dit bestand door een nieuwe versie via Sonarr of Radarr.", failedAt: "2026-10-24T12:53:00Z" },
    { queueItemId: 8, mediaId: 2, title: "Gone in Sixty Seconds", sourcePath: "/Films/Gone/Gone.mkv", tdarrPath: "/mnt/media/Films/Gone/Gone.mkv",
      reasonCode: "source-irregular", summary: "De bron heeft onregelmatige tijdstempels.", detail: null, action: null, failedAt: "2026-10-24T01:54:00Z" },
  ] }));
  render(<SourceProblemsPanel />);
  expect(await screen.findByRole("heading", { name: "Bestanden die een nieuwe bron nodig hebben" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /Bron beschadigd/ })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: /Onregelmatige tijdstempels/ })).toBeInTheDocument();
  expect(screen.getByText("Sonarr")).toBeInTheDocument();
  expect(screen.getByText("Radarr")).toBeInTheDocument();
  const path = screen.getByText("/mnt/media/Series/MHA/My Hero Academia - S05E13 - Have a Merry Christmas!.mkv");
  expect(path).toHaveAttribute("title", "/mnt/media/Series/MHA/My Hero Academia - S05E13 - Have a Merry Christmas!.mkv");
  // The safety notes stay, behind Uitleg.
  expect(screen.getByText(/het dashboard verwijdert niets/)).toBeInTheDocument();
  expect(screen.getByText("Technische foutmelding")).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: /Kopieer titel/ })).toHaveLength(2);
  expect(screen.getAllByRole("button", { name: /Kopieer pad/ })).toHaveLength(2);
  expect(screen.queryByRole("button", { name: /opnieuw|retry|herstel/i })).not.toBeInTheDocument();
  expect(vi.mocked(apiFetch)).toHaveBeenCalledWith("/api/operations/tdarr/source-problems");
});

it("groups files by reason and says the shared explanation and action once per group", async () => {
  const items = [
    irregular(1, "S07E01", "2026-11-18T01:00:00Z"), irregular(2, "S07E02", "2026-11-18T02:00:00Z"), irregular(3, "S07E03", "2026-11-18T03:00:00Z"),
    { queueItemId: 9, mediaId: 9, title: "Heat", sourcePath: "/Films/Heat/Heat.mkv", tdarrPath: "/mnt/media/Films/Heat/Heat.mkv", reasonCode: "source-damaged",
      summary: "De bron is beschadigd: FFmpeg kon de video niet foutloos lezen.", detail: null, action: null, failedAt: "2026-11-17T09:00:00Z" },
  ];
  vi.mocked(apiFetch).mockResolvedValue(response({ items }));
  const onCountChange = vi.fn();
  render(<SourceProblemsPanel onCountChange={onCountChange} />);
  const irregularGroup = (await screen.findByRole("heading", { name: /Onregelmatige tijdstempels/ })).closest("section")!;
  // The explanation is said once: its first sentence visible, the rest behind Uitleg.
  expect(within(irregularGroup).getAllByText(/onregelmatige tijdstempels \(dubbele/)).toHaveLength(1);
  expect(within(irregularGroup).getByText(/onregelmatige tijdstempels \(dubbele/)).toBeVisible();
  expect(within(irregularGroup).getByText(/daardoor kan Tdarr geen betrouwbare omzetting maken/i)).not.toBeVisible();
  // The action that all three share is said once too.
  expect(within(irregularGroup).getAllByText(/Vervang dit bestand door een nieuwe versie/)).toHaveLength(1);
  // One compact row per file, with what is unique to it.
  const rows = within(irregularGroup).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  expect(within(rows[0]!).getByText("The Walking Dead · S07E01")).toBeInTheDocument();
  expect(within(rows[0]!).getByText("Sonarr")).toBeInTheDocument();
  expect(within(rows[0]!).getByText(/Vastgesteld/)).toBeInTheDocument();
  expect(within(rows[0]!).getByRole("button", { name: /Kopieer titel/ })).toBeInTheDocument();
  expect(within(rows[0]!).getByRole("button", { name: /Kopieer pad/ })).toBeInTheDocument();
  expect(within(rows[0]!).getByText("Technische foutmelding")).toBeInTheDocument();
  expect(within(rows[0]!).getByText("pts error 1")).not.toBeVisible();
  expect(within(irregularGroup).getByText("3 bestanden")).toBeInTheDocument();
  const damagedGroup = screen.getByRole("heading", { name: /Bron beschadigd/ }).closest("section")!;
  expect(within(damagedGroup).getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByText("4 te vervangen")).toBeInTheDocument();
  await vi.waitFor(() => expect(onCountChange).toHaveBeenLastCalledWith(4));
});

it("keeps a differing explanation or action on the row it belongs to", async () => {
  const other = { ...irregular(2, "S07E02", "2026-11-18T02:00:00Z"), summary: "Andere uitleg voor deze aflevering.", action: "Zoek een andere release." };
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [irregular(1, "S07E01", "2026-11-18T01:00:00Z"), other] }));
  render(<SourceProblemsPanel />);
  const group = (await screen.findByRole("heading", { name: /Onregelmatige tijdstempels/ })).closest("section")!;
  const rows = within(group).getAllByRole("listitem");
  expect(within(rows[1]!).getByText(/Andere uitleg voor deze aflevering/)).toBeInTheDocument();
  expect(within(rows[1]!).getByText(/Zoek een andere release/)).toBeInTheDocument();
  expect(within(rows[0]!).getByText(/Vervang dit bestand/)).toBeInTheDocument();
});

it("copies the title and the path of a row", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [irregular(1, "S07E01", "2026-11-18T01:00:00Z")] }));
  render(<SourceProblemsPanel />);
  fireEvent.click(await screen.findByRole("button", { name: /Kopieer titel/ }));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("The Walking Dead"));
  expect(await screen.findByRole("button", { name: /Titel gekopieerd/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Kopieer pad/ }));
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("/mnt/media/Series/TWD/The Walking Dead - S07E01.mkv"));
});

it("splits an explanation only at the end of a sentence, never at a colon", () => {
  expect(splitFirstSentence("De bron is beschadigd: FFmpeg kon de video niet foutloos lezen.")).toEqual({ first: "De bron is beschadigd: FFmpeg kon de video niet foutloos lezen.", rest: null });
  expect(splitFirstSentence("Eerste zin; tweede deel. Derde.")).toEqual({ first: "Eerste zin.", rest: "Tweede deel. Derde." });
});

it("has one Uitleg per group and none for the section above it", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [irregular(1, "S07E01", "2026-11-18T01:00:00Z")] }));
  render(<SourceProblemsPanel />);
  await screen.findByRole("heading", { name: /Onregelmatige tijdstempels/ });
  expect(screen.getAllByText("Uitleg")).toHaveLength(1);
  // The section line keeps the safety notes visible.
  expect(screen.getByText(/het dashboard verwijdert niets/)).toBeVisible();
});

it("stays out of the way when there are no source problems", async () => {
  vi.mocked(apiFetch).mockResolvedValue(response({ items: [] }));
  const onCountChange = vi.fn();
  const view = render(<SourceProblemsPanel onCountChange={onCountChange} />);
  await vi.waitFor(() => expect(onCountChange).toHaveBeenCalledWith(0));
  expect(view.container).toBeEmptyDOMElement();
});
