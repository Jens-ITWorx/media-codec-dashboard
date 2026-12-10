import { countWords, formatBytes, formatDateTime } from "../lib/formatters";
import "./MediaEvidenceHeader.css";

export type MediaEvidenceIdentity = {
  mediaId: number | null;
  reportItemId?: string | null;
  title?: string | null;
  path: string | null;
};

export type MediaEvidenceSource = {
  codec: string | null;
  hdr: string | null;
  resolution?: string | null;
  tier?: string | null;
  confidence?: string | null;
  sizeBytes?: number | null;
  importedAt?: string | null;
};

export type MediaEvidenceDecision = {
  label: string | null;
  reason: string | null;
  evidenceLevel: string | null;
};

export type MediaEvidenceAttempt = {
  id: string;
  current: boolean | null;
  state: string;
  terminalOutcome: string | null;
  completedAt: string | null;
  comparisonCount: number;
  comparisonFailures: number;
  streamValidationPassed: boolean | null;
};

const outcomeLabels: Record<string, string> = {
  completed: "Afgerond",
  failed: "Mislukt",
  processing: "Bezig",
  queued: "In wachtrij",
  retained: "Bewust behouden",
  converted: "Omgezet",
  "native-av1": "Was al AV1",
  "not-converted": "Niet omgezet",
  "not-submitted": "Nog niet aangeboden",
};

const playbackLabels: Record<string, string> = {
  "hdr10-base": "HDR10-basislaag bevestigd",
  "dolby-vision-only": "Alleen Dolby Vision",
  review: "Profiel controleren",
  "not-assessed": "Nog niet beoordeeld",
  "not-dolby-vision": "Geen Dolby Vision aangetroffen",
};

export function MediaEvidenceHeader({ identity, source, decision, playbackStatus, attempt, showSourceLine = true }: {
  identity: MediaEvidenceIdentity;
  source?: MediaEvidenceSource | null;
  decision?: MediaEvidenceDecision | null;
  playbackStatus?: string | null;
  attempt?: MediaEvidenceAttempt | null;
  /** False where the page already names codec, HDR, resolution, tier and playback above this block (the Kwaliteit dossier). */
  showSourceLine?: boolean;
}) {
  const rawOutcome = attempt?.terminalOutcome ?? attempt?.state ?? null;
  const outcomeLabel = rawOutcome ? outcomeLabels[rawOutcome] ?? "Uitkomst onbekend" : "Uitkomst onbekend";
  const generationLabel = attempt?.current == null ? "Generatie niet bevestigd" : attempt.current ? "Actuele generatie" : "Historische poging";
  const outcome = attempt
    ? `${generationLabel} · ${outcomeLabel}`
    : "Geen omzetting gekoppeld aan deze versie";
  const validation = attempt?.streamValidationPassed == null
    ? "Onbekend"
    : attempt.streamValidationPassed ? "Geslaagd" : "Afgekeurd";
  const comparison = attempt
    ? `${countWords(attempt.comparisonCount, "vergelijking", "vergelijkingen")}, ${attempt.comparisonFailures} afgekeurd`
    : "Geen gekoppelde vergelijking";
  const playback = playbackStatus ? playbackLabels[playbackStatus] ?? "Onbekend" : "Onbekend";

  return <section className="media-evidence-header" aria-label="Gedeeld media- en kwaliteitsdossier">
    {showSourceLine ? <p className="media-evidence-header__summary">Codec {source?.codec || "onbekend"} · HDR {source?.hdr || "onbekend"}{source?.resolution ? ` · ${source.resolution}` : ""}{source?.tier ? ` · ${source.tier}` : ""} · Afspelen {playback}</p> : null}
    <p className="media-evidence-header__outcome"><strong>{outcome}</strong><span>{attempt ? `Kwaliteitscontrole: ${comparison} · streamcontrole: ${validation}` : "Geen gekoppelde vergelijking of streamcontrole"}</span></p>
    <details>
      <summary>Identiteit, bronbesluit en bewijs</summary>
      <dl>
        <div><dt>Titel</dt><dd>{identity.title || "Onbekend"}</dd></div>
        <div><dt>Media-ID</dt><dd>{identity.mediaId ?? "Onbekend"}</dd></div>
        <div><dt>Rapport-ID</dt><dd>{identity.reportItemId || "Onbekend"}</dd></div>
        <div><dt>Exact bronpad</dt><dd>{identity.path || "Onbekend"}</dd></div>
        <div><dt>Bronformaat</dt><dd>{source?.codec || "Onbekend"} · {source?.hdr || "HDR onbekend"}{source?.resolution ? ` · ${source.resolution}` : ""}</dd></div>
        <div><dt>Afspeelcompatibiliteit</dt><dd>{playback}</dd></div>
        <div><dt>Bronomvang</dt><dd>{source?.sizeBytes == null ? "Onbekend" : formatBytes(source.sizeBytes)}</dd></div>
        <div><dt>Bronimport</dt><dd>{formatDateTime(source?.importedAt ?? null)}</dd></div>
        <div><dt>Bronzekerheid</dt><dd>{source?.confidence || "Onbekend"}</dd></div>
        <div><dt>Bronbesluit</dt><dd>{decision?.label || "Onbekend"}</dd></div>
        <div><dt>Reden</dt><dd>{decision?.reason || "Onbekend"}</dd></div>
        <div><dt>Bewijsniveau</dt><dd>{decision?.evidenceLevel || "Onbekend"}</dd></div>
        <div><dt>Uitkomstmoment</dt><dd>{attempt ? `${attempt.current == null ? "Generatie niet bevestigd" : attempt.current ? "Huidige generatie" : "Historisch"} · ${formatDateTime(attempt.completedAt)}` : "Onbekend"}</dd></div>
        <div><dt>Streamcontrole</dt><dd>{validation}</dd></div>
        {attempt && rawOutcome && outcomeLabel === "Uitkomst onbekend" ? <div><dt>Technische status</dt><dd><code>{rawOutcome}</code></dd></div> : null}
        {attempt ? <div><dt>Poging-ID</dt><dd><code>{attempt.id}</code></dd></div> : null}
      </dl>
    </details>
  </section>;
}
