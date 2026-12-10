import { useEffect, useState } from "react";
import { apiFetch, readApiJson } from "../lib/auth";

export function ReleaseIdentity() {
  const [revision, setRevision] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch("/api/runtime", { signal: controller.signal }).then(response => { if(!response.ok) throw new Error("Live versie niet beschikbaar"); return readApiJson<{ revision: string | null }>(response, "Live versie niet beschikbaar"); })
      .then((data) => { if (!controller.signal.aborted) { setRevision(data.revision); setChecked(true); } })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, []);
  return <div className="ins-release"><span>Live applicatieversie</span><code title={revision ?? undefined}>{error ? "Niet bereikbaar" : revision?.slice(0, 12) ?? (checked ? "Versie niet geregistreerd" : "Wordt gecontroleerd…")}</code><small>Versie gemeld door het draaiende proces.</small></div>;
}
