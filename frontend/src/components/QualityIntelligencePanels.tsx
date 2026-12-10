import { useEffect, useState } from "react";
import { formatCount, formatDateTime } from "../lib/formatters";
import { confidenceLabel, recommendationCategoryLabel } from "../lib/qualityIntelligenceLabels";
import type { QualityCorpusReport, QualityIntelligenceReport, QualityReportsModule } from "../lib/types";

export type IntelligenceState = {
  report: QualityIntelligenceReport | null;
  corpus: QualityCorpusReport | null;
  reports: QualityReportsModule | null;
  error: string | null;
  loading: boolean;
  reportsLoading: boolean;
  analyzingItem: boolean;
  analyzingCorpus: boolean;
  analyzeItem: () => Promise<void>;
  analyzeCorpus: () => Promise<void>;
  loadReports: () => Promise<void>;
  reviewRecommendation: (recommendationKey: string, input: { decision: "accepted" | "rejected" | "pending"; note?: string }) => Promise<void>;
  submitFeedback: (input: { decision: "transcode" | "keep" | "reacquire" | "defer"; rating: "useful" | "needs-adjustment"; note?: string }) => Promise<void>;
};

export const EMPTY_INTELLIGENCE: IntelligenceState = {
  report: null, corpus: null, reports: null, error: null, loading: false, reportsLoading: false, analyzingItem: false, analyzingCorpus: false,
  analyzeItem: async () => undefined,
  analyzeCorpus: async () => undefined,
  loadReports: async () => undefined,
  reviewRecommendation: async () => undefined,
  submitFeedback: async () => undefined,
};

const VERDICT_LABELS = {
  transcode: "Transcode aanbevolen",
  keep: "Behouden",
  "reacquire-first": "Eerst betere bron zoeken",
  inspect: "Eerst handmatig controleren",
  "insufficient-evidence": "Onvoldoende bewijs",
} as const;

export function QualityPassport({ intelligence }: { intelligence: IntelligenceState }) {
  const report = intelligence.report;
  const [note, setNote] = useState("");
  useEffect(() => { setNote(report?.ai?.feedback?.note ?? ""); }, [report?.itemKey, report?.ai?.feedback?.note]);
  if (intelligence.loading && !report) return <section aria-busy="true" className="quality-passport quality-passport--loading"><span>Kwaliteitsdossier samenstellen…</span><i /><i /><i /><i /></section>;
  if (!report) return <section className="quality-passport quality-passport--loading">Geen kwaliteitsdossier beschikbaar.</section>;
  const advice = report.ai?.analysis ?? report.deterministic;
  const source = report.ai ? `Ollama · ${report.ai.model}` : "Verklaarbare veiligheidsanalyse";
  return (
    <section className={`quality-passport quality-passport--${advice.verdict}`} aria-labelledby="quality-passport-title">
      <header>
        <div><p className="panel__meta">Transcodepaspoort · {source}</p><h3 id="quality-passport-title">{VERDICT_LABELS[advice.verdict]}</h3></div>
        <span className="quality-passport__confidence">{confidenceLabel(advice.confidence)}</span>
      </header>
      <p className="quality-passport__summary">{advice.summary}</p>
      {report.ai ? <section className="quality-passport__deterministic" aria-label="Deterministisch bronbesluit"><h4>Besluit volgens de vaste controles</h4><strong>{VERDICT_LABELS[report.deterministic.verdict]}</strong><p>{report.deterministic.summary}</p><small>Het AI-advies hierboven is aanvullende duiding. Een afwijkend AI-advies verandert dit besluit niet.</small></section> : null}
      <div className="quality-passport__saving"><span>Verwachte ruimtewinst</span><strong>{advice.expectedSavingsLow}–{advice.expectedSavingsHigh}%</strong><small>schatting, geen garantie</small></div>
      <p>{advice.rationale}</p>
      <div className="quality-passport__columns">
        <div><h4>Bewijs</h4><ul>{advice.evidence.map((line) => <li key={line}>{line}</li>)}</ul></div>
        <div><h4>Risico&apos;s & controles</h4>{advice.risks.length > 0 ? <ul>{advice.risks.map((line) => <li key={line}>{line}</li>)}</ul> : <p>Geen bijzondere risico&apos;s naast de standaard QC-gate.</p>}</div>
      </div>
      <div className="quality-passport__settings"><strong>Aanpak</strong><p>{advice.settingsNotes}</p></div>
      {intelligence.error ? <p className="quality-passport__error" role="alert">{intelligence.error}</p> : null}
      <div className="quality-passport__actions">
        <button disabled={intelligence.analyzingItem || !report.ollama.reachable || !report.ollama.modelAvailable} onClick={() => void intelligence.analyzeItem()} type="button">
          {intelligence.analyzingItem ? "Ollama analyseert…" : report.ai ? "Analyse opnieuw uitvoeren" : "Verrijk met Ollama"}
        </button>
        <small>{report.ollama.reachable ? `${report.ollama.model} lokaal beschikbaar` : report.ollama.error}</small>
      </div>
      {report.ai ? <div className="quality-passport__feedback">
        <label><span>Mijn notitie voor toekomstige kalibratie</span><textarea maxLength={2000} onChange={(event) => setNote(event.target.value)} placeholder="Waarom volg je dit advies wel of niet?" value={note} /></label>
        <div><button onClick={() => void intelligence.submitFeedback({ decision: advice.verdict === "reacquire-first" ? "reacquire" : advice.worthTranscoding ? "transcode" : "keep", rating: "useful", note })} type="button">Advies klopt</button><button onClick={() => void intelligence.submitFeedback({ decision: "defer", rating: "needs-adjustment", note })} type="button">Moet bijgestuurd worden</button></div>
        {report.ai.feedback ? <small>Feedback bewaard · {report.ai.feedback.rating === "useful" ? "bruikbaar" : "bijsturing nodig"}</small> : null}
      </div> : null}
      <footer>AI is adviserend. Alleen de deterministische bron- en post-encode kwaliteitsgates kunnen Tdarr-toelating beïnvloeden.</footer>
    </section>
  );
}

export function OllamaReportsModule({ intelligence, onOpenReport }: { intelligence: IntelligenceState; onOpenReport: (itemKey: string) => void }) {
  const corpus = intelligence.corpus;
  const reports = intelligence.reports;
  const [view, setView] = useState<"recommendations" | "media">("recommendations");
  const [status, setStatus] = useState<"all" | "pending" | "accepted" | "rejected">("all");
  const [notes, setNotes] = useState<Record<string, string>>({});
  if (!corpus || !reports) return <section className="ollama-reports ollama-reports--loading" role="status">{intelligence.error ?? (intelligence.reportsLoading ? "Ollama-rapporten laden…" : "Open de rapportmodule opnieuw om de gegevens te laden.")}</section>;
  const recommendations = reports.recommendations.filter((item) => status === "all" || (status === "pending" ? !item.review : item.review?.decision === status));
  return <section className="ollama-reports" aria-labelledby="ollama-reports-title">
    <header className="ollama-reports__hero"><div><p className="panel__meta">Lokale intelligentie · adviserend</p><h2 id="ollama-reports-title">Ollama-rapporten</h2><p>{corpus.analysis?.summary ?? "Laat Ollama je meetresultaten samenvatten en controleerbare beleidsvoorstellen formuleren."}</p></div><span className={`ollama-reports__status ${reports.ollama.reachable ? "is-online" : "is-offline"}`}><i />{reports.ollama.reachable ? `${reports.model} beschikbaar` : "Ollama niet bereikbaar"}</span></header>
    <div className="ollama-reports__guardrail"><strong>Jij houdt de controle.</strong><span>Accepteren bewaart een beleidsbesluit; het past nooit automatisch Tdarr, CQ of kwaliteitsgrenzen aan.</span></div>
    <dl className="ollama-reports__metrics"><div><dt>Mediarapporten</dt><dd>{formatCount(reports.summary.itemReports)}</dd></div><div><dt>Te beslissen</dt><dd>{formatCount(reports.summary.pendingRecommendations)}</dd></div><div><dt>Geaccepteerd</dt><dd>{formatCount(reports.summary.acceptedRecommendations)}</dd></div><div><dt>Afgewezen</dt><dd>{formatCount(reports.summary.rejectedRecommendations)}</dd></div></dl>
    <nav className="ollama-reports__tabs" aria-label="Ollama rapportweergave"><button aria-pressed={view === "recommendations"} onClick={() => setView("recommendations")} type="button">Aanbevelingen <b>{formatCount(reports.recommendations.length)}</b></button><button aria-pressed={view === "media"} onClick={() => setView("media")} type="button">Mediarapporten <b>{formatCount(reports.recentReports.length)}</b></button></nav>
    {view === "recommendations" ? <div className="ollama-reports__workspace"><aside><span>Beslisstatus</span>{(["all", "pending", "accepted", "rejected"] as const).map((value) => <button aria-pressed={status === value} key={value} onClick={() => setStatus(value)} type="button">{{ all: "Alles", pending: "Te beslissen", accepted: "Geaccepteerd", rejected: "Afgewezen" }[value]}</button>)}<button className="ollama-reports__analyze" disabled={intelligence.analyzingCorpus || !corpus.ollama.reachable || !corpus.ollama.modelAvailable} onClick={() => void intelligence.analyzeCorpus()} type="button">{intelligence.analyzingCorpus ? "Analyseert…" : corpus.analysis ? "Analyse vernieuwen" : "Bibliotheek analyseren"}</button></aside><div className="ollama-reports__recommendations">{recommendations.length > 0 ? recommendations.map((suggestion) => <article className={`ollama-recommendation ollama-recommendation--${suggestion.review?.decision ?? "pending"}`} key={suggestion.key}><header><span>{recommendationCategoryLabel(suggestion.category)} · {confidenceLabel(suggestion.confidence)}</span><b>{suggestion.review ? (suggestion.review.decision === "accepted" ? "Geaccepteerd" : "Afgewezen") : "Beslissing nodig"}</b></header><h3>{suggestion.title}</h3><p>{suggestion.rationale}</p><div><small>Gebruikt bewijs</small><p>{suggestion.evidence}</p></div><div className="ollama-recommendation__change"><small>Voorgestelde wijziging</small><strong>{suggestion.proposedChange}</strong></div><label><span>Notitie bij je beslissing</span><textarea maxLength={2000} onChange={(event) => setNotes((current) => ({ ...current, [suggestion.key]: event.target.value }))} placeholder="Optioneel: waarom accepteer of verwerp je dit?" value={notes[suggestion.key] ?? suggestion.review?.note ?? ""} /></label><footer><small>Minimaal {formatCount(suggestion.minimumSampleSize)} voorbeelden vereist</small><div><button onClick={() => void intelligence.reviewRecommendation(suggestion.key, { decision: "accepted", note: notes[suggestion.key] ?? suggestion.review?.note })} type="button">Accepteren</button><button onClick={() => void intelligence.reviewRecommendation(suggestion.key, { decision: "rejected", note: notes[suggestion.key] ?? suggestion.review?.note })} type="button">Afwijzen</button>{suggestion.review ? <button onClick={() => void intelligence.reviewRecommendation(suggestion.key, { decision: "pending" })} type="button">Heropenen</button> : null}</div></footer></article>) : <div className="ollama-reports__empty"><strong>Geen voorstellen in deze selectie</strong><p>{corpus.analysis ? "Wijzig de beslisfilter of vernieuw de analyse." : "Start een bibliotheeksanalyse zodra Ollama beschikbaar is."}</p></div>}</div></div> : <div className="ollama-media-reports">{reports.recentReports.length > 0 ? reports.recentReports.map((item) => <button key={item.itemKey} onClick={() => onOpenReport(item.itemKey)} type="button"><span className={`ollama-media-reports__verdict ollama-media-reports__verdict--${item.verdict}`}>{VERDICT_LABELS[item.verdict]}</span><div><strong>{item.path.split(/[\\/]/).at(-1) ?? item.path}</strong><p>{item.summary}</p><small>{item.model} · {confidenceLabel(item.confidence)} · {formatDateTime(item.updatedAt)}</small></div><b>{item.feedback ? (item.feedback.rating === "useful" ? "Bevestigd" : "Bijsturen") : "Nog geen feedback"}</b></button>) : <div className="ollama-reports__empty"><strong>Nog geen mediarapporten</strong><p>Open een bestand en kies “Verrijk met Ollama”.</p></div>}</div>}
  </section>;
}
