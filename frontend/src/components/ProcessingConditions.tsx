// The conditions for new work on Verwerking (Regiekamer spec 6.4).
// Safety contract: the one-line summary is only used when every gate is ready.
// As soon as one gate is blocked, unknown or inactive, every condition is shown
// in full and without interaction, blocker first, each with its reason.
import { Check, CircleAlert, CircleHelp, CircleMinus, type LucideIcon } from "lucide-react";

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
  return <section aria-label="Voorwaarden voor automatische verwerking" className="pw-cond">
    {conditions.compact ? <details className="pw-cond__more">
      <summary><Tag icon={Check} tone="ok">{conditions.summary}</Tag></summary>
      <GateList gates={conditions.gates} />
    </details> : <>
      <div className="pw-cond__head">
        <h2>{conditions.title}</h2>
        <Tag tone={conditions.stateTone}>{conditions.stateLabel}</Tag>
      </div>
      <HealthLine items={conditions.items} />
      {conditions.next ? <p className="pw-cond__next"><strong>Eerst oplossen:</strong> {conditions.next}</p> : null}
      <details className="pw-cond__more">
        <summary>Alle voorwaarden met meetwaarden</summary>
        <GateList gates={conditions.gates} />
      </details>
    </>}
  </section>;
}
