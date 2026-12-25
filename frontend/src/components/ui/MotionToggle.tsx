import { useMotionAllowed } from "../../hooks/useMotionAllowed";
import { useWorkspacePreferences } from "../../hooks/useWorkspacePreferences";
import { updateWorkspacePreference } from "../../lib/preferences";

const ICONS = {
  // A sun for the light, three speed lines for motion (Hybride v3: quiet icons in the bar).
  light: <svg aria-hidden="true" className="rk-icon" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>,
  motion: <svg aria-hidden="true" className="rk-icon" viewBox="0 0 24 24"><path d="M3 7h11M6 12h12M3 17h9" /><circle cx="19" cy="7" r="1.5" /><circle cx="16" cy="17" r="1.5" /></svg>,
} as const;

/** A button in the bar: an icon, with the words of what a press does for assistive tech and the tooltip. */
function BarButton({ icon, label, onPress, shortcut }: { icon: keyof typeof ICONS; label: string; onPress: () => void; shortcut: string }) {
  return <button aria-keyshortcuts={shortcut} className="rk-toggle" onClick={onPress} title={`${label} (${shortcut})`} type="button">{ICONS[icon]}<span className="ds-visually-hidden">{label}</span></button>;
}

/**
 * Motion on stores "full", off stores "reduced"; the third value, "system", is only chosen in Instellingen › Weergave.
 * While the preference is "system", the button follows what the system does. Shares its state with Weergave.
 */
export function MotionToggle() {
  const allowed = useMotionAllowed();
  const { motion } = useWorkspacePreferences();
  const on = motion === "system" ? allowed : motion === "full";
  return <BarButton icon="motion" label={on ? "Beweging uit" : "Beweging aan"} onPress={() => updateWorkspacePreference("motion", on ? "reduced" : "full")} shortcut="M" />;
}

/** The light of the wall: on is the light palette, off the dark one. Shares its state with Weergave. */
export function LightToggle() {
  const on = useWorkspacePreferences().light !== "off";
  return <BarButton icon="light" label={on ? "Licht uit" : "Licht aan"} onPress={() => updateWorkspacePreference("light", on ? "off" : "on")} shortcut="L" />;
}
