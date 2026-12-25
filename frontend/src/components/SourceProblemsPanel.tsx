import { useCallback, useEffect, useRef, useState } from "react";
import { Check, Copy, Folder } from "lucide-react";
import { formatCount, formatDateTime, titleWithEpisode } from "../lib/formatters";
import { useSourceProblems, type SourceProblem, type SourceProblemsState } from "../hooks/useSourceProblems";
import { Icon, SectionHeader, Tag } from "./ui";
import "./SourceProblemsPanel.css";

export type { SourceProblem };

const kindLabels: Record<SourceProblem["reasonCode"], string> = {
  "source-damaged": "Bron beschadigd",
  "source-irregular": "Onregelmatige tijdstempels",
};
const REASON_ORDER: SourceProblem["reasonCode"][] = ["source-damaged", "source-irregular"];

function detectService(sourcePath: string): "Sonarr" | "Radarr" | "Sonarr / Radarr" {
  if (/\/series\/|\/tv\/|s\d{1,2}e\d{1,2}/i.test(sourcePath)) return "Sonarr";
  if (/\/films\/|\/movies\//i.test(sourcePath)) return "Radarr";
  return "Sonarr / Radarr";
}

/** The first sentence of an explanation (a clause before ";" counts as one) and the rest, for "Uitleg". */
export function splitFirstSentence(text: string): { first: string; rest: string | null } {
  const match = /^(.+?)([.;!?])\s+(\S[\s\S]*)$/.exec(text.trim());
  if (!match) return { first: text.trim(), rest: null };
  const rest = match[3]!.trim();
  return { first: `${match[1]}${match[2] === ";" ? "." : match[2]}`, rest: rest.charAt(0).toLocaleUpperCase("nl-BE") + rest.slice(1) };
}

/** The value every item shares, or null when they differ (then each row keeps its own). */
function shared<T>(items: SourceProblem[], pick: (item: SourceProblem) => T): T | null {
  const first = pick(items[0]!);
  return items.every((item) => pick(item) === first) ? first : null;
}

function Explanation({ text }: { text: string }) {
  const { first, rest } = splitFirstSentence(text);
  return <div className="source-problems__explanation">
    <p>{first}</p>
    {rest ? <details><summary>Uitleg</summary><p>{rest}</p></details> : null}
  </div>;
}

// Files whose problem lies in the source itself. Retrying cannot help, so they
// are listed apart from ordinary failures with the exact path to replace.
// Afwerking slice 1: grouped by reason, the explanation and a shared action said
// once per group, then one compact row per file.
export function SourceProblemsPanel({ shared: provided, onCountChange }: { shared?: SourceProblemsState; onCountChange?: (count: number | null) => void } = {}) {
  const local = useSourceProblems(!provided);
  const { failed, items } = provided ?? local;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const copy = useCallback((text: string, key: string) => {
    void (async () => {
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const textarea = document.createElement("textarea");
          textarea.value = text;
          textarea.style.position = "fixed";
          textarea.style.opacity = "0";
          document.body.appendChild(textarea);
          textarea.select();
          document.execCommand("copy");
          document.body.removeChild(textarea);
        }
        if (mounted.current) {
          setCopiedKey(key);
          if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
          copyTimeoutRef.current = setTimeout(() => {
            if (mounted.current) setCopiedKey(null);
          }, 2000);
        }
      } catch {
        /* Clipboard access might be blocked */
      }
    })();
  }, []);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
    };
  }, []);

  // The screen counts these files on its Problemen tab; unknown stays unknown, never zero.
  const count = failed ? null : items?.length;
  useEffect(() => { if (count !== undefined) onCountChange?.(count); }, [count, onCountChange]);

  if (failed) return <p className="source-problems__unknown" role="status">Bronproblemen konden niet worden geladen.</p>;
  if (!items || items.length === 0) return null;
  const groups = REASON_ORDER.map((reason) => ({ reason, items: items.filter((item) => item.reasonCode === reason) }))
    .filter((group) => group.items.length > 0);
  return <section className="source-problems" aria-labelledby="source-problems-title">
    <SectionHeader
        actions={<span className="source-problems__count">{formatCount(items.length)} te vervangen</span>}
        // One line for the section; the reason of each group has its own Uitleg below, so the section has none.
        description="Opnieuw proberen in Tdarr helpt niet en ze worden niet automatisch opnieuw aangeboden: vervang het bestand via Sonarr of Radarr (het origineel blijft behouden, het dashboard verwijdert niets)."
        id="source-problems-title"
        title="Bestanden die een nieuwe bron nodig hebben"
      />
    {groups.map((group) => {
      const headingId = `source-problems-${group.reason}`;
      const summary = shared(group.items, (item) => item.summary);
      const action = shared(group.items, (item) => item.action);
      return <section aria-labelledby={headingId} className={`source-problems__group source-problems__group--${group.reason}`} key={group.reason}>
        <header className="source-problems__group-head">
          <h4 id={headingId}>{kindLabels[group.reason]}</h4>
          <span>{formatCount(group.items.length)} {group.items.length === 1 ? "bestand" : "bestanden"}</span>
        </header>
        {summary ? <Explanation text={summary} /> : null}
        {action ? <p className="source-problems__action"><strong>Actie:</strong> {action}</p> : null}
        <ul>
          {group.items.map((item) => {
            const service = detectService(item.sourcePath);
            const displayTitle = titleWithEpisode(item.title, item.sourcePath);
            const titleKey = `${item.queueItemId}:title`;
            const pathKey = `${item.queueItemId}:path`;
            const titleCopied = copiedKey === titleKey;
            const pathCopied = copiedKey === pathKey;
            return (
              <li key={item.queueItemId}>
                <div className="source-problems__row">
                  <strong className="source-problems__name">{displayTitle}</strong>
                  <Tag tone="accent">{service}</Tag>
                  <code className="source-problems__path" title={item.tdarrPath}>{item.tdarrPath}</code>
                  <div className="source-problems__actions">
                    <button type="button" className="source-problems__btn" onClick={() => copy(item.title, titleKey)} title="Kopieer titel om te zoeken in Sonarr/Radarr">
                      <Icon icon={titleCopied ? Check : Copy} />
                      <span className="ds-visually-hidden">{titleCopied ? `Titel gekopieerd: ${displayTitle}` : `Kopieer titel van ${displayTitle}`}</span>
                    </button>
                    <button type="button" className="source-problems__btn" onClick={() => copy(item.tdarrPath, pathKey)} title="Kopieer bestandspad">
                      <Icon icon={pathCopied ? Check : Folder} />
                      <span className="ds-visually-hidden">{pathCopied ? `Pad gekopieerd: ${displayTitle}` : `Kopieer pad van ${displayTitle}`}</span>
                    </button>
                  </div>
                </div>
                <small>Vastgesteld {formatDateTime(item.failedAt)}</small>
                {summary == null ? <Explanation text={item.summary} /> : null}
                {action == null && item.action ? <p className="source-problems__action"><strong>Actie:</strong> {item.action}</p> : null}
                {item.detail ? <details><summary>Technische foutmelding</summary><p>{item.detail}</p></details> : null}
              </li>
            );
          })}
        </ul>
      </section>;
    })}
  </section>;
}
