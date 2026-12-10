import { useEffect, useState } from "react";
import { apiFetch, readApiError, readApiJson } from "../lib/auth";
import { formatDateTime } from "../lib/formatters";
import "./MediaTimeline.css";

type TimelineEvent = { at: string; stage: "import" | "audit" | "decision" | "queue" | "encode" | "qc" | "final"; title: string; detail: string | null; tone: "neutral" | "good" | "attention" | "retained" };
type Timeline = { mediaId: number; events: TimelineEvent[]; truncated: boolean };

const STAGE_LABEL: Record<TimelineEvent["stage"], string> = {
  import: "Import", audit: "Audit", decision: "Besluit", queue: "Wachtrij", encode: "Encode", qc: "Kwaliteit", final: "Eindstatus",
};

// One chronological story for a media item: import → audit → besluit → wachtrij
// → encode → kwaliteit → eindstatus. Newest first, so the current state leads.
export function MediaTimeline({ mediaId }: { mediaId: number }) {
  const [state, setState] = useState<{ mediaId: number; timeline: Timeline | null; error: string | null } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch(`/api/platform/ledger/${mediaId}/timeline`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error(await readApiError(response, "De tijdlijn kon niet worden geladen"));
        const data = await readApiJson<Timeline>(response, "De tijdlijn kon niet worden geladen");
        if (!Array.isArray(data.events)) throw new Error("De tijdlijn bevat geen geldige gebeurtenissen.");
        return data;
      })
      .then((timeline) => { if (!controller.signal.aborted) setState({ mediaId, timeline, error: null }); })
      .catch((error: unknown) => { if (!controller.signal.aborted) setState({ mediaId, timeline: null, error: error instanceof Error ? error.message : "Tijdlijn niet beschikbaar" }); });
    return () => controller.abort();
  }, [mediaId]);

  const current = state?.mediaId === mediaId ? state : null;
  return (
    <section aria-labelledby={`media-timeline-${mediaId}`} className="media-timeline">
      <h3 id={`media-timeline-${mediaId}`}>Tijdlijn</h3>
      {!current ? <p role="status">Tijdlijn laden…</p> : null}
      {current?.error ? <p role="alert">{current.error}</p> : null}
      {current?.timeline && current.timeline.events.length === 0 ? <p>Nog geen vastgelegde stappen voor dit bestand.</p> : null}
      {current?.timeline && current.timeline.events.length > 0 ? (
        <ol>
          {[...current.timeline.events].reverse().map((event, index) => (
            <li className={`media-timeline__event media-timeline__event--${event.tone}`} key={`${event.at}-${index}`}>
              <span className="media-timeline__stage">{STAGE_LABEL[event.stage]}</span>
              <div>
                <strong>{event.title}</strong>
                {event.detail ? <small>{event.detail}</small> : null}
              </div>
              <time dateTime={event.at}>{formatDateTime(event.at)}</time>
            </li>
          ))}
        </ol>
      ) : null}
      {current?.timeline?.truncated ? <p className="media-timeline__note">Alleen de laatste 80 stappen worden getoond.</p> : null}
    </section>
  );
}
