import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { actionableRemuxCount, offsetLine, RemuxAdvicePanel } from "../components/RemuxAdvicePanel";
import type { RemuxAdvicePayload } from "../lib/api";

const payload: RemuxAdvicePayload = {
  available: true, label: "vergelijken", generatedAt: "2026-12-19T22:00:00Z", targetVmaf: 95,
  items: [
    { torrent: "b", release: "Unknown.2019", file: "Unknown.mkv", status: "unmatched", sourceKind: "web", detail: "Geen eenduidige titel in de bibliotheek gevonden" },
    { torrent: "a", release: "Dune.2021.REMUX", file: "Dune.mkv", status: "replace", sourceKind: "remux", title: "Dune", secondaryTitle: "2021",
      libraryBytes: 9_000_000_000, libraryVmaf: 91.24, av1Vmaf: 95.31, av1PredictedBytes: 6_000_000_000, av1CopiedBytes: 2_000_000_000, offsetSeconds: 12.375,
      downloadBytes: 30_000_000_000, downloadResolution: "1920x1080", downloadCodec: "h264", libraryResolution: "1920x1080", libraryCodec: "h264" },
    { torrent: "c", release: "Twins.1988.2160p.WEB-DL", file: "Twins.mkv", status: "differs", sourceKind: "web", title: "Twins", secondaryTitle: "1988",
      libraryBytes: 4_000_000_000, libraryResolution: "1920x1080", libraryCodec: "h264", libraryVmaf: 88.4,
      downloadBytes: 3_000_000_000, downloadResolution: "1920x1080", downloadCodec: "av1", downloadVmaf: 93.6, downloadBitrate: 6_400_000,
      detail: "De beelden verschillen; welke beter is, zie je alleen zelf" },
    { torrent: "d", release: "Heat.1995.2160p.WEB-DL.DV", file: "Heat.mkv", status: "higher-resolution", sourceKind: "web", title: "Heat", secondaryTitle: "1995",
      libraryBytes: 8_000_000_000, libraryResolution: "1920x1080", libraryCodec: "hevc",
      downloadBytes: 20_000_000_000, downloadResolution: "3840x2160", downloadCodec: "hevc", downloadHdr: "Dolby Vision", libraryVmaf: null, downloadVmaf: null },
  ],
};

describe("RemuxAdvicePanel", () => {
  it("puts a remux next to the AV1 that it makes", () => {
    render(<RemuxAdvicePanel initial={payload} />);
    const dune = screen.getAllByRole("listitem")[0]!;
    expect(within(dune).getByText("Dune · 2021")).toBeInTheDocument();
    // The saving is part of the advice: 9 GB now, 6 GB as AV1 from the remux.
    expect(within(dune).getByText("Vervangen loont · 3 GB kleiner")).toBeInTheDocument();
    expect(dune).toHaveTextContent("Huidige versie9 GB · 1080p · H.264 · SDR · VMAF 91,2");
    expect(dune).toHaveTextContent("AV1 uit de remux6 GB · VMAF 95,3 · waarvan 2 GB audio en ondertitels, ongewijzigd overgenomen");
    expect(dune).toHaveTextContent("De download begint 12,4 s later (andere intro of logo); gemeten op dezelfde beelden");
  });

  it("says which version starts later, and nothing without a shift", () => {
    expect(offsetLine(-3)).toBe("Je huidige versie begint 3 s later (andere intro of logo); gemeten op dezelfde beelden");
    render(<RemuxAdvicePanel initial={payload} />);
    expect(screen.getAllByRole("listitem")[2]).not.toHaveTextContent("andere intro");
  });

  it("compares an encode or WEB-DL as it is, both ways, and says when you must look yourself", () => {
    render(<RemuxAdvicePanel initial={payload} />);
    const [, heat, twins] = screen.getAllByRole("listitem");
    expect(heat).toHaveTextContent("Hogere resolutie");
    expect(heat).toHaveTextContent("WEB-DL20 GB · 2160p · HEVC · Dolby Vision");
    expect(heat).not.toHaveTextContent("VMAF");
    expect(twins).toHaveTextContent("Verschilt, zelf bekijken");
    expect(twins).toHaveTextContent("WEB-DL3 GB · 1080p · AV1 · SDR · 6,4 Mbit/s · VMAF 93,6");
    expect(twins).toHaveTextContent("Huidige versie4 GB · 1080p · H.264 · SDR · VMAF 88,4");
    expect(twins).not.toHaveTextContent("AV1 uit de remux");
  });

  it("shows a cropped frame as its resolution class and counts what asks for a look", () => {
    const cropped: RemuxAdvicePayload = { ...payload, items: [{ ...payload.items[2]!, downloadResolution: "1920x800", libraryResolution: "1920x1080" }] };
    const { container } = render(<RemuxAdvicePanel initial={cropped} />);
    expect(within(container).getByRole("listitem")).toHaveTextContent("WEB-DL3 GB · 1080p · AV1");
    expect(actionableRemuxCount(payload)).toBe(3);
    expect(actionableRemuxCount({ available: false, reason: "missing" })).toBe(0);
    expect(actionableRemuxCount(null)).toBe(0);
  });

  it("names an unmatched download once and keeps a waiting row to its label", () => {
    const { container } = render(<RemuxAdvicePanel initial={{ ...payload, items: [
      { torrent: "x", release: "Some.Release.2019.WEB-DL", file: "Some.Release.2019.WEB-DL.mkv", status: "unmatched", sourceKind: "web", detail: "Geen eenduidige titel in de bibliotheek gevonden" },
      { torrent: "y", release: "Big.Remux.2023", file: "Big.Remux.2023.mkv", status: "incomplete", sourceKind: "remux", detail: "Nog niet volledig gedownload" },
    ] }} />);
    const [unmatched, waiting] = within(container).getAllByRole("listitem");
    expect(unmatched!.querySelector(".remux-row__file")).toHaveTextContent(/^WEB-DL$/);
    expect(waiting).toHaveTextContent("Nog aan het downloaden");
    expect(waiting).not.toHaveTextContent("Nog niet volledig gedownload");
  });

  it("explains how to use it when nothing is labelled yet, and when it does not run", () => {
    const { container, rerender } = render(<RemuxAdvicePanel initial={{ ...payload, items: [] }} />);
    expect(screen.getByText("Nog geen download met dit label.")).toBeInTheDocument();
    expect(container.querySelector(".remux-advice__intro code")).toHaveTextContent("vergelijken");
    rerender(<RemuxAdvicePanel initial={{ available: false, reason: "missing" }} key="off" />);
    expect(screen.getByText("De vergelijking draait nog niet op deze server.")).toBeInTheDocument();
  });
});
