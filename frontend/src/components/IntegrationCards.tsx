import { useCallback, useEffect, useState } from "react";

import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatDateTime } from "../lib/formatters";
import type { IntegrationCard } from "../lib/types";
import "./IntegrationCards.css";

const STATE_LABEL: Record<IntegrationCard["state"], string> = {
  connected: "Verbonden",
  attention: "Aandacht",
  off: "Uit",
  untested: "Niet getest",
};

export function IntegrationCards() {
  const [cards, setCards] = useState<IntegrationCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const response = await apiFetch("/api/operations/integrations");
      if (!response.ok) throw new Error(await readApiError(response, "Integratiestatus kon niet worden opgehaald"));
      const body = await readApiJson<{ integrations: IntegrationCard[] }>(response, "Integratiestatus");
      setCards(body.integrations);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Integratiestatus kon niet worden opgehaald.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function test(id: string) {
    setTesting(id);
    try {
      const response = await apiFetch(`/api/operations/integrations/${encodeURIComponent(id)}/test`, { method: "POST" });
      if (!response.ok) throw new Error(await readApiError(response, "De verbindingstest kon niet worden uitgevoerd"));
      const card = await readApiJson<IntegrationCard>(response, "Verbindingstest");
      setCards((current) => current?.map((candidate) => candidate.id === card.id ? card : candidate) ?? null);
      setMessages((current) => ({ ...current, [id]: card.lastTest ? `${card.lastTest.ok ? "Gelukt" : "Mislukt"}: ${card.lastTest.detail}` : "Niet getest." }));
    } catch (failure) {
      setMessages((current) => ({ ...current, [id]: failure instanceof Error ? failure.message : "De verbindingstest kon niet worden uitgevoerd." }));
    } finally {
      setTesting(null);
    }
  }

  return (
    <section aria-labelledby="integration-cards-title" className="integration-cards">
      <header>
        <h3 id="integration-cards-title">Verbindingen</h3>
        <p>Elke test leest alleen: er wordt niets aangepast in Sonarr, Radarr, Tdarr of Ollama.</p>
      </header>
      {error ? <p className="operations-error" role="alert">{error}</p> : null}
      {!cards && !error ? <p role="status">Verbindingen ophalen…</p> : null}
      <ul>
        {cards?.map((card) => (
          <li className={`integration-card integration-card--${card.state}`} key={card.id}>
            <div className="integration-card__head">
              <strong>{card.label}</strong>
              <span className="integration-card__state">{STATE_LABEL[card.state]}</span>
            </div>
            <p>{card.explanation}</p>
            <small>{card.lastSuccessAt ? `Laatst gelukt: ${formatDateTime(card.lastSuccessAt)}` : "Nog geen geslaagde activiteit bekend."}</small>
            {card.detail && card.state === "attention" ? <small className="integration-card__problem">{card.detail}</small> : null}
            <div className="integration-card__actions">
              {card.testable ? (
                <button className="processing-manage-button" disabled={testing !== null} onClick={() => void test(card.id)} type="button">
                  {testing === card.id ? "Testen…" : "Test verbinding"}
                </button>
              ) : null}
              {messages[card.id] ? <span role="status">{messages[card.id]}</span> : null}
            </div>
            <details>
              <summary>Technische details</summary>
              <dl>
                <div><dt>Adres</dt><dd>{card.host ?? "Niet van toepassing"}</dd></div>
                <div><dt>Laatste test</dt><dd>{card.lastTest ? `${formatDateTime(card.lastTest.checkedAt)} · ${card.lastTest.latencyMs} ms` : "Nog niet getest"}</dd></div>
                {card.lastTest?.version ? <div><dt>Versie</dt><dd>{card.lastTest.version}</dd></div> : null}
                {card.lastTest ? <div><dt>Resultaat</dt><dd>{card.lastTest.detail}</dd></div> : null}
              </dl>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
