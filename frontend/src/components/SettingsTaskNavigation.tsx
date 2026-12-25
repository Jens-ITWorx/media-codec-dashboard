import { TriangleAlert } from "lucide-react";

import { formatCount } from "../lib/formatters";
import { Icon } from "./ui";

type SettingsTaskNavigationProps = {
  activeSection?: string;
  onSelect?: (section: string) => void;
  pendingEvents: number;
  platformHealth: "attention" | "ready" | "syncing" | "unknown";
  onOpenOperations: () => void;
};

// The seven parts of De plank. A part shows a status only where it says something you would act on: the purpose of a
// part is the first line of the part itself. Labels changed (Imports, "Beheer en herstel"); the anchors never do, so old links keep working.
const TASKS = [
  { href: "#devices", label: "Apparaten" },
  { href: "#automation", label: "Automatisering" },
  { href: "#preferences", label: "Weergave" },
  { href: "#integrations", label: "Verbindingen" },
  { href: "#source-monitoring", label: "Imports" },
  { href: "#notifications", label: "Meldingen" },
  { href: "#operations", label: "Beheer en herstel" },
] as const;

export function SettingsTaskNavigation({ activeSection, onSelect, pendingEvents, platformHealth, onOpenOperations }: SettingsTaskNavigationProps) {
  return (
    <nav aria-label="Instellingensecties" className="ins-nav">
      {TASKS.map((task) => {
        const status = task.href === "#source-monitoring"
          ? pendingEvents > 0 ? `${formatCount(pendingEvents)} wachtend` : null
          : task.href === "#integrations"
            ? platformHealth === "attention" ? "Aandacht nodig" : platformHealth === "syncing" ? "Wordt gecontroleerd" : platformHealth === "unknown" ? "Niet bevestigd" : null
            : null;
        // What asks for a look carries an icon and words, not colour alone.
        const attention = status !== null && (task.href === "#source-monitoring" || platformHealth === "attention");

        return (
          <a
            aria-label={status ? `${task.label} (${status})` : undefined}
            aria-current={activeSection === task.href.slice(1) ? "page" : undefined}
            className={`ins-nav__item${attention ? " ins-nav__item--attention" : ""}`}
            href={task.href}
            key={task.href}
            onClick={() => {
              onSelect?.(task.href.slice(1));
              if (task.href === "#operations" || task.href === "#notifications") onOpenOperations();
              else if (task.href !== "#source-monitoring") {
                const target = document.querySelector(task.href);
                const details = target instanceof HTMLDetailsElement ? target : target?.closest("details");
                if (details) details.open = true;
              }
            }}
          >
            <span className="ins-nav__name">{task.label}</span>
            {status ? <span className="ins-nav__status">{attention ? <Icon icon={TriangleAlert} /> : null}{status}</span> : null}
          </a>
        );
      })}
    </nav>
  );
}
