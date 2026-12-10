import { useId, useRef, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";

type Selection = { id: string; sample: string; codec: string; body: string };

async function readSelection(file: File): Promise<Selection> {
  // Bound local reads while allowing whitespace in pretty-printed exports.
  if (file.size > 1024 * 1024) throw new Error("Dit bestand is groter dan 1 MiB. Kies een afzonderlijke experimentexport.");
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error("Kan dit bestand niet als JSON lezen. Kies een Codec Lab-export.");
  }
  if (parsed?.schemaVersion !== 1 || typeof parsed.experimentId !== "string" ||
    typeof parsed.sample?.id !== "string" || typeof parsed.encoder?.codec !== "string") {
    throw new Error("Kies een v1-experimentexport met een experiment-ID, bronfragment en codec.");
  }
  const body = JSON.stringify(parsed);
  if (new TextEncoder().encode(body).length > 64 * 1024) throw new Error("Het experiment is groter dan 64 KiB.");
  return { id: parsed.experimentId, sample: parsed.sample.id, codec: parsed.encoder.codec, body };
}

export function CodecLabImport({ onImported }: { onImported: () => void }) {
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const selectionVersion = useRef(0);
  const submitting = useRef(false);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function selectFile(file?: File) {
    const version = ++selectionVersion.current;
    setSelection(null);
    setMessage("");
    setError("");
    if (!file) return;
    try {
      const result = await readSelection(file);
      if (version === selectionVersion.current) setSelection(result);
    } catch (caught) {
      if (version === selectionVersion.current) setError(caught instanceof Error ? caught.message : "Bestand lezen mislukt.");
    }
  }

  async function submit() {
    if (!selection || submitting.current) return;
    submitting.current = true;
    setPending(true);
    setError("");
    try {
      const response = await apiFetch("/api/codec-lab/experiments", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: selection.body,
      });
      if (!response.ok) throw new Error(await readApiError(response, "Importeren mislukt"));
      const receipt = await readApiJson<{ experimentId?: string; payloadSha256?: string } | null>(response, "Importbevestiging ontbreekt");
      if ((response.status !== 200 && response.status !== 201) || receipt?.experimentId !== selection.id ||
        !/^[a-f0-9]{64}$/.test(receipt.payloadSha256 ?? "")) {
        throw new Error("De server heeft deze import nog niet bevestigd. Je kunt hetzelfde bestand opnieuw aanbieden.");
      }
      setMessage(response.status === 201 ? `Experiment geïmporteerd: ${selection.id}.` : `Dit experiment was al geïmporteerd: ${selection.id}.`);
      setSelection(null);
      if (input.current) input.current.value = "";
      onImported();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Importeren mislukt.");
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return <details className="codec-lab__import">
    <summary>Experiment importeren</summary>
    <form onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <p>Gebruik een geschoonde export. Na bevestiging bewaart het dashboard dit meetresultaat als een vast onderzoeksrecord.</p>
      <label htmlFor={inputId}>Kies een Codec Lab-export (.json)</label>
      <input accept=".json,application/json" disabled={pending} id={inputId} onChange={(event) => void selectFile(event.target.files?.[0])} ref={input} type="file" />
      {selection ? <p><strong>{selection.sample}</strong> · {selection.codec.toUpperCase()}<br /><code>{selection.id}</code></p> : null}
      {error ? <p className="codec-lab__failure" role="alert">{error}</p> : null}
      {selection ? <div><button className="ds-button" disabled={pending} type="submit">{pending ? "Importeren…" : "Import bevestigen"}</button></div> : null}
      {message ? <p role="status">{message}</p> : null}
    </form>
  </details>;
}
