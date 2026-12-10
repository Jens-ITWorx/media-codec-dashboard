import { useState } from "react";
import { countWords, formatCount } from "../lib/formatters";
import { getOperationalIssueCounts, type OperationalIssue } from "../lib/processingProjection";
import { LedgerEvidence } from "./LedgerEvidence";

export function OperationalIssuesPanel({
  issues,
  statusUnknown,
}: {
  issues: OperationalIssue[];
  statusUnknown: boolean;
}) {
  const [search, setSearch] = useState("");
  const [openEvidence, setOpenEvidence] = useState<string | null>(null);
  const [source, setSource] = useState("all");
  const [disposition, setDisposition] = useState("action");
  const issueCounts = getOperationalIssueCounts(issues);
  const [page, setPage] = useState(0);
  const query = search.trim().toLocaleLowerCase("nl-BE");
  const filtered = issues.filter((issue) => (disposition === "all" || (disposition === "information" ? issue.severity === "info" : issue.severity !== "info"))
    && (source === "all" || issue.source === source)
    && (!query || `${issue.title} ${issue.category} ${issue.detail ?? ""} ${issue.action} ${issue.members.map(member => `${member.title} ${member.filePath ?? ""} ${member.nodeName ?? ""} ${member.detail ?? ""}`).join(" ")}`.toLocaleLowerCase("nl-BE").includes(query)));
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 10) - 1));
  const severityRank = (severity: OperationalIssue["severity"]) => severity === "critical" ? 0 : severity === "warning" ? 1 : 2;
  const orderedIssues = [...filtered].sort((left, right) => severityRank(left.severity) - severityRank(right.severity) || left.id.localeCompare(right.id));
  const visibleIssues = orderedIssues.slice(currentPage * 10, currentPage * 10 + 10);
  return (
    <section
      className="tdarr-problems processing-problems"
      aria-labelledby="operational-issues-title"
    >
      <div className="tdarr-stage__heading">
        <div>
          <span>!</span>
          <div>
            <strong id="operational-issues-title">Problemen en eerdere diagnoses</strong>
            <small>
              Eén lijst van samengevatte blokkades en individuele jobdiagnostiek
            </small>
          </div>
        </div>
        <b>{statusUnknown ? "—" : formatCount(issueCounts.actionable)} op te volgen{issueCounts.informational > 0 ? ` · ${formatCount(issueCounts.informational)} informatief` : ""}</b>
      </div>
      {!statusUnknown && issues.length > 0 ? <div className="processing-task-toolbar">
        <label><span>Opvolging</span><select value={disposition} onChange={event => { setDisposition(event.target.value); setPage(0); }}><option value="action">Op te volgen</option><option value="information">Informatieve eindbesluiten</option><option value="all">Alle diagnoses</option></select></label>
        <label><span>Zoek probleem</span><input type="search" value={search} placeholder="Titel of foutmelding…" onChange={(event) => { setSearch(event.target.value); setPage(0); }} /></label>
        <label><span>Soort probleem</span><select value={source} onChange={(event) => { setSource(event.target.value); setPage(0); }}><option value="all">Alle problemen</option><option value="alert">Operationele status</option><option value="problem">Jobdiagnostiek</option><option value="queue">Wachtrij</option><option value="quality">Kwaliteitscontrole</option></select></label>
        {search || source !== "all" || disposition !== "action" ? <button onClick={() => { setSearch(""); setSource("all"); setDisposition("action"); setPage(0); }} type="button">Probleemfilters wissen</button> : null}
      </div> : null}
      {statusUnknown ? (
        <div className="tdarr-empty">
          <strong>Actuele problemen onbekend</strong>
          <p>Tdarr is niet bereikbaar; een lege lijst betekent hier niet dat er geen problemen zijn.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="tdarr-empty">
          <strong>{issues.length === 0 ? "Geen actuele problemen" : "Geen problemen voor deze filters"}</strong>
          <p>
            Samengevatte blokkades en onopgeloste jobdiagnostiek verschijnen hier
            elk hoogstens één keer.
          </p>
        </div>
      ) : (
        <div className="tdarr-problems__list">
          {visibleIssues.map((issue) => (
            <article key={issue.id}>
              <div className="tdarr-problems__top">
                <span
                  className={`tdarr-problem-status tdarr-problem-status--${issue.severity === "critical" ? "error" : "cancelled"}`}
                >
                  {issue.severity === "critical" ? "Actie nodig" : issue.severity === "warning" ? "Aandacht" : "Informatie"}
                </span>
                <small>{issue.category}</small>
              </div>
              <div className="tdarr-problems__identity">
                <strong title={issue.title}>{issue.title}</strong>
                <small>{issue.members.length ? `${countWords(issue.members.length, "getroffen bestand", "getroffen bestanden")} · ${issue.id}` : issue.id}</small>
              </div>
              {issue.detail ? <p>{issue.detail}</p> : null}
              <div className="tdarr-problems__action">
                <span>Volgende stap</span>
                <strong>{issue.action}</strong>
              </div>
              {issue.detail ? (
                <details>
                  <summary>Technische reden bekijken</summary>
                  <code>{issue.detail}</code>
                </details>
              ) : null}
              {issue.members.length > 0 ? <details>
                <summary>Bestanden en exacte taakdetails ({formatCount(issue.members.length)})</summary>
                <ul>{issue.members.map((member) => {
                  const evidenceKey = `${issue.id}:${member.id}`;
                  const canOpenEvidence = member.mediaId != null && member.externalRunId != null && member.reportItemId != null;
                  return <li key={member.id}>
                    <strong>{member.title}</strong>{member.filePath ? <code>{member.filePath}</code> : <span>Exact pad onbekend</span>}
                    {member.nodeName ? <small>Node: {member.nodeName}</small> : null}
                    {member.detail ? <small>{member.detail}</small> : null}
                    {canOpenEvidence ? <button className="processing-manage-button" type="button" onClick={() => setOpenEvidence(openEvidence === evidenceKey ? null : evidenceKey)}>{openEvidence === evidenceKey ? "Sluit generatiebewijs" : "Open generatiebewijs"}</button> : <small>Geen exact gekoppelde mediageneratie; bewijslink niet beschikbaar.</small>}
                    {openEvidence === evidenceKey && canOpenEvidence ? <LedgerEvidence key={evidenceKey} mediaId={member.mediaId!} expectedExternalRunId={member.externalRunId!} identity={{ title: member.title, path: member.filePath, reportItemId: member.reportItemId }} /> : null}
                  </li>;
                })}</ul>
              </details> : null}
            </article>
          ))}
        </div>
      )}
      {!statusUnknown && filtered.length > 0 ? <footer className="processing-task-pager"><span>{currentPage * 10 + 1}–{Math.min((currentPage + 1) * 10, filtered.length)} van {filtered.length} problemen</span>{filtered.length > 10 ? <><button aria-label="Vorige problemen" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} type="button">← Vorige</button><button aria-label="Volgende problemen" disabled={(currentPage + 1) * 10 >= filtered.length} onClick={() => setPage(currentPage + 1)} type="button">Volgende →</button></> : null}</footer> : null}
    </section>
  );
}
