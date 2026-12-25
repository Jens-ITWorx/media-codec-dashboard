import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodecLabWorkspace } from "../components/CodecLabWorkspace";
import { useCodecLabExperiments } from "../hooks/useCodecLabExperiments";
import type { CodecLabExperiment } from "../lib/codecLab";
import { setCsrfToken } from "../lib/auth";

const fixture: CodecLabExperiment = {
  schemaVersion: 1,
  experimentId: "sample-a-av1-cq30-run-0001",
  createdAt: "2026-09-06T00:00:00Z",
  sample: {
    id: "open-sample-a", sha256: "a".repeat(64), durationSeconds: 60,
    width: 3840, height: 2160, frameRate: 24, bitDepth: 10, dynamicRange: "hdr10",
  },
  encoder: {
    implementation: "example-encoder", version: "1.0.0", build: "synthetic-build",
    codec: "av1", arguments: ["--quality", "30"],
  },
  decoder: { implementation: "example-decoder", version: "1.0.0" },
  output: {
    sha256: "b".repeat(64), sizeBytes: 125_000_000, bitrateBitsPerSecond: 16_666_666.67,
    container: "mkv", pixelFormat: "yuv420p10le", bitDepth: 10,
  },
  metrics: {
    encodeSeconds: 900, encodeFps: 1.6, decodeSeconds: 30, decodeFps: 48,
    xpsnr: { value: 43.2, implementation: "example-metric-tool", version: "1.0.0" },
  },
  environment: { os: "Linux", architecture: "x86_64", toolchain: "synthetic example" },
};

function CodecLabRoute() {
  const { data, error, loading, refreshing, retry, loadMore, refresh } = useCodecLabExperiments(true);
  return <CodecLabWorkspace data={data} error={error} loading={loading} refreshing={refreshing} onImported={refresh} onLoadMore={loadMore} onRetry={retry} />;
}

function selectExport(contents: string) {
  const file = Object.assign(new File([contents], "experiment.json", { type: "application/json" }), {
    text: async () => contents,
  });
  fireEvent.change(screen.getByLabelText("Kies een Codec Lab-export (.json)"), { target: { files: [file] } });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
});

describe("Codec Lab", () => {
  it("identifies a measured operating point and exposes failed output checks before opening technical details", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ experiments: [{
      ...fixture, encoder: { ...fixture.encoder, arguments: ["--qp=110"] },
      output: { ...fixture.output, streamIntegrityPassed: false, hdrMetadataPassed: false },
      metrics: { ...fixture.metrics, xpsnr: null },
    }] })));
    render(<CodecLabRoute />);
    const experiment = within(await screen.findByRole("article", { name: /open-sample-a/ }));
    expect(experiment.getByRole("heading")).toHaveTextContent("QP 110");
    expect(experiment.getByText("Streamcontrole mislukt · HDR-metadatacontrole mislukt")).toBeVisible();
    expect(experiment.getByText("Geen kwaliteitsmeting bij deze proef.")).toBeVisible();
    expect(experiment.getByText(fixture.sample.sha256)).not.toBeVisible();
  });

  it("previews a selected export locally, requires confirmation, blocks a second submit and refreshes on receipt", async () => {
    let confirmReceipt!: (response: Response) => void;
    const posted = new Promise<Response>((resolve) => { confirmReceipt = resolve; });
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ experiments: [] }))
      .mockReturnValueOnce(posted)
      .mockResolvedValueOnce(Response.json({ experiments: [fixture] }));
    vi.stubGlobal("fetch", fetcher);
    setCsrfToken("test-csrf");
    render(<CodecLabRoute />);

    fireEvent.click(await screen.findByText("Experiment importeren"));
    selectExport("no json");
    expect(await screen.findByRole("alert")).toHaveTextContent("niet als JSON lezen");
    selectExport(JSON.stringify(fixture));
    const confirm = await screen.findByRole("button", { name: "Import bevestigen" });
    expect(screen.getByText(fixture.experimentId)).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const [path, options] = fetcher.mock.calls[1]!;
    expect(path).toBe("/api/codec-lab/experiments");
    expect(options.method).toBe("POST");
    expect(options.credentials).toBe("same-origin");
    expect(options.headers.get("x-csrf-token")).toBe("test-csrf");
    expect(JSON.parse(options.body)).toEqual(fixture);
    confirmReceipt(Response.json({ experimentId: fixture.experimentId, payloadSha256: "c".repeat(64) }, { status: 201 }));
    expect(await screen.findByText(`Experiment geïmporteerd: ${fixture.experimentId}.`)).toBeVisible();
    expect(await screen.findByRole("article", { name: fixture.sample.id })).toBeVisible();
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("keeps a rejected export available, verifies the receipt and recognizes an identical repeat", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ experiments: [] }))
      .mockResolvedValueOnce(Response.json({ error: "Dit experiment-ID hoort al bij andere meetgegevens." }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ experimentId: "other", payloadSha256: "c".repeat(64) }))
      .mockResolvedValueOnce(Response.json({ experimentId: fixture.experimentId, payloadSha256: "c".repeat(64) }))
      .mockResolvedValueOnce(Response.json({ experiments: [fixture] }));
    vi.stubGlobal("fetch", fetcher);
    render(<CodecLabRoute />);
    fireEvent.click(await screen.findByText("Experiment importeren"));
    selectExport(JSON.stringify(fixture));
    const confirm = await screen.findByRole("button", { name: "Import bevestigen" });
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("andere meetgegevens");
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("nog niet bevestigd");
    fireEvent.click(confirm);
    expect(await screen.findByText(`Dit experiment was al geïmporteerd: ${fixture.experimentId}.`)).toBeVisible();
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5));
  });
  it("shows separate research evidence with provenance and measured values", async () => {
    const experiments = [fixture, { ...fixture, sample: { ...fixture.sample, id: "sample-b" }, experimentId: "sample-b-av1-cq30-run-0001", metrics: {
      ...fixture.metrics, xpsnr: null, ssim: { value: 0.998321, implementation: "metric-tool", model: "reference-model" },
    } }];
    const fetcher = vi.fn().mockResolvedValue(Response.json({ experiments }));
    vi.stubGlobal("fetch", fetcher);
    render(<CodecLabRoute />);

    expect(screen.getByRole("status")).toHaveTextContent("Codec Lab laden…");
    const first = await screen.findByRole("article", { name: fixture.sample.id });
    const card = within(first);
    expect(screen.getByText(/Alleen voor onderzoek.*kwaliteitsbeslissingen/u)).toBeVisible();
    expect(card.getByText("43,2 dB")).toBeVisible();
    expect(card.getByText("1,6 fps")).toBeInTheDocument();
    expect(card.getByText("48 fps")).toBeInTheDocument();
    expect(card.getByText("900 s")).toBeInTheDocument();
    expect(card.getByText("30 s")).toBeInTheDocument();
    expect(card.getByText("16,67 Mbit/s")).toBeInTheDocument();
    expect(card.getByText("125 MB")).toBeInTheDocument();
    fireEvent.click(card.getByText("Herkomst en instellingen"));
    expect(card.getByText(fixture.experimentId)).toBeVisible();
    expect(card.getByText("example-metric-tool · 1.0.0")).toBeVisible();
    expect(card.getByText(fixture.sample.sha256)).toBeVisible();
    expect(card.getByText("example-encoder · 1.0.0 · synthetic-build")).toBeVisible();
    expect(card.getByText("example-decoder · 1.0.0")).toBeVisible();
    expect(card.getByText("synthetic example")).toBeVisible();
    expect(card.getByText("1", { selector: "dd" })).toBeVisible();
    const next = within(screen.getByRole("article", { name: "sample-b" }));
    expect(next.getByText("0,998321")).toBeInTheDocument();
    expect(next.getByText("metric-tool · reference-model")).toBeInTheDocument();
    expect(next.queryByText("XPSNR")).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith("/api/codec-lab/experiments", expect.objectContaining({ credentials: "same-origin" }));
    expect(fetcher.mock.calls[0]![1].method ?? "GET").toBe("GET");
  });

  it("puts only trials of the same sample on one shelf: equal height, the width is the output size", async () => {
    const trial = (id: string, sha: string, codec: string, sizeBytes: number, sampleId = "open-sample-a") => ({
      ...fixture, experimentId: id, sample: { ...fixture.sample, id: sampleId, sha256: sha.repeat(64) },
      encoder: { ...fixture.encoder, codec }, output: { ...fixture.output, sizeBytes },
    });
    const experiments = [
      trial("a-av1", "a", "av1", 125_000_000),
      trial("c-av1", "c", "av1", 90_000_000, "sample-c"),
      trial("a-hevc", "a", "hevc", 250_000_000),
      // The same name, another source: not the same fragment, so not the same shelf.
      trial("d-h264", "d", "h264", 400_000_000),
    ];
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ experiments })));
    render(<CodecLabRoute />);
    await screen.findAllByRole("article");
    const shelves = screen.getAllByRole("list", { name: /^Fragment / });
    expect(shelves).toHaveLength(3);
    const trials = (shelf: HTMLElement) => within(shelf).getAllByRole("listitem");
    const [first, second, third] = shelves as [HTMLElement, HTMLElement, HTMLElement];
    expect(first).toHaveAccessibleName(`Fragment open-sample-a, SHA-256 ${"a".repeat(12)}: breedte is de bestandsgrootte`);
    expect(trials(first).map((item) => item.textContent)).toEqual(["AV1125 MB", "HEVC250 MB"]);
    const bar = (item: HTMLElement) => item.querySelector<HTMLElement>(".codec-lab__bar")!;
    // One scale per shelf: the largest trial of this sample is the full width.
    expect(bar(trials(first)[0]!)).toHaveStyle({ width: "50%" });
    expect(bar(trials(first)[1]!)).toHaveStyle({ width: "100%" });
    // The height is the same for every trial: only the width carries the size.
    for (const item of [...trials(first), ...trials(second), ...trials(third)]) expect(bar(item).style.height).toBe("");
    expect(trials(second)).toHaveLength(1);
    expect(bar(trials(second)[0]!)).toHaveStyle({ width: "100%" });
    expect(trials(third)).toHaveLength(1);
    expect(third).toHaveAccessibleName(`Fragment open-sample-a, SHA-256 ${"d".repeat(12)}: breedte is de bestandsgrootte`);
    // The trials themselves stay, each with all its measurements.
    expect(screen.getAllByRole("article")).toHaveLength(4);
  });

  it("treats request and malformed response failures as errors and can retry to the empty state", async () => {
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ unexpected: [] }))
      .mockResolvedValueOnce(Response.json({ experiments: [] }));
    vi.stubGlobal("fetch", fetcher);
    render(<CodecLabRoute />);

    expect(await screen.findByRole("alert")).toHaveTextContent("(503)");
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("onvolledig antwoord");
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    expect(await screen.findByText("Geen geïmporteerde experimenten")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("retains existing experiments when loading and retrying the next page", async () => {
    const next = { ...fixture, sample: { ...fixture.sample, id: "sample-b" }, experimentId: "sample-b-av1-cq30-run-0001" };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ experiments: [fixture], nextOffset: 1 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ experiments: [fixture, next] }));
    vi.stubGlobal("fetch", fetcher);
    render(<CodecLabRoute />);

    fireEvent.click(await screen.findByRole("button", { name: "Meer resultaten" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("De laatst geladen resultaten blijven zichtbaar.");
    expect(screen.getByRole("article", { name: fixture.sample.id })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Opnieuw proberen" }));
    expect(await screen.findByRole("article", { name: next.sample.id })).toBeInTheDocument();
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Meer resultaten" })).not.toBeInTheDocument();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/api/codec-lab/experiments", "/api/codec-lab/experiments?offset=1", "/api/codec-lab/experiments?offset=1",
    ]);
  });
});
