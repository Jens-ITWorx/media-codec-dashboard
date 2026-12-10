import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Circle } from "lucide-react";

import { fetchQualityCorpus, fetchTdarrWorkspace } from "../lib/api";
import { formatUnknownCount, getTdarrLiveCounts } from "../lib/tdarrStatus";
import type { QualityCorpusReport, TdarrWorkspace } from "../lib/types";
import { IntegrationCards } from "./IntegrationCards";
import { Icon } from "./ui";

type DiagnosticsState = {
  tdarr: TdarrWorkspace | null;
  ollama: QualityCorpusReport | null;
};

export function IntegrationDiagnostics() {
  const [data, setData] = useState<DiagnosticsState>({ tdarr: null, ollama: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    const [tdarr, ollama] = await Promise.allSettled([fetchTdarrWorkspace(), fetchQualityCorpus()]);
    setData({
      tdarr: tdarr.status === "fulfilled" ? tdarr.value : null,
      ollama: ollama.status === "fulfilled" ? ollama.value : null,
    });
    setError(tdarr.status === "rejected" && ollama.status === "rejected" ? "Integratiestatus kon niet worden opgehaald." : null);
    setLoading(false);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const tdarrCounts = getTdarrLiveCounts(data.tdarr);
  const workerCount = useMemo(
    () => tdarrCounts.reachable ? data.tdarr?.nodes?.reduce((total, node) => total + node.workers, 0) ?? 0 : null,
    [data.tdarr?.nodes, tdarrCounts.reachable],
  );
  const ollama = data.ollama?.ollama;

  return (
    <div aria-live="polite" className="ins-diag">
      <div className="ins-diag__head">
        <div>
          <h3>Tdarr & Ollama</h3>
          <p>Live diagnose. Controleer de hele beslis- en verwerkingsketen zonder gevoelige sleutels te tonen.</p>
        </div>
        <button className="ds-button" disabled={loading} onClick={() => void refresh()} type="button">{loading ? "Controleren…" : "Opnieuw controleren"}</button>
      </div>
      {error ? <p className="ins-error" role="alert">{error}</p> : null}
      <IntegrationCards />
      <div className="ins-diag__grid">
        <DiagnosticCard
          detail={data.tdarr?.version ? `Versie ${data.tdarr.version}` : data.tdarr?.error ?? "Geen versie-informatie"}
          label="Tdarr-server"
          ready={Boolean(data.tdarr?.configured && data.tdarr.reachable)}
          value={data.tdarr?.reachable ? "Bereikbaar" : data.tdarr?.configured ? "Niet bereikbaar" : "Niet ingesteld"}
        />
        <DiagnosticCard
          detail={tdarrCounts.reachable ? `${data.tdarr?.nodes?.length ?? 0} nodes · ${formatUnknownCount(workerCount)} workers` : "Tdarr-status niet bevestigd"}
          label="Verwerkingscapaciteit"
          ready={workerCount != null && workerCount > 0}
          value={tdarrCounts.reachable ? `${data.tdarr?.libraries?.length ?? 0} bibliotheken` : "Onbekend"}
        />
        <DiagnosticCard
          detail={!tdarrCounts.reachable ? "Tdarr-status niet bevestigd" : data.tdarr?.qualityReporting?.error ?? `${data.tdarr?.qualityReporting?.configuredFlows ?? 0}/${data.tdarr?.qualityReporting?.requiredFlows ?? 0} flows gekoppeld`}
          label="Kwaliteitsrapportage"
          ready={tdarrCounts.reachable && Boolean(data.tdarr?.qualityReporting?.ready)}
          value={!tdarrCounts.reachable ? "Onbekend" : data.tdarr?.qualityReporting?.ready ? "Volledig gekoppeld" : "Controle nodig"}
        />
        <DiagnosticCard
          detail={ollama?.model ?? ollama?.error ?? "Geen model geselecteerd"}
          label="Ollama-intelligentie"
          ready={Boolean(ollama?.reachable && ollama.modelAvailable)}
          value={ollama?.reachable ? (ollama.modelAvailable ? "Model gereed" : "Model ontbreekt") : ollama?.configured ? "Niet bereikbaar" : "Niet ingesteld"}
        />
      </div>
      <details className="ins-fold ins-diag__flows">
        <summary>Geïnstalleerde Flow-versies en bescherming</summary>
        <p>De dashboardversie bewijst niet welke encoderlogica in Tdarr staat. Dit is de laatste read-only Flow-identiteit; aanwezige commandovlaggen zijn geen geslaagde praktijktest.</p>
        {tdarrCounts.reachable && data.tdarr?.qualityReporting?.flowContracts?.length ? data.tdarr.qualityReporting.flowContracts.map(flow => <article key={flow.id}>
          <strong>Flow {flow.id} · reporter {flow.reporterVersion ?? "onbekend"}</strong>
          <p>{flow.encodeFailureGuards.xerror && flow.encodeFailureGuards.emptyOutput ? (flow.encodeFailureGuards.emptyOutputExceptAttachments ? "Stopvlaggen voor encoderfouten en lege output aangetroffen; bij bronnen met bijlagen (zoals lettertypes) vervalt alleen de lege-outputstop en blijft de frame-uitgelijnde eindcontrole gelden." : "Stopvlaggen voor encoderfouten en lege output aangetroffen.") : "Update controleren: stopvlaggen voor encoderfouten of lege output ontbreken. Wijzig de Flow pas wanneer geen encode of proefencode actief is."}</p>
          <details><summary>Exacte fingerprint</summary><p>{flow.fingerprintAlgorithm}</p><code style={{ overflowWrap: "anywhere" }}>{flow.sha256}</code></details>
        </article>) : <p>Er is nog geen actuele Flow-fingerprint beschikbaar.</p>}
      </details>
      <div className="ins-diag__footer">
        <span><strong>{formatUnknownCount(data.ollama?.counts?.generated ?? null)}</strong> AI-rapporten</span>
        <span><strong>{formatUnknownCount(data.ollama?.counts?.feedback ?? null)}</strong> feedbacksignalen</span>
        <span><strong>{formatUnknownCount(tdarrCounts.reachable ? data.tdarr?.queue?.length ?? 0 : null)}</strong> Tdarr-koppelingen</span>
      </div>
    </div>
  );
}

function DiagnosticCard({ detail, label, ready, value }: { detail: string; label: string; ready: boolean; value: string }) {
  return (
    <div className={`ins-diag__item${ready ? " ins-diag__item--ready" : ""}`}>
      <span>{label}</span>
      {/* The word is the status; the icon only repeats whether this link in the chain is ready. */}
      <strong><Icon icon={ready ? Check : Circle} />{value}</strong>
      <small title={detail}>{detail}</small>
    </div>
  );
}
