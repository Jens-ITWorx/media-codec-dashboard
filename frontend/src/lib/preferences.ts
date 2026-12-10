export type WorkspaceDensity = "balanced" | "compact";
export type WorkspaceMotion = "system" | "full" | "reduced";
export type WorkspaceContrast = "standard" | "high";

export type WorkspacePreferences = {
  density: WorkspaceDensity;
  motion: WorkspaceMotion;
  contrast: WorkspaceContrast;
};

const STORAGE_KEY = "media-fidelity:workspace-preferences";

export const DEFAULT_WORKSPACE_PREFERENCES: WorkspacePreferences = {
  density: "balanced",
  motion: "system",
  contrast: "standard",
};

export function readWorkspacePreferences(): WorkspacePreferences {
  if (typeof window === "undefined") return DEFAULT_WORKSPACE_PREFERENCES;

  try {
    const stored = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<WorkspacePreferences>;
    return {
      density: stored.density === "compact" ? "compact" : "balanced",
      motion: stored.motion === "full" || stored.motion === "reduced" ? stored.motion : "system",
      contrast: stored.contrast === "high" ? "high" : "standard",
    };
  } catch {
    return DEFAULT_WORKSPACE_PREFERENCES;
  }
}

export function applyWorkspacePreferences(preferences: WorkspacePreferences): void {
  const root = document.documentElement;
  root.dataset.density = preferences.density;
  root.dataset.contrast = preferences.contrast;

  if (preferences.motion === "system") root.removeAttribute("data-motion");
  else root.dataset.motion = preferences.motion;
}

export function saveWorkspacePreferences(preferences: WorkspacePreferences): void {
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  applyWorkspacePreferences(preferences);
}
