import { lazy, Suspense, useEffect, useState } from "react";
import { Check, CircleAlert, Clock, RefreshCw, type LucideIcon } from "lucide-react";

import type { PlatformHealth } from "./AppShell";
import { SettingsTaskNavigation } from "./SettingsTaskNavigation";
import { SessionAccess } from "./SessionAccess";
import { WorkspacePreferences } from "./WorkspacePreferences";
import { ReleaseIdentity } from "./ReleaseIdentity";
import { EmptyState, Icon, PageHeader, SectionHeader, Skeleton, Tag, type TagTone } from "./ui";
import { formatCount, formatDateTime } from "../lib/formatters";
import { sourceEventLabel } from "../lib/sourceEventLabels";
import { formatUnknownCount } from "../lib/tdarrStatus";
import type { DashboardOperations, DashboardSyncState, MediaSource, WebhookStatus } from "../lib/types";
import "./SettingsWorkspaceRegie.css";

const AutomationAdministration = lazy(() => import("./AutomationAdministration").then(module => ({default:module.AutomationAdministration})));

const IntegrationDiagnostics = lazy(() =>
  import("./IntegrationDiagnostics").then((module) => ({ default: module.IntegrationDiagnostics })),
);
const OperationsConsole = lazy(() =>
  import("./OperationsConsole").then((module) => ({ default: module.OperationsConsole })),
);

function SettingsChunkFallback({ label }: { label: string }): JSX.Element {
  return <Skeleton label={label} lines={4} />;
}

function formatIntervalMs(value: number): string {
  if (value < 60_000) {
    return `${Math.round(value / 1000)} sec`;
  }

  if (value < 3_600_000) {
    return `${Math.round(value / 60_000)} min`;
  }

  return `${Math.round(value / 3_600_000)} hr`;
}

function toSourceLabel(source: MediaSource): string {
  return source === "sonarr" ? "Sonarr" : "Radarr";
}

function toWebhookStatusLabel(status: WebhookStatus | null): string {
  if (status === "processed") {
    return "Verwerkt";
  }

  if (status === "failed") {
    return "Mislukt";
  }

  if (status === "pending") {
    return "Wachtend";
  }

  return "Nog geen activiteit";
}

/** The word carries the status; tone and icon only support it. */
function WebhookStatusTag({ status }: { status: WebhookStatus | null }): JSX.Element {
  const look: { icon?: LucideIcon; tone?: TagTone } = status === "processed"
    ? { icon: Check, tone: "ok" }
    : status === "failed"
      ? { icon: CircleAlert, tone: "danger" }
      : status === "pending" ? { icon: Clock } : {};
  return <Tag icon={look.icon} tone={look.tone}>{toWebhookStatusLabel(status)}</Tag>;
}

function toWebhookKindLabel(eventKind?: "natural" | "test"): string {
  return eventKind === "test" ? "Testevent" : "Natuurlijk event";
}

function toAbsoluteWebhookUrl(path: string): string {
  if (typeof window === "undefined") {
    return path;
  }

  return new URL(path, window.location.origin).toString();
}

const HEALTH_WORDS: Record<PlatformHealth, string> = { attention: "aandacht", ready: "gezond", syncing: "bezig", unknown: "onbekend" };

const LEGACY_SETTINGS_HASHES: Record<string, string> = {
  runtime: "source-monitoring",
  sources: "source-monitoring",
  "webhook-endpoints": "source-monitoring",
  "webhook-activity": "source-monitoring",
};

function readSection(): string {
  const section = window.location.hash.slice(1);
  const mappedSection = LEGACY_SETTINGS_HASHES[section] ?? section;
  return ["devices", "automation", "preferences", "integrations", "source-monitoring", "notifications", "operations"].includes(mappedSection)
    ? mappedSection
    : "devices";
}

type SettingsWorkspaceProps = {
  fetchedAt: string | null;
  onRefresh: () => void | Promise<unknown>;
  operations: DashboardOperations;
  platformHealth: PlatformHealth;
  priorityCount: number;
  refreshing: boolean;
  syncState: DashboardSyncState;
};

export function SettingsWorkspace({
  fetchedAt,
  onRefresh,
  operations,
  platformHealth,
  priorityCount,
  refreshing,
  syncState,
}: SettingsWorkspaceProps): JSX.Element {
  const [activeSection, setActiveSection] = useState(readSection);
  const [showAllWebhookEvents, setShowAllWebhookEvents] = useState(false);
  const [operationsOpen, setOperationsOpen] = useState(() => ["operations", "notifications"].includes(readSection()));
  useEffect(() => {
    const sync = () => {
      const section = readSection();
      setActiveSection(section);
      if (section === "operations" || section === "notifications") setOperationsOpen(true);
    };
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);

  return (
    <section className="ins">
      <PageHeader
        actions={
          <button className="ds-button" disabled={refreshing} onClick={() => void onRefresh()} type="button">
            <Icon icon={RefreshCw} /><span className="ds-button__label">{refreshing ? "Vernieuwen…" : "Vernieuwen"}</span>
          </button>
        }
        description={<>Bronstatus: {HEALTH_WORDS[platformHealth]} · {formatCount(operations.webhooks.pending)} wachtende events · laatste sync: {formatDateTime(syncState.lastSuccessfulUpdateAt ?? fetchedAt)}</>}
        title="Instellingen"
      />

      <div className="ins-layout">
        <SettingsTaskNavigation
          activeSection={activeSection}
          onSelect={(section) => {
            setActiveSection(section);
          }}
          onOpenOperations={() => setOperationsOpen(true)}
          pendingEvents={operations.webhooks.pending}
          platformHealth={platformHealth}
        />

        <div className="ins-panel">
          <section aria-labelledby="device-profile-heading" className="ins-group" hidden={activeSection !== "devices"} id="devices">
            <header className="ins-group__head">
              <SectionHeader id="device-profile-heading" level={2} title="Apparaten" />
              <p>HDR10 en HDR10+ werken op je apparaten; Dolby Vision zonder HDR10-laag niet.</p>
            </header>
            <p className="ins-text">Een Dolby Vision-label alleen maakt een bestand niet onbruikbaar. De aanwezige HDR10-basislaag en het profielbewijs bepalen de vervanglijst.</p>
            <a className="ins-link" href="/quality?view=playback">Afspeelcompatibiliteit bekijken</a>
          </section>

          <section aria-labelledby="settings-automation-heading" className="ins-group" hidden={activeSection !== "automation"} id="automation">
            <header className="ins-group__head">
              <SectionHeader id="settings-automation-heading" level={2} title="Automatisering" />
              <p>Bepaalt hoeveel werk vanzelf start. De kwaliteitscontrole blijft altijd gelden.</p>
            </header>
            {activeSection === "automation" ? <Suspense fallback={<SettingsChunkFallback label="Automatisering wordt geladen" />}><AutomationAdministration /></Suspense> : null}
          </section>

          <section aria-labelledby="settings-preferences-heading" className="ins-group" hidden={activeSection !== "preferences"} id="preferences">
            <header className="ins-group__head">
              <SectionHeader id="settings-preferences-heading" level={2} title="Weergave" />
              <p>Licht, beweging en contrast. Geldt alleen op dit apparaat.</p>
            </header>
            <WorkspacePreferences />
            <SessionAccess />
          </section>

          <section aria-labelledby="settings-integrations-heading" className="ins-group" hidden={activeSection !== "integrations"} id="integrations">
            <header className="ins-group__head">
              <SectionHeader id="settings-integrations-heading" level={2} title="Verbindingen" />
              <p>Sleutels blijven op de server en zijn hier nooit zichtbaar.</p>
            </header>
            <Suspense fallback={<SettingsChunkFallback label="Diagnostiek wordt geladen" />}>{activeSection === "integrations" ? <IntegrationDiagnostics /> : null}</Suspense>
          </section>

          <section aria-labelledby="settings-sources-heading" className="ins-group" hidden={activeSection !== "source-monitoring"} id="source-monitoring">
            <header className="ins-group__head">
              <SectionHeader id="settings-sources-heading" level={2} title="Imports" />
              <p>Nieuwe bestanden uit Sonarr en Radarr · {formatCount(operations.webhooks.pending)} wachtend</p>
            </header>

            <section className="ins-sec" id="sources">
              <h3>Bronnen</h3>
              <p className="ins-sec__support">Alleen-lezen connectoren blijven server-side; API-sleutels komen nooit in de frontend.</p>
              <div className="ins-sources">
                {(["sonarr", "radarr"] as MediaSource[]).map((source) => {
                  const sourceOps = operations.sources[source];

                  return (
                    <article key={source} className="ins-source">
                      <div className="ins-source__head">
                        <h4>{toSourceLabel(source)}</h4>
                        <WebhookStatusTag status={sourceOps.latestWebhookStatus} />
                      </div>
                      <dl className="ins-kv">
                        <div>
                          <dt>Gevolgde bestanden</dt>
                          <dd>{formatCount(sourceOps.trackedFiles)}</dd>
                        </div>
                        <div>
                          <dt>Laatste webhook</dt>
                          <dd>{formatDateTime(sourceOps.latestWebhookAt)}</dd>
                        </div>
                        <div>
                          <dt>Laatste eventtype</dt>
                          <dd>{sourceOps.latestWebhookEventType == null ? "Nog geen events" : sourceEventLabel(sourceOps.latestWebhookEventType)}</dd>
                        </div>
                        <div>
                          <dt>Laatste natuurlijk event</dt>
                          <dd>{sourceOps.latestNaturalWebhookEventType == null ? "Nog geen natuurlijke events" : sourceEventLabel(sourceOps.latestNaturalWebhookEventType)}</dd>
                        </div>
                        <div>
                          <dt>Natuurlijk / test verwerkt</dt>
                          <dd>{formatUnknownCount(sourceOps.naturalWebhookProcessed ?? null)} / {formatUnknownCount(sourceOps.testWebhookProcessed ?? null)}</dd>
                        </div>
                      </dl>
                    </article>
                  );
                })}
              </div>
            </section>

            <section className="ins-sec" id="runtime">
              <h3>Runtimeprofiel</h3>
              <p className="ins-sec__support">Continu actieve service met geplande synchronisatie en realtime webhook-updates.</p>
              <dl className="ins-kv">
                <div>
                  <dt>Frontend-verversing</dt>
                  <dd>{formatIntervalMs(operations.runtime.frontendPollMs)} fallback-poll</dd>
                </div>
                <div>
                  <dt>Volledige hersync</dt>
                  <dd>{formatIntervalMs(operations.runtime.fullResyncIntervalMs)} geplande controle</dd>
                </div>
                <div>
                  <dt>Codec-kandidaten</dt>
                  <dd>{formatCount(priorityCount)} bestanden</dd>
                </div>
                <div>
                  <dt>Laatste geslaagde sync</dt>
                  <dd>{formatDateTime(syncState.lastSuccessfulUpdateAt ?? fetchedAt)}</dd>
                </div>
              </dl>
            </section>

            <section className="ins-sec" id="webhook-endpoints">
              <h3>Webhook-endpoints</h3>
              <p className="ins-sec__support">Live callbackdoelen voor bijna onmiddellijke updates vanuit Sonarr en Radarr.</p>
              <dl className="ins-kv ins-kv--code">
                <div>
                  <dt>Sonarr webhook</dt>
                  <dd><code>{toAbsoluteWebhookUrl(operations.runtime.webhookPaths.sonarr)}</code></dd>
                </div>
                <div>
                  <dt>Radarr webhook</dt>
                  <dd><code>{toAbsoluteWebhookUrl(operations.runtime.webhookPaths.radarr)}</code></dd>
                </div>
              </dl>
            </section>

            <section className="ins-sec" id="webhook-activity">
              <h3>Webhookactiviteit</h3>
              <p className="ins-sec__support">Recente inkomende events blijven zichtbaar, zodat je de continue service zonder serverlogs kunt controleren.</p>
              <ul aria-label="Webhooktotalen" className="ins-totals">
                <li>{formatCount(operations.webhooks.total)} totaal</li>
                <li>{formatCount(operations.webhooks.processed)} verwerkt</li>
                <li>{formatCount(operations.webhooks.failed)} mislukt</li>
                <li>{formatCount(operations.webhooks.pending)} wachtend</li>
                <li>{formatUnknownCount(operations.webhooks.natural ?? null)} natuurlijk</li>
                <li>{formatUnknownCount(operations.webhooks.test ?? null)} test</li>
              </ul>
              {operations.webhooks.recent.length > 0 ? (
                <>
                  <div className="ins-events">
                    {(showAllWebhookEvents ? operations.webhooks.recent : operations.webhooks.recent.slice(0, 5)).map((event) => (
                      <article key={event.id} className="ins-event">
                        <div className="ins-event__copy">
                          <strong>{event.mediaTitle ?? sourceEventLabel(event.eventType)}</strong>
                          <p>
                            {toSourceLabel(event.source)} · {sourceEventLabel(event.eventType)}
                            <span> | </span>
                            {event.externalId}
                          </p>
                          {event.mediaPath ? <code className="ins-event__path" title={event.mediaPath}>{event.mediaPath}</code> : <small className="ins-event__fallback">Ouder event zonder bestandscontext</small>}
                        </div>
                        <div className="ins-event__tags">
                          <Tag>{toWebhookKindLabel(event.eventKind)}</Tag>
                          <WebhookStatusTag status={event.status} />
                        </div>
                        <p className="ins-event__timing">
                          Ontvangen {formatDateTime(event.receivedAt)}
                          {event.processedAt ? (
                            <>
                              <span> | </span>
                              Verwerkt {formatDateTime(event.processedAt)}
                            </>
                          ) : null}
                          {event.processingDurationMs !== null ? (
                            <>
                              <span> | </span>
                              {event.processingDurationMs} ms
                            </>
                          ) : null}
                        </p>
                      </article>
                    ))}
                  </div>
                  {operations.webhooks.recent.length > 5 ? (
                    <button
                      aria-expanded={showAllWebhookEvents}
                      className="ds-button ins-events__toggle"
                      onClick={() => setShowAllWebhookEvents((current) => !current)}
                      type="button"
                    >
                      {showAllWebhookEvents
                        ? "Minder events tonen"
                        : `Alle ${formatCount(operations.webhooks.recent.length)} recente events tonen`}
                    </button>
                  ) : null}
                </>
              ) : (
                <EmptyState title="Nog geen webhookactiviteit ontvangen">De geplande synchronisatie houdt de cache intussen actueel.</EmptyState>
              )}
            </section>
          </section>

          <section aria-labelledby="settings-operations-heading" className="ins-group" hidden={!["operations", "notifications"].includes(activeSection)}>
            <header className="ins-group__head">
              <SectionHeader id="settings-operations-heading" level={2} title={activeSection === "notifications" ? "Meldingen" : "Beheer en herstel"} />
              <p>{activeSection === "notifications" ? "Gegroepeerde open gebeurtenissen en oorzaken staan in de beheerconsole." : "Runtime, herstelpunten en operationele controle."}</p>
            </header>
            {/* The console loads on demand: only when this group is chosen and the operator leaves it open. */}
            <details
              className="ins-fold ins-fold--gate"
              id="operations"
              onToggle={(event) => setOperationsOpen(event.currentTarget.open)}
              open={operationsOpen}
            >
              <summary>
                <span><strong>Beheerconsole</strong><small>Synchronisatie, backups en herstelacties</small></span>
                <b>{operationsOpen ? "Geopend" : "Op aanvraag"}</b>
              </summary>
              {operationsOpen && ["operations", "notifications"].includes(activeSection) ? (
                <Suspense fallback={<SettingsChunkFallback label="Beheerconsole wordt geladen" />}>
                  <OperationsConsole />
                </Suspense>
              ) : null}
            </details>
          </section>
        </div>

        <details className="ins-about"><summary>Over dit platform</summary><ReleaseIdentity /></details>
      </div>
    </section>
  );
}
