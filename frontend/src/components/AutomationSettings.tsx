import { useEffect, useState } from "react";

import { updateTdarrAutomation } from "../lib/api";
import type { LiveOperations } from "../lib/types";

const AUTOMATION_PRESETS = [
  {
    id: "voorzichtig",
    label: "Voorzichtig",
    description: "Eén taak tegelijk, maximale voorspelbaarheid.",
    values: {
      batchSize: 1,
      maxActive: 1,
      perCollectionLimit: 1,
    },
  },
  {
    id: "gebalanceerd",
    label: "Gebalanceerd",
    description: "Dagelijkse werkvoorraad met een maximum per collectie; besparingskans bepaalt de volgorde.",
    values: {
      batchSize: 4,
      maxActive: 10,
      perCollectionLimit: 2,
    },
  },
  {
    id: "snel",
    label: "Snel",
    description: "Grotere, nog steeds begrensde werkvoorraad voor maximale doorvoer.",
    values: {
      batchSize: 8,
      maxActive: 20,
      perCollectionLimit: 4,
    },
  },
] as const;

type TdarrAutomation = NonNullable<NonNullable<LiveOperations["tdarr"]>["automation"]>;
type TdarrAutomationSettings = NonNullable<TdarrAutomation["settings"]>;

export function AutomationSettings({ automation }: { automation: TdarrAutomation }) {
  const [settings, setSettings] = useState(automation.settings);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [selectedPreset, setSelectedPreset] = useState<string | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Live polling may refresh `automation` every few seconds. Keep an open form stable
  // so a user never loses half-entered values; resync after the panel is closed.
  useEffect(() => {
    if (!open) {
      setSettings(automation.settings);
      setSelectedPreset(null);
      setShowAdvanced(false);
    }
  }, [automation.settings, open]);

  if (!settings) return null;

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const updated = await updateTdarrAutomation(settings);
      setSettings(updated.settings);
      setSelectedPreset(null);
      setShowAdvanced(false);
      setMessage("Instellingen opgeslagen; de werkvoorraad is meteen opnieuw beoordeeld.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Opslaan is mislukt");
    } finally {
      setSaving(false);
    }
  };

  const updateCustomSettings = (patch: Partial<TdarrAutomationSettings>) => {
    setSettings((current) => (current ? { ...current, ...patch } : current));
    setSelectedPreset("aangepast");
    setShowAdvanced(true);
  };

  return (
    <details
      className="ins-fold"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <span>
          <strong>Automatische verwerking instellen</strong>
          <small>Capaciteit, collectielimiet en optioneel tijdvenster</small>
        </span>
        <b>Configureren</b>
      </summary>
      <div className="ins-presets" aria-label="Veilige startprofielen">
        <div className="ins-presets__intro">
          <span className="ins-label">Veilige startprofielen</span>
          <p>Kies de werkvoorraadgrootte en het maximum per collectie. Aan/uit en een bestaand tijdvenster blijven ongewijzigd totdat je die expliciet aanpast.</p>
        </div>
        <div className="ins-presets__list">
          {AUTOMATION_PRESETS.map((preset) => (
            <button
              aria-pressed={selectedPreset === preset.id}
              className={`ins-choice${selectedPreset === preset.id ? " ins-choice--selected" : ""}`}
              key={preset.id}
              onClick={() => {
                setSettings({ ...settings, ...preset.values });
                setSelectedPreset(preset.id);
                setShowAdvanced(false);
                setMessage(`${preset.label} klaargezet. Sla de instellingen op om dit profiel toe te passen.`);
              }}
              type="button"
            >
              <strong>{preset.label}</strong>
              <span>{preset.description}</span>
            </button>
          ))}
          <button
            aria-pressed={selectedPreset === "aangepast"}
            className={`ins-choice${selectedPreset === "aangepast" ? " ins-choice--selected" : ""}`}
            onClick={() => {
              setSelectedPreset("aangepast");
              setShowAdvanced(true);
              setMessage("Aangepaste waarden staan klaar. Controleer ze en sla op om ze toe te passen.");
            }}
            type="button"
          >
            <strong>Aangepast</strong>
            <span>Stel exacte batch-, buffer- en tijdvensterwaarden in.</span>
          </button>
        </div>
      </div>
      <details
        className="ins-subfold"
        open={showAdvanced}
        onToggle={(event) => setShowAdvanced(event.currentTarget.open)}
      >
        <summary>
          <span>
            <strong>Geavanceerde instellingen</strong>
            <small>Exacte batch-, buffer- en tijdvensterwaarden</small>
          </span>
          <b>{showAdvanced ? "Open" : "Aanpassen"}</b>
        </summary>
        <div className="ins-fields">
          <label>
            <span>Automatisch actief</span>
            <input
              checked={settings.enabled}
              onChange={(event) => updateCustomSettings({ enabled: event.target.checked })}
              type="checkbox"
            />
          </label>
          <label>
            <span>Per batch</span>
            <input
              aria-label="Per batch"
              max={50}
              min={1}
              onChange={(event) => updateCustomSettings({ batchSize: Number(event.target.value) })}
              type="number"
              value={settings.batchSize}
            />
          </label>
          <label>
            <span>Maximaal tegelijk</span>
            <input
              max={200}
              min={1}
              onChange={(event) => updateCustomSettings({ maxActive: Number(event.target.value) })}
              type="number"
              value={settings.maxActive}
            />
          </label>
          <label>
            <span>Max. per serie/film</span>
            <input
              max={10}
              min={1}
              onChange={(event) => updateCustomSettings({ perCollectionLimit: Number(event.target.value) })}
              type="number"
              value={settings.perCollectionLimit}
            />
          </label>
          <label>
            <span>Start tijdvenster</span>
            <input
              onChange={(event) => updateCustomSettings({ maintenanceStart: event.target.value || null })}
              type="time"
              value={settings.maintenanceStart ?? ""}
            />
          </label>
          <label>
            <span>Einde tijdvenster</span>
            <input
              onChange={(event) => updateCustomSettings({ maintenanceEnd: event.target.value || null })}
              type="time"
              value={settings.maintenanceEnd ?? ""}
            />
          </label>
        </div>
      </details>
      <footer>
        <p>{message ?? "Lege tijden betekenen: de hele dag actief. De spreidingslimiet voorkomt dat één grote serie de hele GPU-buffer inneemt."}</p>
        <button disabled={saving} onClick={() => void save()} type="button">
          {saving ? "Opslaan…" : "Instellingen opslaan"}
        </button>
      </footer>
    </details>
  );
}
