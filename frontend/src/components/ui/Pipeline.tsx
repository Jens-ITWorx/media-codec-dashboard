import type { MouseEvent } from "react";

import "./regiekamer.css";

export type PipelineStage = { current?: boolean; href: string; key: string; label: string; note?: string; value: number | null };

/**
 * The flow of work as a row of linked stages. A stage whose count is unknown (or not a real number) is
 * left out rather than shown as zero; a known zero is shown.
 */
export function Pipeline({ onFollow, stages }: {
  onFollow?: (event: MouseEvent<HTMLAnchorElement>, stage: PipelineStage) => void;
  stages: PipelineStage[];
}) {
  const known = stages.filter((stage) => typeof stage.value === "number" && Number.isFinite(stage.value));
  if (known.length === 0) return null;
  return (
    <nav aria-label="Pijplijn" className="ds-pipeline">
      <ol>
        {known.map((stage) => (
          <li key={stage.key}>
            <a
              aria-current={stage.current ? "step" : undefined}
              className={stage.current ? "ds-pipeline__stage ds-pipeline__stage--current" : "ds-pipeline__stage"}
              href={stage.href}
              onClick={onFollow ? (event) => onFollow(event, stage) : undefined}
            >
              <span className="ds-pipeline__label">{stage.label}</span>
              <span className="ds-pipeline__value">{stage.value!.toLocaleString("nl-BE")}</span>
              {stage.note ? <span className="ds-pipeline__note">{stage.note}</span> : null}
            </a>
          </li>
        ))}
      </ol>
    </nav>
  );
}
