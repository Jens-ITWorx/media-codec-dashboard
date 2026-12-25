import { useWorkspacePreferences } from "../hooks/useWorkspacePreferences";
import {
  DEFAULT_WORKSPACE_PREFERENCES,
  saveWorkspacePreferences,
  updateWorkspacePreference,
  type WorkspacePreferences as WorkspacePreferencesValue,
} from "../lib/preferences";

const OPTIONS = {
  density: [
    { description: "Meer ademruimte en context. Beste keuze voor dagelijks gebruik.", label: "Comfortabel", value: "balanced" },
    { description: "Meer informatie tegelijk zichtbaar op grotere schermen.", label: "Compact", value: "compact" },
  ],
  motion: [
    { description: "Volgt de bewegingsvoorkeur van je toestel of browser.", label: "Automatisch", value: "system" },
    { description: "Toont alle status- en voortgangsanimaties.", label: "Volledig", value: "full" },
    { description: "Beperkt beweging zonder informatie weg te laten.", label: "Rustig", value: "reduced" },
  ],
  contrast: [
    { description: "De standaardweergave met rustige visuele hiërarchie.", label: "Standaard", value: "standard" },
    { description: "Sterkere randen en tekstcontrasten voor extra leesbaarheid.", label: "Hoog contrast", value: "high" },
  ],
  light: [
    { description: "Een lichte wand met donkere tekst.", label: "Aan", value: "on" },
    { description: "Een donkere wand met lichte tekst.", label: "Uit", value: "off" },
  ],
} as const;

export function WorkspacePreferences() {
  // One shared source with the Licht and Beweging buttons in the top bar and the keys M, C and L: every write starts from what is stored.
  const preferences = useWorkspacePreferences();

  function update<K extends keyof WorkspacePreferencesValue>(key: K, value: WorkspacePreferencesValue[K]) {
    updateWorkspacePreference(key, value);
  }

  function reset() {
    saveWorkspacePreferences(DEFAULT_WORKSPACE_PREFERENCES);
  }

  return (
    <div className="ins-prefs">
      <div className="ins-prefs__head">
        <p>
          Kies hoe compact en beweeglijk de interface mag zijn. Wijzigingen worden meteen toegepast en alleen op dit apparaat bewaard.
        </p>
        <button className="ds-button" onClick={reset} type="button">Standaard herstellen</button>
      </div>
      <div className="ins-prefs__groups">
        <PreferenceGroup
          description="Hoeveel informatie wil je tegelijk zien?"
          label="Informatiedichtheid"
          onChange={(value) => update("density", value)}
          options={OPTIONS.density}
          value={preferences.density}
        />
        <PreferenceGroup
          description="Bepaal hoeveel visuele beweging de interface gebruikt."
          label="Beweging"
          onChange={(value) => update("motion", value)}
          options={OPTIONS.motion}
          value={preferences.motion}
        />
        <PreferenceGroup
          description="Verhoog indien gewenst het onderscheid tussen tekst, randen en achtergronden."
          label="Contrast"
          onChange={(value) => update("contrast", value)}
          options={OPTIONS.contrast}
          value={preferences.contrast}
        />
        <PreferenceGroup
          description="Kies tussen een lichte en een donkere weergave."
          label="Licht"
          onChange={(value) => update("light", value)}
          options={OPTIONS.light}
          value={preferences.light}
        />
      </div>
    </div>
  );
}

function PreferenceGroup<T extends string>({
  description,
  label,
  onChange,
  options,
  value,
}: {
  description: string;
  label: string;
  onChange: (value: T) => void;
  options: readonly { description: string; label: string; value: T }[];
  value: T;
}) {
  return (
    <fieldset className="ins-pref">
      <legend>{label}</legend>
      <p className="ins-pref__support">{description}</p>
      <div className="ins-pref__options">
        {options.map((option) => (
          <button
            aria-pressed={value === option.value}
            className="ins-choice"
            key={option.value}
            onClick={() => onChange(option.value)}
            type="button"
          >
            <strong>{option.label}</strong>
            <small>{option.description}</small>
          </button>
        ))}
      </div>
    </fieldset>
  );
}
