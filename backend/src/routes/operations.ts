import { Router, type Request, type Response } from "express";
import { performance } from "node:perf_hooks";
import { z } from "zod";

import { countWords } from "../domain/dutchCount";
import { countSourceUpgrades } from "../domain/sourceUpgrades";
import type { TdarrClient, TdarrProblem } from "../integrations/tdarrClient";
import { createStructuredLogger } from "../logger";
import { createProcessingActivityMonitor } from "../services/processingActivityMonitor";
import { arrayAdmissionBlocker } from "../services/unraidArrayState";
import { registerConversionRoutes } from "./operationsConversion";
import type { OperationsRouteDeps } from "./operationsDeps";
import { registerTdarrRecoveryRoutes } from "./operationsTdarrRecovery";

export type { OperationsRouteDeps } from "./operationsDeps";
export { mapWithConcurrency, SOURCE_CHECK_CONCURRENCY } from "../services/tdarrRecoveryReviewService";

// Enough history for Instellingen to group recent events per type with a count and date range; was 20, which a
// handful of informational recovery notices could fill on their own (Afwerking slice 6).
const NOTIFICATION_HISTORY_LIMIT = 100;

const decisionSchema = z.object({
  disposition: z.enum(["planned", "deferred", "ignored"]),
  note: z.string().trim().max(500).nullable().optional(),
});
const restoreSchema = z.object({ name: z.string().min(1), confirm: z.literal("RESTORE") });
const notificationRuleSchema = z.object({
  backlogCountThreshold: z.number().int().positive().nullable(),
  syncFailureEnabled: z.boolean(),
});
const automationSettingsSchema = z.object({
  enabled: z.boolean(),
  batchSize: z.number().int().min(1).max(50),
  maxActive: z.number().int().min(1).max(200),
  perCollectionLimit: z.number().int().min(1).max(10),
  maintenanceStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  maintenanceEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
}).strict().superRefine((value, context) => {
  if ((value.maintenanceStart == null) !== (value.maintenanceEnd == null)) context.addIssue({ code: "custom", message: "Beide onderhoudstijden zijn vereist", path: ["maintenanceEnd"] });
  // An equal start and end would be a window that never opens: the automation would idle without saying why.
  if (value.maintenanceStart != null && value.maintenanceStart === value.maintenanceEnd) context.addIssue({ code: "custom", message: "Begin- en eindtijd van het venster mogen niet gelijk zijn", path: ["maintenanceEnd"] });
});
const nodePauseSchema = z.object({ paused: z.boolean() }).strict();
const startAutomationSchema = z.object({ confirm: z.literal("START") }).strict();
const verifiedCompletionSchema = z.object({ confirm: z.literal("CONFIRM_VERIFIED_COMPLETION") }).strict();
const sourceUpgradeSchema = z.object({ reportItemId: z.string().regex(/^[a-f0-9]{20}$/), confirm: z.literal("SEARCH") }).strict();
const sourceAutopilotSettingsSchema = z.object({
  enabled: z.boolean(),
  minimumPriority: z.number().int().min(60).max(100),
  maxSearchesPerRun: z.number().int().min(1).max(10),
  maxSearchesPerDay: z.number().int().min(1).max(50),
  cooldownDays: z.number().int().min(1).max(90),
}).strict();

export function createOperationsRouter(deps: OperationsRouteDeps): Router {
  const router = Router();
  const logger = deps.logger ?? createStructuredLogger();
  const activityMonitor = createProcessingActivityMonitor();
  let connectionCache: { expiresAt: number; value: Awaited<ReturnType<TdarrClient["checkConnection"]>> } | null = null;
  type GlobalPauseSnapshot = {
    paused: boolean | null;
    reason: "manual" | "cache" | null;
    checkedAt: string | null;
    stale: boolean;
    error: string | null;
  };
  const GLOBAL_PAUSE_READ_TIMEOUT_MS = 1_000;
  let globalPauseCache: { paused: boolean; reason: "manual" | "cache" | null; checkedAt: string; stale: false; error: null } | null = null;
  let globalPauseRead: Promise<GlobalPauseSnapshot> | null = null;
  const getTdarrConnection = async (force = false) => {
    if (!deps.tdarr) return null;
    if (!force && connectionCache && connectionCache.expiresAt > Date.now()) return connectionCache.value;
    const value = await deps.tdarr.client.checkConnection();
    connectionCache = { expiresAt: Date.now() + 30_000, value };
    return value;
  };
  const unknownGlobalPause = (checkedAt: string | null, error: string): GlobalPauseSnapshot => ({
    paused: null,
    reason: null,
    checkedAt,
    stale: false,
    error,
  });
  const getGlobalPauseSnapshot = async (): Promise<GlobalPauseSnapshot> => {
    if (globalPauseRead) return waitForGlobalPauseRead(globalPauseRead);
    if (!deps.tdarr?.client.getGlobalPause) {
      return unknownGlobalPause(null, "Tdarr kan de algemene pauzestatus niet bevestigen");
    }

    const checkedAt = new Date().toISOString();
    const currentRead = Promise.resolve().then(() => deps.tdarr!.client.getGlobalPause!())
      .then((value) => {
        const snapshot = { paused: value.paused, reason: value.reason, checkedAt, stale: false, error: null } satisfies GlobalPauseSnapshot;
        globalPauseCache = snapshot;
        return snapshot;
      })
      .catch(() => globalPauseCache
        ? { ...globalPauseCache, stale: true, error: "De actuele algemene Tdarr-pauze kon niet worden vernieuwd" }
        : unknownGlobalPause(checkedAt, "De algemene Tdarr-pauze kon niet worden uitgelezen"))
      .finally(() => {
        if (globalPauseRead === currentRead) globalPauseRead = null;
      });
    globalPauseRead = currentRead;
    return waitForGlobalPauseRead(currentRead);
  };
  function waitForGlobalPauseRead(read: Promise<GlobalPauseSnapshot>): Promise<GlobalPauseSnapshot> {
    return new Promise((resolve) => {
    let settled = false;
    const timerRef: { current: ReturnType<typeof setTimeout> | null } = { current: null };
    const finish = (snapshot: GlobalPauseSnapshot) => {
      if (settled) return;
      settled = true;
      if (timerRef.current) clearTimeout(timerRef.current);
      resolve(snapshot);
    };
    timerRef.current = setTimeout(() => {
      finish(globalPauseCache
        ? { ...globalPauseCache, stale: true, error: "De actuele algemene Tdarr-pauze reageert niet; de laatste uitlezing is verouderd" }
        : unknownGlobalPause(new Date().toISOString(), "De actuele algemene Tdarr-pauze reageert niet"));
    }, GLOBAL_PAUSE_READ_TIMEOUT_MS);
    read.then(finish, () => finish(unknownGlobalPause(new Date().toISOString(), "De algemene Tdarr-pauze kon niet worden uitgelezen")));
    });
  }

  const getOperationalContext = (automation = deps.tdarr?.automation?.getState() ?? null) => {
    deps.repository.reconcileSourceUpgradeRequests?.(new Date().toISOString());
    const sourceUpgrades = deps.repository.listSourceUpgradeRequests?.(100) ?? [];
    const quality = deps.getQualitySummary?.() ?? null;
    const decisions = quality?.decisions;
    const queue = deps.tdarr?.queueService.list(100) ?? [];
    const reconciliation = deps.tdarr?.queueService.getReconciliationState?.() ?? null;
    const counts = queue.reduce((result, item) => {
      const terminal = item.terminalOutcome ?? (item.status === "completed" ? "completed" : item.status === "failed" ? "failed" : "active");
      // A failure that a later handoff of the same item resolved is history, not an open alert.
      const outcome = terminal === "failed" && item.laterOutcome ? "failed-resolved-later" : terminal;
      result[outcome] = (result[outcome] ?? 0) + 1;
      return result;
    }, {} as Record<string, number>);
    const alerts: Array<{ id: string; severity: "info" | "warning" | "critical"; title: string; message: string; action: string }> = [];
    const sourceAutopilot = deps.sourceAutopilot?.getState() ?? null;
    // An array refusal is the "array" gate's own Te doen line while the disk is down, and stale
    // once it is back (the next successful tick clears it): never a second automation alert.
    // Likewise a no-worker refusal while every node is paused: the pause is the worker gate's line ("Tdarr-node staat gepauzeerd").
    if (automation?.lastError && automation.lastErrorCode === "gpu") alerts.push({ id: "automation", severity: "info", title: "Omzettingen wachten op de grafische kaart", message: automation.lastError, action: "Niets te doen; dit lost vanzelf op" });
    else if (automation?.lastError && automation.lastErrorCode !== "array" && automation.lastErrorCode !== "paused") alerts.push({ id: "automation", severity: "critical", title: "Automatische doorstroming vraagt aandacht", message: automation.lastError, action: "Controleer worker, Flow en padkoppeling" });
    if (sourceAutopilot?.lastError) alerts.push({ id: "source-autopilot", severity: "warning", title: "Bronautopilot vraagt aandacht", message: sourceAutopilot.lastError, action: "Controleer Sonarr/Radarr en de bronautopilotlimieten" });
    if ((counts.failed ?? 0) > 0) alerts.push({ id: "queue-failed", severity: "critical", title: `${countWords(counts.failed ?? 0, "verwerking", "verwerkingen")} mislukt`, message: "Deze bestanden hebben geen veilig eindresultaat bereikt.", action: "Open het transcoderapport en controleer Tdarr" });
    const stalledIndexing = queue.filter(item => item.status === "scanning" && Date.now() - Date.parse(item.submittedAt) > 20 * 60_000).length;
    if (stalledIndexing) alerts.push({id:"indexing-stalled",severity:"warning",title:`${stalledIndexing === 1 ? "1 bestand wacht" : `${stalledIndexing} bestanden wachten`} lang op indexering`,message:"Al meer dan twintig minuten in de indexeringsfase. Een geslaagde statuscontrole bewijst geen voortgang; controleer bronpad, eindrapport en Tdarr-index.",action:"Bekijk de overdracht; zonder exact eindbewijs blijft de toelatingsplaats bezet"});
    const staleQueue = queue.filter((item) => !["completed", "failed"].includes(item.status) && Date.now() - Date.parse(item.lastCheckedAt ?? item.submittedAt) > 20 * 60_000).length;
    if (staleQueue > 0) alerts.push({ id: "queue-stale", severity: "warning", title: `${staleQueue === 1 ? "1 overdracht lijkt" : `${staleQueue} overdrachten lijken`} stil te staan`, message: "Er kwam meer dan twintig minuten geen nieuwe betrouwbare status binnen.", action: "Vernieuw de status en controleer de Tdarr-worker" });
    if (reconciliation?.blockers.length) alerts.push({ id: "queue-reconciliation", severity: "critical", title: "Tdarr-reconciliatie vraagt actie", message: reconciliation.blockers.join(" "), action: "Vernieuw de Tdarr-status en inspecteer onduidelijke overdrachten" });
    const failedUpgrades = countSourceUpgrades(sourceUpgrades).failed ?? 0;
    if (failedUpgrades > 0) alerts.push({ id: "upgrade-failed", severity: "warning", title: `${countWords(failedUpgrades, "bronzoekopdracht", "bronzoekopdrachten")} mislukt`, message: "Sonarr of Radarr heeft de gevraagde bronzoekactie niet afgerond.", action: "Controleer de betreffende bronaanvraag" });
    if ((quality?.states["qc-failed"] ?? 0) > 0) alerts.push({ id: "qc-failed", severity: "critical", title: `${quality!.states["qc-failed"] === 1 ? "1 bestand faalde" : `${quality!.states["qc-failed"]} bestanden faalden`} kwaliteitscontrole`, message: "De output werd niet als geverifieerd eindbestand aanvaard.", action: "Bekijk de objectieve metingen en streamcontrole" });
    const operationalStatus = alerts.some((alert) => alert.severity === "critical")
      ? "action-required"
      : alerts.some((alert) => alert.severity === "warning") || reconciliation?.status === "degraded"
        ? "degraded"
        : automation && !automation.enabled
          ? "blocked"
          : "healthy";
    return {
      queue,
      reconciliation,
      operationalStatus,
      sourceUpgrades,
      sourceAutopilot,
      alerts,
      funnel: quality ? {
        assessed: quality.total - (quality.states["assessment-pending"] ?? 0),
        replace: decisions?.["replace-source"] ?? (quality.states["source-review"] ?? 0),
        upgradeRecommended: decisions?.["source-upgrade-optional"] ?? 0,
        review: decisions?.["manual-review"] ?? (quality.states.exception ?? 0),
        ready: decisions?.["ready-for-av1"] ?? (quality.states["ready-to-encode"] ?? 0),
        active: decisions?.processing ?? (quality.states.processing ?? 0),
        verification: decisions?.["verification-pending"] ?? (quality.states["qc-pending"] ?? 0),
        verified: decisions?.["av1-verified"] ?? (quality.states.verified ?? 0),
        preserved: decisions?.retained ?? (quality.states.preserved ?? 0),
        optimalRetain: decisions?.retained ?? (quality.states.preserved ?? 0),
        existingAv1: decisions?.["av1-present"] ?? (quality.states["av1-existing"] ?? 0),
        safeNoAction: (decisions?.retained ?? quality.states.preserved ?? 0)
          + (decisions?.["av1-present"] ?? quality.states["av1-existing"] ?? 0)
          + (decisions?.["source-upgrade-optional"] ?? 0),
        failed: quality.states["qc-failed"] ?? 0,
        total: quality.total,
      } : null,
    };
  };

  const removeResolvedTdarrProblems = <T extends object>(runtime: T): T & { problems?: TdarrProblem[] } => {
    const current = runtime as T & { problems?: TdarrProblem[] };
    if (!current.problems?.length || !deps.tdarr) return current;
    const normalizePath = (value: string) => value.replaceAll("\\", "/").toLocaleLowerCase();
    // Only path and time of resolved handoffs matter here; the full read model with
    // artwork and later-outcome subqueries cost most of this route's time.
    const resolved = deps.tdarr.queueService.listRecentResolved?.(500)
      ?? deps.tdarr.queueService.list(500).filter((item) => item.terminalOutcome === "retained" || item.terminalOutcome === "completed");
    const problems = current.problems.filter((problem) => {
      const problemPath = normalizePath(problem.file);
      const problemAt = Date.parse(problem.completedAt ?? problem.startedAt);
      return !resolved.some((item) => {
        if (normalizePath(item.sourcePath) !== problemPath && normalizePath(item.tdarrPath) !== problemPath) return false;
        const resolvedAt = Date.parse(item.lastCheckedAt ?? item.submittedAt);
        return Number.isFinite(resolvedAt) && (!Number.isFinite(problemAt) || resolvedAt >= problemAt);
      });
    });
    return { ...runtime, problems };
  };

  router.get("/", (_req, res) => {
    const startedAt = performance.now();
    const backups = deps.backupService.list();
    const backupsAt = performance.now();
    const payload = {
      backups,
      decisions: deps.repository.listDecisions(),
      notifications: deps.repository.listNotifications(NOTIFICATION_HISTORY_LIMIT),
      notificationRules: deps.repository.getNotificationRules(),
      security: deps.securityPosture,
      sync: { running: deps.syncRunning(), runs: deps.repository.listSyncRuns() },
      trends: deps.repository.listSnapshots(),
      integrations: {
        conversion: {
          configured: Boolean(deps.tdarr || deps.conversionWebhookUrl),
          mode: deps.tdarr ? "tdarr" : deps.conversionWebhookUrl ? "webhook" : "none",
        },
        tdarr: { configured: Boolean(deps.tdarr), automation: deps.tdarr?.automation?.getState() ?? null },
        sourceAutopilot: deps.sourceAutopilot?.getState() ?? null,
        audit: deps.repository.listIntegrationAudit(),
      },
      sourceInstances: deps.sourceInstances ?? [
        { id: "sonarr-default", kind: "sonarr", label: "Sonarr", enabled: true },
        { id: "radarr-default", kind: "radarr", label: "Radarr", enabled: true },
      ],
    };
    const projectedAt = performance.now();
    res.setHeader("Server-Timing", `backups;dur=${(backupsAt - startedAt).toFixed(1)}, operations;dur=${(projectedAt - backupsAt).toFixed(1)}`);
    res.json(payload);
  });

  router.get("/status", (_req, res) => {
    res.json({
      sync: {
        running: deps.syncRunning(),
        runs: deps.repository.listSyncRuns(),
      },
    });
  });

  router.get("/integrations", (_req, res) => {
    if (!deps.integrations) { res.status(404).json({ error: "Integratiestatus is niet beschikbaar" }); return; }
    res.set("Cache-Control", "no-store").json({ integrations: deps.integrations.list() });
  });

  // Explicit, read-only connection test of one integration (CSRF-protected POST).
  router.post("/integrations/:id/test", async (req, res) => {
    if (!deps.integrations) { res.status(404).json({ error: "Integratiestatus is niet beschikbaar" }); return; }
    const id = String(req.params.id ?? "");
    if (!/^[a-z0-9-]{1,80}$/.test(id)) { res.status(400).json({ error: "Ongeldige integratie" }); return; }
    try {
      const card = await deps.integrations.test(id);
      if (!card) { res.status(404).json({ error: "Onbekende integratie" }); return; }
      res.json(card);
    } catch (error) {
      if (error instanceof Error && error.name === "IntegrationTestThrottledError") { res.status(429).json({ error: error.message }); return; }
      throw error;
    }
  });

  router.get("/tdarr", async (_req, res) => {
    if (!deps.tdarr) {
      res.json({ configured: false, reachable: false, queue: [], error: "Tdarr is not configured" });
      return;
    }
    const startedAt = performance.now();
    let connectionDuration = 0;
    let runtimeDuration = 0;
    let pauseDuration = 0;
    // Both reads are independent. In particular, a cold connection check must
    // not delay starting the live worker/telemetry read by a full upstream RTT.
    const connectionRead = getTdarrConnection().then(value => { connectionDuration = performance.now() - startedAt; return value; });
    const runtimeRead = deps.tdarr.client.getRuntime
      ? deps.tdarr.client.getRuntime().catch(() => null).finally(() => { runtimeDuration = performance.now() - startedAt; })
      : Promise.resolve(null);
    const globalPauseReadStartedAt = performance.now();
    const pauseRead = getGlobalPauseSnapshot().finally(() => { pauseDuration = performance.now() - globalPauseReadStartedAt; });
    const [connection, observedRuntime, globalPause] = await Promise.all([connectionRead, runtimeRead, pauseRead]);
    const freshRuntime = observedRuntime !== null;
    const runtime = observedRuntime ?? { nodes: connection?.nodes ?? [], gpu: connection?.gpu ?? { configured: false, available: false, updatedAt: null, devices: [], error: "Realtime telemetrie is tijdelijk niet beschikbaar" } };
    const runtimeAt = performance.now();
    await deps.prepareQualitySummary?.();
    const checkedAt = new Date().toISOString();
    if (freshRuntime) deps.processingHistory?.record({ sampledAt: checkedAt, nodes: runtime.nodes ?? [], gpu: runtime.gpu ?? null });
    const history = deps.processingHistory?.snapshot();
    const activityWarnings = activityMonitor.observe({sampledAt:checkedAt,available:freshRuntime && connection?.reachable === true,nodes:runtime.nodes ?? []});
    const automation = deps.tdarr.automation?.getState() ?? null;
    // Shown as the "Array" admission condition (Overzicht, Verwerking); one tiny read per request.
    // The gate itself lives in the automation service and the handoff route.
    const arrayState = deps.tdarr.arrayState?.();
    const payload = { ...connection, ...removeResolvedTdarrProblems(runtime), checkedAt, activityWarnings, globalPause, automation, ...getOperationalContext(automation), ...(arrayState ? { arrayState } : {}), ...(history ? { history } : {}) };
    const projectedAt = performance.now();
    res.setHeader("Server-Timing", `connection;dur=${connectionDuration.toFixed(1)}, runtime;dur=${runtimeDuration.toFixed(1)}, global-pause;dur=${pauseDuration.toFixed(1)}, operations;dur=${(projectedAt - runtimeAt).toFixed(1)}`);
    res.set("Cache-Control", "no-store").json(payload);
  });

  router.patch("/tdarr/nodes/:nodeId", async (req, res) => {
    if (!deps.tdarr?.client.setNodePaused) { res.status(409).json({ error: "Tdarr-nodebediening is niet beschikbaar" }); return; }
    const parsed = nodePauseSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Geef expliciet aan of de node gepauzeerd moet zijn" }); return; }
    const nodeId = req.params.nodeId;
    if (!nodeId || nodeId.length > 128) { res.status(400).json({ error: "Ongeldige Tdarr-node" }); return; }
    try {
      const result = await deps.tdarr.client.setNodePaused(nodeId, parsed.data.paused);
      if (!result) { res.status(404).json({ error: "Tdarr-node niet gevonden" }); return; }
      connectionCache = null;
      if (result.changed) deps.repository.addIntegrationAudit({ integration: "tdarr", action: parsed.data.paused ? "pause-node" : "resume-node", itemCount: 0, status: "submitted", createdAt: new Date().toISOString(), detail: nodeId });
      res.json(result);
    } catch {
      deps.repository.addIntegrationAudit({ integration: "tdarr", action: parsed.data.paused ? "pause-node" : "resume-node", itemCount: 0, status: "failed", createdAt: new Date().toISOString(), detail: nodeId });
      res.status(502).json({ error: "Tdarr kon de nodestatus niet bevestigen; vernieuw de status voordat je opnieuw probeert" });
    }
  });

  router.get("/tdarr/automation/candidates", async (_req, res) => {
    if (!deps.tdarr?.automation) { res.status(409).json({ error: "Tdarr-automatisering is niet beschikbaar" }); return; }
    try { res.json(await deps.tdarr.automation.getCandidatePreview()); }
    catch { res.status(503).json({ error: "Actuele kandidaten konden niet worden opgehaald. Vernieuw de kwaliteitswerkvoorraad en probeer opnieuw." }); }
  });

  router.patch("/tdarr/automation", async (req, res) => {
    if (!deps.tdarr?.automation) { res.status(409).json({ error: "Tdarr-automatisering is niet beschikbaar" }); return; }
    const parsed = automationSettingsSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Ongeldige automatische verwerkingsinstellingen", issues: parsed.error.issues }); return; }
    res.json(await deps.tdarr.automation.updateSettings(parsed.data));
  });

  router.post("/tdarr/automation/start", async (req, res) => {
    if (!deps.tdarr?.automation) { res.status(409).json({ error: "Tdarr-automatisering is niet beschikbaar" }); return; }
    if (!startAutomationSchema.safeParse(req.body).success) { res.status(400).json({ error: "Bevestig het starten van echte omzettingen" }); return; }
    try {
      const state = await deps.tdarr.automation.startConservatively();
      if (!state.enabled) throw new Error("De automatische aanvoer is tijdens de startcontrole gestopt.");
      deps.repository.addIntegrationAudit({ integration: "tdarr-auto", action: "start", itemCount: state.lastSubmitted, status: "submitted", createdAt: new Date().toISOString(), detail: state.lastSubmitted > 0 ? "Automatische aanvoer ingeschakeld; bestand aangeboden." : `Automatische aanvoer ingeschakeld; wacht op toelating. ${state.lastError ?? "Geen direct beschikbare kandidaat of vrije plaats."}` });
      res.json(state);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Omzettingen konden niet veilig worden gestart";
      deps.repository.addIntegrationAudit({ integration: "tdarr-auto", action: "start", itemCount: 0, status: "failed", createdAt: new Date().toISOString(), detail });
      res.status(409).json({ error: detail });
    }
  });

  router.get("/tdarr/quality-retries", (_req, res) => {
    const retries = deps.tdarr?.qualityRetries;
    if (!retries) { res.status(409).json({ error: "Kwaliteitspogingen zijn niet beschikbaar" }); return; }
    const automation = deps.tdarr?.automation?.getState();
    res.set("Cache-Control", "no-store").json({ settings: retries.settings(), attempts: retries.list(), recoveries: retries.recoveries(), recoverySummary: retries.recoverySummary(), recoveryProgress: deps.tdarr?.recoveryProgress?.summary() ?? null, paused: !automation?.enabled || !automation.maintenanceActive });
  });

  // Second passes (GPU measurement, SVT-AV1 on the CPU) for deliberately kept sources.
  router.get("/tdarr/encoder-passes", (_req, res) => {
    const passes = deps.tdarr?.encoderPasses;
    if (!passes) { res.status(409).json({ error: "Tweede passes zijn niet beschikbaar" }); return; }
    res.set("Cache-Control", "no-store").json(passes.summary());
  });
  router.patch("/tdarr/encoder-passes", (req, res) => {
    const passes = deps.tdarr?.encoderPasses;
    if (!passes) { res.status(409).json({ error: "Tweede passes zijn niet beschikbaar" }); return; }
    const parsed = z.object({ enabled: z.boolean(), maxGpuPercent: z.number().int().min(100).max(200),
      nightStartHour: z.number().int().min(0).max(23), nightEndHour: z.number().int().min(0).max(23) }).strict().safeParse(req.body);
    if (!parsed.success || parsed.data.nightStartHour === parsed.data.nightEndHour) { res.status(400).json({ error: "Kies een geldige grens en een nachtvenster met verschillende begin- en einduren" }); return; }
    const updated = passes.saveSettings(parsed.data);
    deps.repository.addIntegrationAudit({ integration: "tdarr-encoder-pass", action: "settings", itemCount: 0, status: "submitted", createdAt: new Date().toISOString(), detail: JSON.stringify(updated) });
    res.json(passes.summary());
  });

  router.post("/tdarr/encoder-passes/requeue", (req, res) => {
    const passes = deps.tdarr?.encoderPasses;
    if (!passes) { res.status(409).json({ error: "Tweede passes zijn niet beschikbaar" }); return; }
    const parsed = z.object({ confirm: z.literal("REQUEUE"), ids: z.array(z.string().regex(/^pass:[0-9a-f-]{36}$/)).min(1).max(50) }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Bevestig het opnieuw aanbieden van één tot vijftig passes met REQUEUE" }); return; }
    const results = passes.requeueInterrupted(parsed.data.ids);
    deps.repository.addIntegrationAudit({ integration: "tdarr-encoder-pass", action: "requeue-interrupted", itemCount: results.filter(item => item.requeued).length,
      status: "submitted", createdAt: new Date().toISOString(), detail: JSON.stringify(results) });
    res.json({ results });
  });

  registerTdarrRecoveryRoutes(router, deps, logger);

  router.get("/source-upgrades", (_req, res) => {
    deps.repository.reconcileSourceUpgradeRequests?.(new Date().toISOString());
    res.json({ requests: deps.repository.listSourceUpgradeRequests?.(100) ?? [] });
  });

  router.get("/source-autopilot", (_req, res) => {
    if (!deps.sourceAutopilot) { res.status(409).json({ error: "Bronautopilot is niet beschikbaar" }); return; }
    res.json(deps.sourceAutopilot.getState());
  });

  router.patch("/source-autopilot", (req, res) => {
    if (!deps.sourceAutopilot) { res.status(409).json({ error: "Bronautopilot is niet beschikbaar" }); return; }
    const parsed = sourceAutopilotSettingsSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Ongeldige bronautopilotinstellingen", issues: parsed.error.issues }); return; }
    res.json(deps.sourceAutopilot.updateSettings(parsed.data));
  });

  router.post("/source-upgrades", async (req, res) => {
    const parsed = sourceUpgradeSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Bevestig de bronzoekopdracht expliciet" }); return; }
    if (!deps.resolveQualityReportItem || !deps.searchSourceMedia || !deps.repository.createSourceUpgradeRequest || !deps.repository.updateSourceUpgradeRequest) { res.status(409).json({ error: "Bronvervanging is niet geconfigureerd" }); return; }
    const qualityItem = deps.resolveQualityReportItem(parsed.data.reportItemId);
    const media = qualityItem?.mediaId == null ? null : deps.getMediaItems({ ids: [qualityItem.mediaId] })[0] ?? null;
    if (!qualityItem || !media) { res.status(404).json({ error: "Dit kwaliteitsitem is niet meer aan de bibliotheek gekoppeld" }); return; }
    if (qualityItem.decisionCode !== "replace-source" && qualityItem.decisionCode !== "source-upgrade-optional" && qualityItem.sourceDispositionCode !== "upgrade-optional" && qualityItem.workflowState !== "source-review" && qualityItem.workflowState !== "exception") { res.status(409).json({ error: "Alleen een bevestigde bronupgrade kan naar Sonarr of Radarr worden gestuurd" }); return; }
    if ((media.source !== "sonarr" && media.source !== "radarr") || !media.externalMediaId) { res.status(409).json({ error: "De bronidentiteit is onvolledig" }); return; }
    const requestedAt = new Date().toISOString();
    // A search past the cooldown without a new source is over and no longer stands in the way.
    deps.repository.reconcileSourceUpgradeRequests?.(requestedAt);
    const existing = deps.repository.listSourceUpgradeRequests?.(500).find((item) => item.mediaId === media.id && (item.status === "requested" || item.status === "searching"));
    if (existing) { res.json({ ...existing, duplicate: true }); return; }
    const request = deps.repository.createSourceUpgradeRequest({ mediaId: media.id, source: media.source, instanceId: media.instanceId ?? "default", externalMediaId: media.externalMediaId, title: media.title, baselinePath: media.path, baselineSizeBytes: media.sizeBytes ?? null, baselineImportedAt: media.lastImportedAt ?? null, requestedAt, detail: qualityItem.recommendation });
    try {
      const command = await deps.searchSourceMedia(media.source, media.externalMediaId, media.instanceId ?? "default");
      deps.repository.updateSourceUpgradeRequest(request.id, "searching", command.commandId == null ? "Zoekopdracht aanvaard" : `Arr-opdracht ${command.commandId} gestart`);
      res.status(202).json({ ...request, status: "searching", detail: command.commandId == null ? "Zoekopdracht aanvaard" : `Arr-opdracht ${command.commandId} gestart` });
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Bronzoekopdracht is mislukt";
      deps.repository.updateSourceUpgradeRequest(request.id, "failed", detail);
      res.status(502).json({ error: detail, requestId: request.id });
    }
  });

  function verifiedCompletion(req: Request, res: Response, mode: "preview" | "apply") {
    const reconcile = deps.tdarr?.queueService.reconcileVerifiedCompletion;
    if (!reconcile) { res.status(409).json({ error: "Tdarr is niet geconfigureerd" }); return; }
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: "Een geldige overdracht is vereist" }); return; }
    const outcome = reconcile(id.data, mode);
    if (outcome.result === "not-found") { res.status(404).json({ error: "Overdracht niet gevonden" }); return; }
    if (mode === "apply" && outcome.result === "applied") {
      deps.repository.addIntegrationAudit({ integration: "tdarr", action: "reconcile-verified-completion", itemCount: 1, status: "submitted", createdAt: new Date().toISOString(),
        detail: `Overdracht ${outcome.id} afgerond op kwaliteitsrapport ${outcome.reporterRunId} (${outcome.route}); vorige status: ${outcome.before.tdarrStatus ?? "onbekend"}` });
    }
    res.status(mode === "apply" && outcome.result === "ineligible" ? 409 : 200).json(outcome);
  }

  router.get("/tdarr/queue/verified-completion-candidates", (_req, res) => {
    const list = deps.tdarr?.queueService.listVerifiedCompletionCandidates;
    if (!list) { res.status(409).json({ error: "Tdarr is niet geconfigureerd" }); return; }
    res.json(list());
  });
  router.get("/tdarr/queue/:id/verified-completion", (req, res) => verifiedCompletion(req, res, "preview"));
  router.post("/tdarr/queue/:id/verified-completion", (req, res) => {
    if (!verifiedCompletionSchema.safeParse(req.body).success) { res.status(400).json({ error: "Bevestig de afronding expliciet met CONFIRM_VERIFIED_COMPLETION" }); return; }
    verifiedCompletion(req, res, "apply");
  });

  router.post("/tdarr/refresh", async (_req, res) => {
    if (!deps.tdarr) { res.status(409).json({ error: "Tdarr is not configured" }); return; }
    const [result, connection, runtime] = await Promise.all([deps.tdarr.queueService.refreshActive(), getTdarrConnection(true), deps.tdarr.client.getRuntime?.() ?? Promise.resolve({ nodes: [], gpu: undefined })]);
    const automation = deps.tdarr.automation?.getState() ?? null;
    res.json({ ...connection, ...removeResolvedTdarrProblems(runtime), ...result, automation, ...getOperationalContext(automation) });
  });

  router.post("/sync", (_req, res) => {
    if (!deps.queueManualSync()) {
      res.status(409).json({ error: "A synchronization is already queued or running" });
      return;
    }
    res.status(202).json({ accepted: true });
  });

  router.post("/backups", async (_req, res, next) => {
    try { res.status(201).json(await deps.backupService.create()); } catch (error) { next(error); }
  });

  router.get("/backups/:name/download", (req, res) => {
    const path = deps.backupService.resolve(req.params.name);
    if (!path) { res.status(404).json({ error: "Backup not found" }); return; }
    res.download(path);
  });

  router.post("/restore", (req, res) => {
    const parsed = restoreSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Explicit RESTORE confirmation is required" }); return; }
    try {
      deps.backupService.scheduleRestore(parsed.data.name);
      res.once("finish", () => {
        try {
          deps.restartProcess?.();
        } catch (error) {
          const message = error instanceof Error ? error.message : "Unknown restart error";
          console.error(`Restore restart request failed: ${message}`);
        }
      });
      res.status(202).json({ accepted: true, restartRequired: true });
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "Restore could not be staged" });
    }
  });

  router.get("/decisions/:mediaId", (req, res) => {
    const mediaId = z.coerce.number().int().positive().safeParse(req.params.mediaId);
    if (!mediaId.success) { res.status(400).json({ error: "Invalid media id" }); return; }
    res.json({
      decision: deps.repository.getDecision(mediaId.data) ?? null,
      conversionConfigured: Boolean(deps.tdarr || deps.conversionWebhookUrl),
      conversionIntegration: deps.tdarr ? "tdarr" : deps.conversionWebhookUrl ? "webhook" : "none",
      conversionEligibility: deps.getConversionEligibility(mediaId.data),
    });
  });

  router.put("/decisions/:mediaId", (req, res) => {
    const mediaId = z.coerce.number().int().positive().safeParse(req.params.mediaId);
    const body = decisionSchema.safeParse(req.body);
    if (!mediaId.success || !body.success) { res.status(400).json({ error: "Invalid queue decision" }); return; }
    deps.repository.saveDecision(mediaId.data, body.data.disposition, body.data.note ?? null, new Date().toISOString());
    res.status(204).send();
  });

  router.delete("/decisions/:mediaId", (req, res) => {
    const mediaId = z.coerce.number().int().positive().safeParse(req.params.mediaId);
    if (!mediaId.success) { res.status(400).json({ error: "Invalid media id" }); return; }
    deps.repository.removeDecision(mediaId.data);
    res.status(204).send();
  });

  router.post("/notifications/:id/acknowledge", (req, res) => {
    const id = z.coerce.number().int().positive().safeParse(req.params.id);
    if (!id.success) { res.status(400).json({ error: "Invalid notification id" }); return; }
    deps.repository.acknowledgeNotification(id.data, new Date().toISOString());
    res.status(204).send();
  });

  router.put("/notification-rules", (req, res) => {
    const parsed = notificationRuleSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Invalid notification rules" }); return; }
    deps.repository.saveNotificationRules({ ...parsed.data, updatedAt: new Date().toISOString() });
    res.status(204).send();
  });

  registerConversionRoutes(router, deps);

  return router;
}
