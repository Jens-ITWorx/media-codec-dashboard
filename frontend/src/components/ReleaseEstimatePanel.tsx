import { useEffect, useRef, useState, type FormEvent } from "react";
import { estimateRelease, type ReleaseEstimateResult, type ReleaseFacts, type ReleaseLibraryFacts } from "../lib/api";
import { formatBytes, formatCodec, parseSizeInput } from "../lib/formatters";
import {
  addToHistory, groupHistory, NOT_STORED, readHistory, writeHistory, type EstimateHistoryEntry, type EstimateRowKey, type EstimateRows,
} from "../lib/releaseEstimateHistory";

const VERDICT_LABELS: Record<NonNullable<ReleaseEstimateResult["verdict"]>["kind"], string> = {
  promising: "Kansrijk",
  doubtful: "Twijfelachtig",
  "not-better": "Waarschijnlijk niet beter",
};
const SOURCE_LABELS: Record<ReleaseFacts["source"], string> = {
  remux: "Remux", "uhd-bluray": "UHD Blu-ray", bluray: "Blu-ray", web: "WEB", hdtv: "HDTV", dvd: "DVD", unknown: "niet in NFO",
};
const NOT_IN_NFO = "niet in NFO";
const NOT_KNOWN = "niet bekend";
const NO_EDITION = "niet genoemd";

function mbps(value: number): string {
  return `${(value / 1e6).toLocaleString("nl-NL", { maximumFractionDigits: 1 })} Mb/s`;
}

function joined(parts: Array<string | null | undefined>, empty: string): string {
  const present = parts.filter((part): part is string => Boolean(part));
  return present.length > 0 ? present.join(" · ") : empty;
}

function releaseHdr(release: ReleaseFacts): string {
  if (release.hdr.length === 0) return release.hdrStated ? "geen" : NOT_IN_NFO;
  return release.hdr.map((format) => format === "DV" && release.dvProfile !== null ? `DV (profiel ${release.dvProfile})` : format).join(" + ");
}

function libraryHdr(library: ReleaseLibraryFacts): string {
  if (!library.hdrKnown) return NOT_KNOWN;
  if (library.hdr.length === 0) return "geen (SDR)";
  return library.hdr.map((format) => format === "DV" && library.dvOnly ? "DV (zonder HDR10-basis)" : format).join(" + ");
}

function layout(channels: number): string {
  return ({ 8: "7.1", 6: "5.1", 2: "2.0", 1: "1.0" } as Record<number, string>)[channels] ?? `${channels} kanalen`;
}

/** "TrueHD Atmos, AC3 · 7.1": Atmos rides on the codec that carries it. */
function audioText(codecs: string[], atmos: boolean | null, channels: number | null): string | null {
  const named = codecs.map((codec, index) => (index === 0 && atmos ? `${codec} Atmos` : codec));
  if (named.length === 0 && atmos) named.push("Atmos");
  const parts = [named.join(", ") || null, channels !== null ? layout(channels) : null];
  return parts.some(Boolean) ? joined(parts, "") : null;
}

function releaseRows(release: ReleaseFacts): EstimateRows {
  return {
    resolution: release.resolutionClass === null ? NOT_IN_NFO
      : release.width !== null && release.height !== null ? `${release.resolutionClass}p (${release.width}×${release.height})` : `${release.resolutionClass}p`,
    hdr: releaseHdr(release),
    edition: release.edition ?? NO_EDITION,
    video: joined([
      release.codec ? formatCodec(release.codec) : null,
      release.crf !== null ? `CRF ${release.crf.toLocaleString("nl-NL")}` : null,
      release.videoBitrateBps !== null ? mbps(release.videoBitrateBps) : release.totalBitrateBps !== null ? `${mbps(release.totalBitrateBps)} totaal` : null,
      release.sourceBitrateBps !== null ? `bron ${mbps(release.sourceBitrateBps)}` : null,
    ], NOT_IN_NFO),
    audio: audioText(release.audio.codecs, release.audio.atmos, release.audio.channels) ?? NOT_IN_NFO,
    source: SOURCE_LABELS[release.source],
    size: release.sizeBytes !== null ? `${formatBytes(release.sizeBytes)}${release.perEpisode ? " per aflevering" : ""}` : NOT_IN_NFO,
  };
}

/** What your file is on disk: a platform conversion of the download its name still describes. */
function librarySource(library: ReleaseLibraryFacts): string {
  const transcode = library.transcode;
  if (!transcode) return library.sourceTier ?? NOT_KNOWN;
  const kind = transcode.gpu === null ? "Omgezet door het platform" : `${transcode.gpu ? "GPU-transcode" : "CPU-encode"} (${transcode.encoder})`;
  const score = transcode.metric
    ? `${transcode.metric.name} ${transcode.metric.score.toLocaleString("nl-NL", { maximumFractionDigits: 1 })}${transcode.metric.name === "XPSNR" ? " dB" : ""}` : null;
  const facts = sourceFacts(transcode);
  const from = library.sourceTier ? ` van ${library.sourceTier}${facts.length > 0 ? ` (${facts.join(", ")})` : ""}`
    : facts.length > 0 ? ` van ${facts.join(", ")}` : "";
  return joined([`${kind}${from}`, score, transcode.share], NOT_KNOWN);
}

/** What is known of the download your file was made from: its codec and size. */
function sourceFacts(transcode: NonNullable<ReleaseLibraryFacts["transcode"]>): string[] {
  return [transcode.sourceCodec ? formatCodec(transcode.sourceCodec) : null, transcode.sourceSizeBytes ? formatBytes(transcode.sourceSizeBytes) : null]
    .filter((part): part is string => part !== null);
}

/**
 * What the estimate weighs a release against. A new download is converted again, so with a conversion measured close
 * to its source that source is the bar; without that measurement it is the file you have.
 */
function comparisonBasis(library: ReleaseLibraryFacts): string | null {
  const transcode = library.transcode;
  if (!transcode) return null;
  if (transcode.metric?.passed) {
    const source = joined([library.sourceTier, ...sourceFacts(transcode)], "");
    return `Vergeleken met de bron van jouw versie${source ? `: ${source}` : ""}. Een nieuwe download wordt ook weer omgezet, dus telt welke bron beter is.`;
  }
  const why = transcode.metric ? "de omzetting haalde de meting tegenover de bron niet"
    : transcode.share ? "niet elke aflevering is omgezet en gemeten tegenover haar bron" : "de omzetting is niet gemeten tegenover de bron";
  return `Vergeleken met jouw versie zelf: ${why}.`;
}

function libraryRows(library: ReleaseLibraryFacts): EstimateRows {
  return {
    resolution: library.resolutionClass !== null ? `${library.resolutionClass}p` : NOT_KNOWN,
    hdr: libraryHdr(library),
    edition: library.edition ?? NO_EDITION,
    video: joined([
      library.codec ? formatCodec(library.codec) : null,
      library.videoBitrateBps !== null ? mbps(library.videoBitrateBps) : library.totalBitrateBps !== null ? `${mbps(library.totalBitrateBps)} totaal` : null,
    ], NOT_KNOWN),
    audio: (library.audio && audioText(library.audio.codecs, library.audio.atmos, library.audio.channels)) ?? NOT_KNOWN,
    source: librarySource(library),
    size: library.sizeBytes !== null ? `${formatBytes(library.sizeBytes)}${library.episodes ? ` (${library.episodes} afleveringen)` : ""}` : NOT_KNOWN,
  };
}

const ROWS: ReadonlyArray<readonly [EstimateRowKey, string]> = [
  ["resolution", "Resolutie"], ["hdr", "HDR"], ["edition", "Versie"], ["video", "Video"], ["audio", "Audio"], ["source", "Bron"], ["size", "Grootte"],
];
const NO_AUDIO = new Set([NOT_IN_NFO, NOT_KNOWN, NOT_STORED]);

/** The cut row only when one side names a cut, the audio row only when one side knows its audio. */
function visibleRows(columns: Array<EstimateRows | null>) {
  return ROWS.filter(([key]) => (key !== "edition" || columns.some((column) => column && column.edition !== NO_EDITION))
    && (key !== "audio" || columns.some((column) => column && !NO_AUDIO.has(column.audio))));
}

function EstimateResult({ result, onChoose, busy }: { result: ReleaseEstimateResult; onChoose: (key: string) => void; busy: boolean }) {
  const ownRows = releaseRows(result.release);
  const theirRows = result.library ? libraryRows(result.library) : null;
  const { match, verdict } = result;
  const rows = visibleRows([ownRows, theirRows]);
  const basis = result.library ? comparisonBasis(result.library) : null;
  return <div className="release-estimate__result" aria-live="polite">
    {verdict ? <p className={`release-estimate__verdict release-estimate__verdict--${verdict.kind}`} data-testid="release-estimate-verdict">
      <strong>{VERDICT_LABELS[verdict.kind]}</strong> · inschatting, niet gemeten
    </p> : null}
    {basis ? <p className="release-estimate__basis" data-testid="release-estimate-basis">{basis}</p> : null}
    {match.note ? <p className="release-estimate__note">{match.note}</p> : null}
    {match.status === "not-found" ? <p className="release-estimate__state">Niet gevonden in je bibliotheek. Pas de releasenaam aan.</p> : null}
    {match.status === "unparsed" ? <p className="release-estimate__state">Geen titel herkend in de releasenaam. Pas de releasenaam aan.</p> : null}
    {match.status === "ambiguous" ? <fieldset className="release-estimate__choices" disabled={busy}>
      <legend>Welke versie bedoel je?</legend>
      {match.candidates.map((candidate) => <label key={candidate.key}>
        <input name="release-estimate-target" onChange={() => onChoose(candidate.key)} type="radio" value={candidate.key} />{candidate.label}
      </label>)}
    </fieldset> : null}
    {verdict && verdict.reasons.length > 0 ? <ul className="release-estimate__reasons">{verdict.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
    <table className="release-estimate__facts">
      <thead><tr><th scope="col"><span className="sr-only">Eigenschap</span></th><th scope="col">Release</th>{theirRows ? <th scope="col">Jouw versie{result.library ? <small>{result.library.label}</small> : null}</th> : null}</tr></thead>
      <tbody>{rows.map(([key, label]) => <tr key={key}><th scope="row">{label}</th><td>{ownRows[key]}</td>{theirRows ? <td>{theirRows[key]}</td> : null}</tr>)}</tbody>
    </table>
    <p className="release-estimate__hint">Zeker weten? Voeg hem in Deluge toe met het label <code>vergelijken</code>; dan wordt hij gemeten.</p>
  </div>;
}

function removeButtons(root: HTMLElement | null): HTMLButtonElement[] {
  return Array.from(root?.querySelectorAll<HTMLButtonElement>(".release-estimate__history .release-estimate__remove") ?? []);
}

type RemoveHandler = (entry: EstimateHistoryEntry, button: HTMLButtonElement) => void;

function RemoveButton({ entry, onRemove }: { entry: EstimateHistoryEntry; onRemove: RemoveHandler }) {
  return <button aria-label={`Verwijder ${entry.name} (tegenover ${entry.libraryLabel})`} className="release-estimate__remove" onClick={(event) => onRemove(entry, event.currentTarget)} type="button">×</button>;
}

function EstimateHistory({ entries, onRemove, onClear }: { entries: EstimateHistoryEntry[]; onRemove: RemoveHandler; onClear: () => void }) {
  const groups = groupHistory(entries);
  const single = groups.filter((group) => group.entries.length === 1).map((group) => group.entries[0]!);
  return <section aria-labelledby="release-estimate-history" className="release-estimate__history">
    <div className="release-estimate__history-head">
      <h5 id="release-estimate-history">Eerdere inschattingen</h5>
      <button className="release-estimate__clear" onClick={onClear} type="button">Lijst wissen</button>
    </div>
    <p className="release-estimate__intro">Alleen in deze browser bewaard, zonder NFO-tekst. Releases tegenover dezelfde versie staan naast elkaar.</p>
    {groups.filter((group) => group.entries.length > 1).map((newestFirst) => {
      // Oldest on the left: the columns read in the order you looked the releases up.
      const group = { ...newestFirst, entries: [...newestFirst.entries].reverse() };
      const library = newestFirst.entries.find((entry) => entry.library)?.library ?? null;
      const rows = visibleRows([library, ...group.entries.map((entry) => entry.release)]);
      return <div className="release-estimate__compare" key={group.key}>
        <table className="release-estimate__facts">
          <caption>Naast elkaar: {group.label}</caption>
          <thead><tr>
            <th scope="col"><span className="sr-only">Eigenschap</span></th>
            {library ? <th scope="col">Jouw versie</th> : null}
            {group.entries.map((entry) => <th key={entry.name} scope="col"><span className="release-estimate__name">{entry.name}</span></th>)}
          </tr></thead>
          <tbody>
            <tr><th scope="row">Oordeel</th>{library ? <td>—</td> : null}{group.entries.map((entry) => <td key={entry.name}>{entry.verdict ? VERDICT_LABELS[entry.verdict] : "—"}</td>)}</tr>
            {rows.map(([key, label]) => <tr key={key}><th scope="row">{label}</th>{library ? <td>{library[key]}</td> : null}{group.entries.map((entry) => <td key={entry.name}>{entry.release[key]}</td>)}</tr>)}
            <tr className="release-estimate__actions"><th scope="row"><span className="sr-only">Verwijderen</span></th>{library ? <td /> : null}
              {group.entries.map((entry) => <td key={entry.name}><RemoveButton entry={entry} onRemove={onRemove} /></td>)}</tr>
          </tbody>
        </table>
      </div>;
    })}
    {single.length > 0 ? <ul className="release-estimate__earlier">{single.map((entry) => <li key={`${entry.key}|${entry.name}`}>
      <span className="release-estimate__name">{entry.name}</span>
      <span>{entry.libraryLabel}{entry.verdict ? ` · ${VERDICT_LABELS[entry.verdict]}` : ""}</span>
      <RemoveButton entry={entry} onRemove={onRemove} />
    </li>)}</ul> : null}
  </section>;
}

/** Paste a release name and its NFO from a tracker page: an estimate against your own version, before downloading. */
export function ReleaseEstimatePanel() {
  const [releaseName, setReleaseName] = useState("");
  const [nfo, setNfo] = useState("");
  const [size, setSize] = useState("");
  const [result, setResult] = useState<ReleaseEstimateResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const [history, setHistory] = useState<EstimateHistoryEntry[]>(() => readHistory());
  const rootRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  /** Position of the remove button that was used, so focus lands on the one now in its place. */
  const focusAfterRemove = useRef<number | null>(null);

  useEffect(() => {
    const index = focusAfterRemove.current;
    if (index === null) return;
    focusAfterRemove.current = null;
    const buttons = removeButtons(rootRef.current);
    (buttons[Math.min(index, buttons.length - 1)] ?? nameRef.current)?.focus();
  }, [history]);

  function removeEntry(entry: EstimateHistoryEntry, button: HTMLButtonElement) {
    focusAfterRemove.current = Math.max(0, removeButtons(rootRef.current).indexOf(button));
    updateHistory((current) => current.filter((other) => !(other.name === entry.name && other.key === entry.key)));
  }

  function clearHistory() {
    focusAfterRemove.current = 0;
    updateHistory(() => []);
  }

  /** From the list on screen, so a browser that refuses to store it still keeps it for this visit. */
  function updateHistory(change: (current: EstimateHistoryEntry[]) => EstimateHistoryEntry[]) {
    setHistory((current) => {
      const next = change(current);
      writeHistory(next);
      return next;
    });
  }

  function remember(estimate: ReleaseEstimateResult) {
    if (estimate.match.status !== "matched" || !estimate.match.selected || !estimate.library) return;
    const entry: EstimateHistoryEntry = {
      name: estimate.release.name, key: estimate.match.selected, libraryLabel: estimate.library.label, verdict: estimate.verdict?.kind ?? null,
      release: releaseRows(estimate.release), library: libraryRows(estimate.library), savedAt: new Date().toISOString(),
    };
    updateHistory((current) => addToHistory(current, entry));
  }

  async function run(target?: string) {
    const sizeBytes = size.trim() ? parseSizeInput(size) : null;
    if (size.trim() && sizeBytes === null) { setError("Grootte niet herkend. Schrijf bijvoorbeeld 36,2 GB."); return; }
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError(null);
    try {
      const input = { releaseName: releaseName.trim(), nfo, ...(sizeBytes !== null ? { sizeBytes } : {}), ...(target ? { target } : {}) };
      const estimate = await estimateRelease(input, controller.signal);
      setResult(estimate);
      remember(estimate);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "De inschatting kon niet worden gemaakt");
    } finally {
      if (pending.current === controller) setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (releaseName.trim()) void run();
  }

  return <section aria-labelledby="release-estimate-title" className="release-estimate" ref={rootRef}>
    <h4 id="release-estimate-title">Release inschatten</h4>
    <p className="release-estimate__intro">Plak de releasenaam en de NFO van de trackerpagina. Je krijgt een inschatting tegenover je huidige versie; er wordt niets gedownload of bewaard.</p>
    <form className="release-estimate__form" onSubmit={submit}>
      <label>Releasenaam<input autoComplete="off" onChange={(event) => setReleaseName(event.target.value)} ref={nameRef} required spellCheck={false} value={releaseName} /></label>
      <label>NFO-tekst<textarea maxLength={30_000} onChange={(event) => setNfo(event.target.value)} rows={6} spellCheck={false} value={nfo} /></label>
      <label>Grootte (optioneel)<input autoComplete="off" onChange={(event) => setSize(event.target.value)} placeholder="bijv. 36,2 GB" value={size} /></label>
      <button disabled={busy} type="submit">{busy ? "Bezig…" : "Inschatten"}</button>
    </form>
    {error ? <p className="release-estimate__state" role="alert">{error}</p> : null}
    {result ? <EstimateResult busy={busy} onChoose={(key) => void run(key)} result={result} /> : null}
    {history.length > 0 ? <EstimateHistory
      entries={history}
      onClear={clearHistory}
      onRemove={removeEntry}
    /> : null}
  </section>;
}
