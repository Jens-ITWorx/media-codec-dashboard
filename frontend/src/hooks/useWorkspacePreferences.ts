import { useEffect, useState } from "react";

import { readWorkspacePreferences, subscribeWorkspacePreferences, type WorkspacePreferences } from "../lib/preferences";

/** The stored workspace preferences, kept current when any control (bar toggles, Instellingen › Weergave) saves. */
export function useWorkspacePreferences(): WorkspacePreferences {
  const [preferences, setPreferences] = useState(readWorkspacePreferences);
  useEffect(() => {
    const sync = () => setPreferences(readWorkspacePreferences());
    sync();
    return subscribeWorkspacePreferences(sync);
  }, []);
  return preferences;
}
