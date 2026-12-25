// The conditions for new work on Verwerking (Regiekamer spec 6.4, De plank).
// Safety contract: the one-line summary is only used when every gate is ready.
// As soon as one gate is blocked, unknown or inactive, every unresolved condition is shown
// in full and without interaction, blocker first, each with its reason. Only what is in
// order may fold away, behind "N voorwaarden in orde".
import { Check, CircleAlert, CircleHelp, CircleMinus, type LucideIcon } from "lucide-react";

import { formatCount } from "../lib/formatters";
import { getProcessingConditions, type ProcessingConditionGate } from "../lib/processingPresentation";
import type { ProcessingReadinessState } from "../lib/processingReadiness";
import type { TdarrWorkspace } from "../lib/types";
import { HealthLine, Icon, Tag } from "./ui";

const STATE_ICONS: Record<ProcessingReadinessState, LucideIcon> = { blocked: CircleAlert, inactive: CircleMinus, ready: Check, unknown: CircleHelp };
const STATE_WORDS: Record<ProcessingReadinessState, string> = { blocked: "Geblokkeerd", inactive: "Niet actief", ready: "In orde", unknown: "Onbekend" };

function GateList({ gates }: { gates: ProcessingConditionGate[] }) {
  return <ul className="pw-cond__gates">
    {gates.map((gate) => <li className={`pw-cond__gate pw-cond__gate--${gate.state}`} key={gate.id}>
      <Icon icon={STATE_ICONS[gate.state]} />
      <div>
        <strong>{gate.label}</strong>
        <span className="pw-cond__detail">{gate.detail}</span>
      </div>
      <span className="pw-cond__state">{STATE_WORDS[gate.state]}</span>
    </li>)}
  </ul>;
}

export function ProcessingConditions({ tdarr }: { tdarr: TdarrWorkspace | null | undefined }) {
  const conditions = getProcessingConditions(tdarr);
  const exceptions = conditions.items.filter((item) => item.tone !== "ok");
  const ready = conditions.gates.filter((gate) => gate.state === "ready");
  return <section aria-label="Voorwaarden voor automatische verwerking" className="pw-cond ds-section ds-reveal-host">
    {/* Hybride v3: everything in order still shows every gate, as a quiet list of green dots under one heading. */}
    {conditions.compact ? <>
      <div className="pw-cond__head pw-cond__head--ok">
        <h2>Voorwaarden &amp; toelating</h2>
        <Tag icon={Check} tone="ok">{conditions.summary}</Tag>
      </div>
      <GateList gates={conditions.gates} />
    </> : <>
      {/* Hybride v3: the same name as when all is in order; what is open is the heading under it. */}
      <p className="pw-cond__name">Voorwaarden &amp; toelating</p>
      <div className="pw-cond__head">
        <h2>{conditions.title}</h2>
        <Tag tone={conditions.stateTone}>{conditions.stateLabel}</Tag>
      </div>
      <HealthLine items={exceptions} />
      {/* When the one open condition above already says it, "Eerst oplossen" would only repeat it. */}
      {conditions.next && !(exceptions.length === 1 && exceptions[0].label.includes(conditions.next)) ? <p className="pw-cond__next"><strong>Eerst oplossen:</strong> {conditions.next}</p> : null}
      {ready.length ? <details className="pw-cond__more">
        <summary>{ready.length === 1 ? "1 voorwaarde in orde" : `${formatCount(ready.length)} voorwaarden in orde`}</summary>
        <GateList gates={ready} />
      </details> : null}
    </>}
  </section>;
}
