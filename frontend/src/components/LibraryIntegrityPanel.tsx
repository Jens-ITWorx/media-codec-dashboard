import { useLibraryIntegrity, type IntegrityIssue } from "../hooks/useLibraryIntegrity";
import { formatBytes, formatCount, formatDateTime } from "../lib/formatters";
import { Skeleton } from "./ui";

const reasons: Record<IntegrityIssue["reason"], string> = {
  "zero-run": "Aaneengesloten nulbytes gevonden",
  empty: "Bestand is leeg",
  "size-mismatch": "Grootte wijkt af van de bibliotheek",
  "read-error": "Bestand kon niet volledig worden gelezen",
  "path-rejected": "Pad of bestandstype is niet toegestaan voor deze controle",
  changed: "Bestand gewijzigd tijdens de controle",
};
const statuses = { running: "Bezig", paused: "Gepauzeerd", completed: "Afgerond" };

function Issue({ item }: { item: IntegrityIssue }) {
  const size = (bytes: number) => item.reason === "size-mismatch" ? `${formatCount(bytes)} bytes` : formatBytes(bytes);
  return <li className="integrity-issue">
    <div><strong>{item.title || item.path}</strong><p>{reasons[item.reason]}</p></div>
    <code>{item.path}</code>
    <dl>
      <div><dt>Op schijf</dt><dd>{item.actualBytes === null ? "Onbekend" : size(item.actualBytes)}</dd></div>
      {item.expectedBytes !== null ? <div><dt>In bibliotheek</dt><dd>{size(item.expectedBytes)}</dd></div> : null}
      {item.firstZeroOffset !== null ? <div><dt>Eerste verdacht nulblok</dt><dd>Byte {formatCount(item.firstZeroOffset)}</dd></div> : null}
      {item.longestZeroRun > 0 && item.firstZeroOffset !== null ? <div><dt>Langste nulblok</dt><dd>{formatCount(item.longestZeroRun)} bytes</dd></div> : null}
    </dl>
  </li>;
}

export default function LibraryIntegrityPanel() {
  const { data, busy, error, request, retry } = useLibraryIntegrity();
  const scan = data?.scan;
  const command = scan?.status === "running" ? "pause" : scan?.status === "paused" ? "resume" : "start";
  const commandLabel = command === "pause" ? "Pauzeren" : command === "resume" ? "Hervatten" :
    scan?.status === "completed" ? "Nieuwe volledige controle starten" : "Volledige controle starten";
  return <div className="integrity-panel">
    <p>De controle leest de bestanden uit de bibliotheek van begin tot eind en zoekt naar nulblokken van minstens 1 MiB, leesfouten en afwijkende bestandsgroottes. Een nulblok is een aanwijzing voor mogelijke schade. Volledigheid is alleen met een betrouwbare referentie vast te stellen.</p>
    {!data && !error ? <Skeleton label="Bestandscontrole laden…" lines={2} /> : null}
    {error ? <div className="integrity-panel__error" role="alert">
      <p>{error}{data ? " De laatst opgehaalde stand blijft zichtbaar." : ""}</p>
      <button className="ds-button" type="button" disabled={!!busy} onClick={() => void retry()}>Stand opnieuw ophalen</button>
    </div> : null}
    {data ? <>
      <div className="integrity-panel__controls">
        <div>{scan ? <>
          <strong>{statuses[scan.status]}</strong>
          <p>{scan.importedSince ? `Imports sinds ${formatDateTime(scan.importedSince)}` : "Volledige bibliotheek"}</p>
          <p>{formatCount(scan.checked)} van {formatCount(scan.total)} bestanden gecontroleerd · {formatCount(scan.issues)} met een afwijking</p>
        </> : <strong>Nog geen controle uitgevoerd</strong>}</div>
        <div className="integrity-panel__pages">
          {command === "start" ? <button className="ds-button" type="button" disabled={!!error || !!busy}
            onClick={() => void request(0, "start", "recent")}>Laatste 7 importdagen controleren</button> : null}
          <button className="ds-button" type="button" disabled={!!error || !!busy} onClick={() => void request(0, command)}>{commandLabel}</button>
        </div>
      </div>
      {scan ? <>
        {scan.total > 0 ? <progress aria-label="Voortgang bestandscontrole" max={scan.total} value={scan.checked} /> : null}
        {scan.status === "running" && data.currentFile ? <div className="integrity-panel__current">
          <strong>Nu aan het lezen · {data.currentFile.title || data.currentFile.path}</strong>
          <code>{data.currentFile.path}</code>
          <span>{formatBytes(data.currentFile.bytesRead)} gelezen{data.currentFile.expectedBytes !== null ? ` · ${formatBytes(data.currentFile.expectedBytes)} in bibliotheek` : ""}</span>
        </div> : null}
        <p className="integrity-panel__stamp">Laatste update <time dateTime={scan.updatedAt}>{formatDateTime(scan.updatedAt)}</time></p>
        <h3>Bestanden met een afwijking</h3>
        {data.items.length ? <ul>{data.items.map((item) => <Issue key={item.id} item={item} />)}</ul> :
          <p>{data.offset > 0 ? "Geen afwijkingen op deze pagina." : scan.status === "completed" ?
            (scan.checked ? "Geen afwijkingen gevonden bij deze controle." : "Er stonden geen bestanden in deze controle.") :
            "Tot nu toe zijn er geen afwijkingen geregistreerd."}</p>}
        {data.offset > 0 || data.offset + data.items.length < scan.issues ? <nav className="integrity-panel__pages" aria-label="Pagina’s met afwijkingen">
          <button className="ds-button" type="button" disabled={!!busy || data.offset === 0} onClick={() => void request(Math.max(0, data.offset - data.limit))}>Vorige pagina</button>
          <span>Pagina {formatCount(Math.floor(data.offset / data.limit) + 1)}</span>
          <button className="ds-button" type="button" disabled={!!busy || data.offset + data.limit >= scan.issues} onClick={() => void request(data.offset + data.limit)}>Volgende pagina</button>
        </nav> : null}
      </> : null}
    </> : null}
  </div>;
}
