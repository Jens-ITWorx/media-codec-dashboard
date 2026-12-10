import { useEffect, useState } from "react";
import { updateSourceAutopilot } from "../lib/api";
import { formatCount, formatDateTime } from "../lib/formatters";
import type { LiveOperations } from "../lib/types";

export function SourceAutopilotSettings({
  autopilot,
}: {
  autopilot: NonNullable<
    NonNullable<LiveOperations["tdarr"]>["sourceAutopilot"]
  >;
}) {
  const [settings, setSettings] = useState(autopilot.settings);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) setSettings(autopilot.settings);
  }, [autopilot.settings, open]);
  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const updated = await updateSourceAutopilot(settings);
      setSettings(updated.settings);
      setMessage(
        updated.enabled
          ? "Bronautopilot ingeschakeld. Zoekopdrachten respecteren daglimiet, cooldown en seriespreiding."
          : "Bronautopilot uitgeschakeld. Bestaande zoekopdrachten blijven zichtbaar, maar er starten geen nieuwe.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Opslaan is mislukt");
    } finally {
      setSaving(false);
    }
  };
  return (
    <details
      className={`ins-fold ins-autopilot ins-autopilot--${autopilot.status}`}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>
          <strong>Betere bronnen automatisch zoeken</strong>
          <small>
            Standaard uit · start begrensde Sonarr/Radarr-zoekopdrachten voor
            verplichte bronvervangingen
          </small>
        </span>
        <b>
          {autopilot.enabled
            ? `${autopilot.dailyUsed}/${settings.maxSearchesPerDay} vandaag`
            : "Uitgeschakeld"}
        </b>
      </summary>
      <div className="ins-autopilot__intro">
        <div>
          <span>Veilige bronautopilot</span>
          <h3>
            {autopilot.eligibleCount > 0
              ? `${formatCount(autopilot.eligibleCount)} bron${autopilot.eligibleCount === 1 ? "" : "nen"} binnen de limieten`
              : "Geen bronactie nodig binnen de limieten"}
          </h3>
          <p>
            Alleen verplichte bronvervangingen vanaf de ingestelde risicogrens
            worden automatisch gezocht. Aanbevolen upgrades blijven een bewuste
            keuze.
          </p>
        </div>
        <dl>
          <div>
            <dt>Kandidaten</dt>
            <dd>{formatCount(autopilot.candidateCount)}</dd>
          </div>
          <div>
            <dt>Nu geschikt</dt>
            <dd>{formatCount(autopilot.eligibleCount)}</dd>
          </div>
          <div>
            <dt>Laatste run</dt>
            <dd>{formatDateTime(autopilot.lastRunAt)}</dd>
          </div>
        </dl>
      </div>
      <div className="ins-fields">
        <label>
          <span>Bronautopilot actief</span>
          <input
            checked={settings.enabled}
            onChange={(event) =>
              setSettings({ ...settings, enabled: event.target.checked })
            }
            type="checkbox"
          />
        </label>
        <label>
          <span>Minimum bronrisico</span>
          <input
            max={100}
            min={60}
            onChange={(event) =>
              setSettings({
                ...settings,
                minimumPriority: Number(event.target.value),
              })
            }
            type="number"
            value={settings.minimumPriority}
          />
        </label>
        <label>
          <span>Max. per ronde</span>
          <input
            max={10}
            min={1}
            onChange={(event) =>
              setSettings({
                ...settings,
                maxSearchesPerRun: Number(event.target.value),
              })
            }
            type="number"
            value={settings.maxSearchesPerRun}
          />
        </label>
        <label>
          <span>Max. per dag</span>
          <input
            max={50}
            min={1}
            onChange={(event) =>
              setSettings({
                ...settings,
                maxSearchesPerDay: Number(event.target.value),
              })
            }
            type="number"
            value={settings.maxSearchesPerDay}
          />
        </label>
        <label>
          <span>Cooldown per bestand</span>
          <span className="ins-fields__unit">
            <input
              max={90}
              min={1}
              onChange={(event) =>
                setSettings({
                  ...settings,
                  cooldownDays: Number(event.target.value),
                })
              }
              type="number"
              value={settings.cooldownDays}
            />{" "}
            dagen
          </span>
        </label>
      </div>
      {autopilot.preview.length > 0 ? (
        <div className="ins-autopilot__preview">
          <header>
            <strong>Volgende veilige kandidaten</strong>
            <small>Preview; maximaal één titel per serie/film per ronde</small>
          </header>
          {autopilot.preview.slice(0, 5).map((candidate) => (
            <article key={candidate.reportItemId}>
              <span>{candidate.priority}</span>
              <div>
                <strong>{candidate.title}</strong>
                <small>
                  {candidate.source === "sonarr" ? "Sonarr" : "Radarr"} ·{" "}
                  {candidate.sourceTier} · {candidate.collectionTitle}
                </small>
              </div>
            </article>
          ))}
        </div>
      ) : null}
      <footer>
        <p>
          {message ??
            "Inschakelen veroorzaakt echte zoekopdrachten. Er wordt nooit automatisch een bestaande file verwijderd; Sonarr/Radarr en hun kwaliteitsprofielen blijven beslissen wat wordt gedownload."}
        </p>
        <button disabled={saving} onClick={() => void save()} type="button">
          {saving ? "Opslaan…" : "Bronautopilot opslaan"}
        </button>
      </footer>
    </details>
  );
}
