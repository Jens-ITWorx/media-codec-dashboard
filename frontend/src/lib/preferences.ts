export type WorkspaceDensity = "balanced" | "compact";
export type WorkspaceMotion = "system" | "full" | "reduced";
export type WorkspaceContrast = "standard" | "high";
export type WorkspaceLight = "on" | "off";

export type WorkspacePreferences = {
  density: WorkspaceDensity;
  motion: WorkspaceMotion;
  contrast: WorkspaceContrast;
  light: WorkspaceLight;
};

const STORAGE_KEY = "media-fidelity:workspace-preferences";

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  density: "balanced",
  motion: "system",
  contrast: "standard",
  light: "off",
};

export function readWorkspacePreferences(): WorkspacePreferences {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_PREFERENCES;

  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<WorkspacePreferences>;
    return {
      density: stored.density === "compact" ? "compact" : "balanced",
      motion: stored.motion === "full" || stored.motion === "reduced" ? stored.motion : "system",
      contrast: stored.contrast === "high" ? "high" : "standard",
      light: stored.light === "on" ? "on" : "off",
    };
  } catch {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
}

export function applyWorkspacePreferences(preferences: WorkspacePreferences): void {
  const root = document.documentElement;
  root.dataset.density = preferences.density;
  root.dataset.contrast = preferences.contrast;
  root.dataset.light = preferences.light;

  if (preferences.motion === "system") root.removeAttribute("data-motion");
  else root.dataset.motion = preferences.motion;
}

const CHANGE_EVENT = "media-fidelity:workspace-preferences";

export function saveWorkspacePreferences(preferences: WorkspacePreferences): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  applyWorkspacePreferences(preferences);
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** Store one choice on top of what is stored now, so a control never writes back a stale copy of the other fields. */
export function updateWorkspacePreference<K extends keyof WorkspacePreferences>(key: K, value: WorkspacePreferences[K]): WorkspacePreferences {
  const next = { ...readWorkspacePreferences(), [key]: value };
  saveWorkspacePreferences(next);
  return next;
}

/** Calls the listener after every save in this tab and after a change from another tab. Returns the unsubscribe. */
export function subscribeWorkspacePreferences(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === null || event.key === STORAGE_KEY) { applyWorkspacePreferences(readWorkspacePreferences()); listener(); } };
  window.addEventListener(CHANGE_EVENT, listener);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(CHANGE_EVENT, listener);
    window.removeEventListener("storage", onStorage);
  };
}
