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

const TASKS = [
  { description:"HDR10 en HDR10+ en de vervanglijst.", href:"#devices", label:"Apparaten" },
  { description:"Toelating, capaciteit, tijdvensters en herhalingen.", href:"#automation", label:"Automatisering" },
  {
    description: "Dichtheid, beweging en contrast op dit apparaat.",
    href: "#preferences",
    label: "Weergave",
  },
  {
    description: "Verbindingen en alleen-lezen integratiestatus.",
    href: "#integrations",
    label: "Verbindingen",
  },
  {
    description: "Bronnen, webhooks en recente inkomende events.",
    href: "#source-monitoring",
    label: "Bronnen & events",
  },
  {description:"Gegroepeerde open gebeurtenissen en oorzaken.",href:"#notifications",label:"Meldingen"},
  {
    description: "Runtime, herstelpunten en operationele controle.",
    href: "#operations",
    label: "Beheer & herstel",
  },
] as const;

export function SettingsTaskNavigation({ activeSection, onSelect, pendingEvents, platformHealth, onOpenOperations }: SettingsTaskNavigationProps) {
  return (
    <nav aria-label="Instellingensecties" className="ins-nav">
      {TASKS.map((task) => {
        const status = task.href === "#source-monitoring"
          ? pendingEvents > 0 ? `${formatCount(pendingEvents)} wachtend` : "Geen open events"
          : task.href === "#integrations"
            ? platformHealth === "attention" ? "Aandacht nodig" : platformHealth === "syncing" ? "Wordt gecontroleerd" : platformHealth === "unknown" ? "Status niet bevestigd" : "Status beschikbaar"
            : task.href === "#notifications" ? "Open gebeurtenissen" : task.href === "#operations" ? "Veilig begrensd" : task.href === "#automation" ? "Veilige toelating" : task.href === "#devices" ? "HDR10 / HDR10+" : "Lokaal bewaard";
        // Waiting events are the one status in this list that asks for a look: an icon and the count, not colour alone.
        const attention = task.href === "#source-monitoring" && pendingEvents > 0;

        return (
          <a
            aria-label={`${task.label} (${status})`}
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
            <span className="ins-nav__status">{attention ? <Icon icon={TriangleAlert} /> : null}{status}</span>
            <span className="ins-nav__desc">{task.description}</span>
          </a>
        );
      })}
    </nav>
  );
}
