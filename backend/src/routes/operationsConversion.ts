import { createHash, randomUUID } from "node:crypto";
import type { Router } from "express";
import { z } from "zod";

import { recoveredDeliveryDetail } from "../domain/dutchCount";
import { normalizeMediaPath } from "../domain/pathMappings";
import { TdarrQueueHandoffError, type TdarrQueueTarget } from "../integrations/tdarrClient";
import type { ReconciledConversionBatchStatus } from "../repositories/operationsRepository";
import { arrayAdmissionBlocker } from "../services/unraidArrayState";
import type { OperationsRouteDeps } from "./operationsDeps";

type ConversionRouteDeps = Pick<
  OperationsRouteDeps,
  "conversionWebhookUrl" | "fetchImpl" | "getConversionEligibility" | "getMediaItems" | "tdarr"
> & {
  repository: Pick<
    OperationsRouteDeps["repository"],
    | "addIntegrationAudit"
    | "claimConversionBatch"
    | "findConversionBatch"
    | "finishConversionBatchAttempt"
    | "getOrCreateConversionBatch"
    | "reconcileConversionBatch"
  > & Pick<OperationsRouteDeps["repository"], "getUnresolvedConversionTargets">;
};

const previewSchema = z.object({
  mediaIds: z.array(z.number().int().positive()).min(1).max(50),
});
const handoffSchema = z.object({
  batchId: z.string().uuid(),
  confirm: z.literal("SUBMIT"),
});
const reconciliationSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("DELIVERED"),
    confirm: z.literal("CONFIRM_DELIVERED"),
  }).strict(),
  z.object({
    outcome: z.literal("NOT_DELIVERED"),
    confirm: z.literal("CONFIRM_NOT_DELIVERED"),
  }).strict(),
]);
const conversionPayloadSchema = z.object({
  batchId: z.string().uuid(),
  idempotencyKey: z.string().min(1),
  requestedAt: z.string().min(1),
  items: z.array(z.object({
    id: z.number().int().positive(),
    title: z.string(),
    path: z.string(),
    source: z.string(),
    codec: z.string(),
    sourceSizeBytes: z.number().int().nonnegative().nullable().optional(),
    sourceImportedAt: z.string().nullable().optional(),
    tdarrPath: z.string().optional(),
    tdarrLibraryId: z.string().optional(),
    tdarrLibraryName: z.string().optional(),
    tdarrIndexed: z.boolean().optional(),
    tdarrDecision: z.string().nullable().optional(),
  })).min(1),
});

type ConversionCandidate = ReturnType<ConversionRouteDeps["getMediaItems"]>[number];

function createConversionPayloadJson(
  batchId: string,
  requestedAt: string,
  items: ConversionCandidate[],
  tdarrTargets: TdarrQueueTarget[] = [],
): string {
  const idempotencyKey = `conversion-batch:${batchId}`;
  const targetsById = new Map(tdarrTargets.map((target) => [target.id, target]));
  return JSON.stringify({
    batchId,
    idempotencyKey,
    requestedAt,
    items: [...items]
      .sort((left, right) => left.id - right.id)
      .map(({ id, title, path, source, codecNormalized, sizeBytes, lastImportedAt }) => {
        const target = targetsById.get(id);
        return {
          id,
          title,
          path,
          source,
          codec: codecNormalized,
          sourceSizeBytes: sizeBytes ?? null,
          sourceImportedAt: lastImportedAt ?? null,
          ...(target ? {
            tdarrPath: target.tdarrPath,
            tdarrLibraryId: target.libraryId,
            tdarrLibraryName: target.libraryName,
            tdarrIndexed: target.indexed,
            tdarrDecision: target.tdarrDecision,
          } : {}),
        };
      }),
  });
}

function toTdarrCandidates(items: ConversionCandidate[]) {
  return items.map(({ id, title, path }) => ({ id, title, path }));
}

function targetsMatchSnapshot(targets: TdarrQueueTarget[], snapshot: z.infer<typeof conversionPayloadSchema>): boolean {
  const current = targets.map((target) => ({
    id: target.id,
    tdarrPath: target.tdarrPath,
    tdarrLibraryId: target.libraryId,
  })).sort((left, right) => left.id - right.id);
  const persisted = snapshot.items.map((item) => ({
    id: item.id,
    tdarrPath: item.tdarrPath,
    tdarrLibraryId: item.tdarrLibraryId,
  })).sort((left, right) => left.id - right.id);
  return JSON.stringify(current) === JSON.stringify(persisted);
}

function createConversionSelectionHash(items: ConversionCandidate[], tdarrTargets: TdarrQueueTarget[] = []): string {
  const targetsById = new Map(tdarrTargets.map((target) => [target.id, target]));
  const selectionSnapshot = [...items]
    .sort((left, right) => left.id - right.id)
    .map(({ id, source, instanceId, externalMediaId, path, codecNormalized, sizeBytes, lastImportedAt }) => ({
      id,
      source,
      instanceId: instanceId ?? "default",
      externalMediaId: externalMediaId ?? String(id),
      path,
      codec: codecNormalized,
      sizeBytes: sizeBytes ?? null,
      lastImportedAt: lastImportedAt ?? null,
      ...(targetsById.has(id) ? {
        integration: "tdarr",
        tdarrPath: targetsById.get(id)!.tdarrPath,
        tdarrLibraryId: targetsById.get(id)!.libraryId,
      } : {}),
    }));
  return createHash("sha256").update(JSON.stringify(selectionSnapshot)).digest("hex");
}

export function registerConversionRoutes(router: Router, deps: ConversionRouteDeps): void {
  router.post("/conversion-preview", async (req, res) => {
    const parsed = previewSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Valid media ids are required" }); return; }
    const requested = new Set(parsed.data.mediaIds);
    const selected = deps.getMediaItems({ ids: parsed.data.mediaIds })
      .filter((item) => requested.has(item.id));
    const blocked = selected
      .map((item) => ({ id: item.id, ...deps.getConversionEligibility(item.id) }))
      .filter((item) => !item.eligible);
    const missing = parsed.data.mediaIds.filter((id) => !selected.some((item) => item.id === id));
    if (blocked.length > 0 || missing.length > 0) {
      res.status(409).json({
        error: "Every selected file needs a passed source assessment before conversion preview.",
        blocked,
        missing,
      });
      return;
    }
    const items = selected
      .filter((item) => item.status === "non-av1")
      .sort((left, right) => left.id - right.id);
    if (items.length === 0) { res.status(400).json({ error: "Er zijn geen door de kwaliteitscontrole goedgekeurde niet-AV1-bestanden geselecteerd" }); return; }
    const ids = items.map((item) => item.id).sort((a, b) => a - b);
    const candidateBatchId = randomUUID();
    const createdAt = new Date().toISOString();
    let tdarrTargets: TdarrQueueTarget[] = [];
    if (deps.tdarr) {
      try {
        tdarrTargets = await deps.tdarr.client.preflight(toTdarrCandidates(items));
      } catch (error) {
        res.status(409).json({
          error: error instanceof Error ? error.message : "Tdarr preflight failed",
          blocked: ids,
        });
        return;
      }
    }
    const selectionHash = createConversionSelectionHash(items, tdarrTargets);
    const batch = deps.repository.getOrCreateConversionBatch({
      batchId: candidateBatchId,
      selectionHash,
      mediaIds: ids,
      status: "previewed",
      createdAt,
      payloadJson: createConversionPayloadJson(candidateBatchId, createdAt, items, tdarrTargets),
    });
    deps.repository.addIntegrationAudit({ integration: deps.tdarr ? "tdarr" : "conversion-webhook", action: "preview", itemCount: ids.length, status: "previewed", createdAt });
    const persistedPayload = batch.payloadJson
      ? conversionPayloadSchema.parse(JSON.parse(batch.payloadJson))
      : null;
    const previewItems = persistedPayload?.items
      .map(({ id, title, source, codec, tdarrPath, tdarrLibraryId, tdarrLibraryName, tdarrIndexed, tdarrDecision }) => ({ id, title, source, codec, tdarrPath, tdarrLibraryId, tdarrLibraryName, tdarrIndexed, tdarrDecision }))
      ?? items.map(({ id, title, source, codecNormalized }) => ({ id, title, source, codec: codecNormalized }));
    res.json({ batchId: batch.batchId, items: previewItems, status: batch.status });
  });

  router.post("/conversion-handoff", async (req, res) => {
    const parsed = handoffSchema.safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: "Explicit SUBMIT confirmation and a valid preview batch are required" }); return; }
    if (!deps.tdarr && !deps.conversionWebhookUrl) { res.status(409).json({ error: "No conversion integration is configured" }); return; }
    const previewBatch = deps.repository.findConversionBatch(parsed.data.batchId);
    if (!previewBatch) { res.status(404).json({ error: "Conversion preview batch not found" }); return; }
    if (previewBatch.status === "submitted") {
      res.json({ submitted: JSON.parse(previewBatch.mediaIdsJson).length, batchId: previewBatch.batchId, duplicate: true });
      return;
    }
    if (previewBatch.status === "submitting" || previewBatch.status === "indeterminate") {
      res.status(409).json({
        error: previewBatch.status === "submitting"
          ? "Conversion handoff is already in progress"
          : "Conversion handoff delivery is indeterminate; verify the downstream queue before retrying",
        batchId: previewBatch.batchId,
        status: previewBatch.status,
      });
      return;
    }

    // Admission gate (2026-11-20): no new conversion while an Unraid data disk is down.
    const arrayBlocker = arrayAdmissionBlocker(deps.tdarr?.arrayState?.());
    if (arrayBlocker) {
      res.status(409).json({ error: arrayBlocker, batchId: previewBatch.batchId, status: previewBatch.status });
      return;
    }

    const requestedIds = JSON.parse(previewBatch.mediaIdsJson) as number[];
    const requested = new Set(requestedIds);
    const items = deps.getMediaItems({ ids: requestedIds })
      .filter((item) => requested.has(item.id) && item.status === "non-av1")
      .sort((left, right) => left.id - right.id);
    const blocked = items
      .map((item) => ({ id: item.id, ...deps.getConversionEligibility(item.id) }))
      .filter((item) => !item.eligible);
    if (blocked.length > 0 || items.length !== requestedIds.length) {
      res.status(409).json({
        error: "Conversion eligibility changed; review the source evidence and create a new preview.",
        batchId: previewBatch.batchId,
        blocked,
        status: previewBatch.status,
      });
      return;
    }
    const createdAt = new Date().toISOString();
    let tdarrTargets: TdarrQueueTarget[] = [];
    if (deps.tdarr) {
      try {
        tdarrTargets = await deps.tdarr.client.preflight(toTdarrCandidates(items));
      } catch (error) {
        res.status(409).json({
          error: error instanceof Error ? error.message : "Tdarr preflight failed",
          batchId: previewBatch.batchId,
          status: previewBatch.status,
        });
        return;
      }
    }
    const candidatePayloadJson = createConversionPayloadJson(previewBatch.batchId, createdAt, items, tdarrTargets);
    const snapshotPayload = previewBatch.payloadJson
      ? conversionPayloadSchema.parse(JSON.parse(previewBatch.payloadJson))
      : conversionPayloadSchema.parse(JSON.parse(candidatePayloadJson));
    const currentIds = items.map((item) => item.id);
    const snapshotIds = snapshotPayload.items.map((item) => item.id).sort((left, right) => left - right);
    const currentSelectionHash = createConversionSelectionHash(items, tdarrTargets);
    if (
      JSON.stringify(currentIds) !== JSON.stringify(snapshotIds)
      || currentSelectionHash !== previewBatch.selectionHash
      || (deps.tdarr ? !targetsMatchSnapshot(tdarrTargets, snapshotPayload) : false)
    ) {
      res.status(409).json({
        error: "Conversion preview is stale; create a new preview before submitting",
        batchId: previewBatch.batchId,
        status: previewBatch.status,
      });
      return;
    }

    // Preflight awaited Tdarr; a disk that dropped meanwhile must not authorize this claim.
    const lateArrayBlocker = arrayAdmissionBlocker(deps.tdarr?.arrayState?.());
    if (lateArrayBlocker) {
      res.status(409).json({ error: lateArrayBlocker, batchId: previewBatch.batchId, status: previewBatch.status });
      return;
    }
    // The automation's own gates hold for a manual handoff too (2026-12-24): a source whose
    // earlier handoff is still uncertain (also one the automation is submitting right now) stays
    // quarantined, and the storage floor and Tdarr's global pause refuse it just the same.
    const normalize = (path: string) => normalizeMediaPath(path).toLowerCase();
    let unresolved;
    try {
      unresolved = deps.repository.getUnresolvedConversionTargets?.()
        ?? { mediaIds: new Set<number>(), sourcePaths: new Set<string>(), tdarrPaths: new Set<string>() };
    } catch {
      res.status(409).json({
        error: "Een eerdere onzekere overdracht heeft geen leesbaar doelbewijs; controleer die overdracht in Verwerking voor een nieuwe indiening.",
        batchId: previewBatch.batchId,
        status: previewBatch.status,
      });
      return;
    }
    const uncertain = items.filter((item) => unresolved.mediaIds.has(item.id) || unresolved.sourcePaths.has(normalize(item.path)))
      .concat(items.filter((item) => tdarrTargets.some((target) => target.id === item.id && unresolved.tdarrPaths.has(normalize(target.tdarrPath)))));
    if (uncertain.length > 0) {
      const count = new Set(uncertain.map((item) => item.id)).size;
      res.status(409).json({
        error: `${count === 1 ? "1 bron wacht" : `${count} bronnen wachten`} op controle van een onzekere overdracht; maak een nieuw voorstel zonder ${count === 1 ? "die bron" : "die bronnen"}.`,
        batchId: previewBatch.batchId,
        status: previewBatch.status,
      });
      return;
    }
    const admissionBlocker = await deps.tdarr?.automation?.manualAdmissionBlocker?.(items);
    if (admissionBlocker) {
      res.status(409).json({ error: admissionBlocker, batchId: previewBatch.batchId, status: previewBatch.status });
      return;
    }

    const batch = deps.repository.claimConversionBatch(previewBatch.batchId, createdAt, candidatePayloadJson);
    if (!batch) {
      const currentBatch = deps.repository.findConversionBatch(previewBatch.batchId);
      if (currentBatch?.status === "submitted") {
        res.json({ submitted: JSON.parse(currentBatch.mediaIdsJson).length, batchId: currentBatch.batchId, duplicate: true });
        return;
      }
      res.status(409).json({
        error: currentBatch?.status === "indeterminate"
          ? "Conversion handoff delivery is indeterminate; verify the downstream queue before retrying"
          : "Conversion handoff is already in progress",
        batchId: previewBatch.batchId,
        status: currentBatch?.status ?? "submitting",
      });
      return;
    }

    if (!batch.payloadJson) {
      throw new Error(`Conversion batch has no canonical payload: ${batch.batchId}`);
    }
    const payload = conversionPayloadSchema.parse(JSON.parse(batch.payloadJson));
    const itemCount = payload.items.length;

    try {
      if (deps.tdarr) {
        await deps.tdarr.client.queue(tdarrTargets);
        deps.tdarr.queueService.recordSubmission(
          batch.batchId,
          tdarrTargets,
          new Map(items.map((item) => [item.id, item.sizeBytes ?? null])),
          new Map(items.map((item) => [item.id, item.codecNormalized ?? null])),
          new Map(payload.items.map((item) => [item.id, item.sourceImportedAt ?? null])),
          payload.requestedAt,
        );
      } else {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 15_000);
        try {
          const response = await (deps.fetchImpl ?? fetch)(deps.conversionWebhookUrl!, {
            method: "POST",
            signal: controller.signal,
            headers: {
              "content-type": "application/json",
              "Idempotency-Key": batch.idempotencyKey,
              "X-Media-Codec-Batch-Id": batch.batchId,
            },
            body: batch.payloadJson,
          });
          if (!response.ok) {
            const detail = `Integration returned ${response.status}`;
            deps.repository.finishConversionBatchAttempt(batch.batchId, "failed", new Date().toISOString(), detail);
            deps.repository.addIntegrationAudit({ integration: "conversion-webhook", action: "queue", itemCount, status: "failed", createdAt, detail });
            res.status(502).json({ error: detail });
            return;
          }
        } finally {
          clearTimeout(timeout);
        }
      }
    } catch (error) {
      let recoveryFailure: string | null = null;
      if (deps.tdarr?.queueService.probeDelivery) {
        // A probe or record that fails here must still end in the uncertain state below, never 'submitting'.
        try {
          const probe = await deps.tdarr.queueService.probeDelivery(tdarrTargets);
          const confirmedIds = new Set(probe.confirmed.map((target) => target.id));
          if (probe.confirmed.length > 0) {
            const confirmedPayload = payload.items.filter((item) => confirmedIds.has(item.id));
            deps.tdarr.queueService.recordSubmission(
              batch.batchId,
              probe.confirmed,
              new Map(confirmedPayload.map((item) => [item.id, item.sourceSizeBytes ?? null])),
              new Map(confirmedPayload.map((item) => [item.id, item.codec ?? null])),
              new Map(confirmedPayload.map((item) => [item.id, item.sourceImportedAt ?? null])),
              payload.requestedAt,
            );
          }
          if (probe.confirmed.length === tdarrTargets.length) {
            const detail = recoveredDeliveryDetail(probe.confirmed.length);
            deps.repository.finishConversionBatchAttempt(batch.batchId, "submitted", new Date().toISOString(), detail);
            deps.repository.addIntegrationAudit({ integration: "tdarr", action: "queue", itemCount, status: "submitted", createdAt, detail });
            res.status(202).json({ submitted: itemCount, batchId: batch.batchId, integration: "tdarr", recovered: true });
            return;
          }
        } catch (recoveryError) {
          // Fall through to the uncertain handoff, keeping why the recovery failed in its detail.
          recoveryFailure = recoveryError instanceof Error ? recoveryError.message.slice(0, 200) : "onbekende fout";
        }
      }
      const aborted = error instanceof Error && error.name === "AbortError";
      const definitelyNotSubmitted = deps.tdarr && error instanceof TdarrQueueHandoffError && error.deliveryState === "not-submitted";
      const detail = aborted
        ? "Conversion handoff timed out; downstream acceptance is unknown"
        : definitelyNotSubmitted
          ? `${error.message}; no Tdarr queue mutation was started`
          : `${error instanceof Error ? error.message : "Conversion handoff failed"}; downstream acceptance may be unknown${recoveryFailure ? ` (recovery check failed: ${recoveryFailure})` : ""}`;
      const failureStatus = definitelyNotSubmitted ? "failed" : "indeterminate";
      deps.repository.finishConversionBatchAttempt(batch.batchId, failureStatus, new Date().toISOString(), detail);
      deps.repository.addIntegrationAudit({
        integration: deps.tdarr ? "tdarr" : "conversion-webhook",
        action: "queue",
        itemCount,
        status: "failed",
        createdAt,
        detail: definitelyNotSubmitted ? detail : `[indeterminate] ${detail}`,
      });
      res.status(502).json({
        error: detail,
        batchId: batch.batchId,
        status: failureStatus,
      });
      return;
    }

    deps.repository.finishConversionBatchAttempt(batch.batchId, "submitted", new Date().toISOString());
    deps.repository.addIntegrationAudit({ integration: deps.tdarr ? "tdarr" : "conversion-webhook", action: "queue", itemCount, status: "submitted", createdAt });
    res.status(202).json({ submitted: itemCount, batchId: batch.batchId, integration: deps.tdarr ? "tdarr" : "webhook" });
  });

  router.post("/conversion-handoff/:batchId/reconcile", (req, res) => {
    const batchId = z.string().uuid().safeParse(req.params.batchId);
    const reconciliation = reconciliationSchema.safeParse(req.body);
    if (!batchId.success || !reconciliation.success) {
      res.status(400).json({
        error: "A valid batch and outcome-specific downstream verification are required",
      });
      return;
    }

    const delivered = reconciliation.data.outcome === "DELIVERED";
    const status: ReconciledConversionBatchStatus = delivered ? "submitted" : "failed";
    const detail = delivered
      ? "Operator verified downstream delivery"
      : "Operator verified downstream absence; batch may be retried";
    const reconciledAt = new Date().toISOString();
    const reconciled = deps.repository.reconcileConversionBatch(batchId.data, status, reconciledAt, detail);

    if (!reconciled) {
      const current = deps.repository.findConversionBatch(batchId.data);
      if (!current) {
        res.status(404).json({ error: "Conversion batch not found" });
        return;
      }
      if (current.status === status) {
        res.json({ batchId: current.batchId, status: current.status, reconciled: false, duplicate: true });
        return;
      }
      res.status(409).json({
        error: "Conversion batch is not awaiting reconciliation",
        batchId: current.batchId,
        status: current.status,
      });
      return;
    }

    const itemCount = (JSON.parse(reconciled.mediaIdsJson) as number[]).length;
    let trackingWarning: string | null = null;
    if (delivered && deps.tdarr && reconciled.payloadJson) {
      const payload = conversionPayloadSchema.safeParse(JSON.parse(reconciled.payloadJson));
      if (payload.success) {
        const targets = payload.data.items.flatMap<TdarrQueueTarget>((item) => {
          if (!item.tdarrPath || !item.tdarrLibraryId || !item.tdarrLibraryName) return [];
          return [{
            id: item.id,
            title: item.title,
            path: item.path,
            tdarrPath: item.tdarrPath,
            libraryId: item.tdarrLibraryId,
            libraryName: item.tdarrLibraryName,
            indexed: item.tdarrIndexed ?? true,
            tdarrDecision: item.tdarrDecision ?? null,
          }];
        });
        try {
          deps.tdarr.queueService.recordSubmission(
            reconciled.batchId,
            targets,
            new Map(payload.data.items.map((item) => [item.id, item.sourceSizeBytes ?? null])),
            new Map(payload.data.items.map((item) => [item.id, item.codec ?? null])),
            new Map(payload.data.items.map((item) => [item.id, item.sourceImportedAt ?? null])),
            payload.data.requestedAt,
          );
        } catch (error) {
          trackingWarning = error instanceof Error ? error.message : "Tdarr queue tracking could not be restored";
        }
      }
    }
    deps.repository.addIntegrationAudit({
      integration: deps.tdarr ? "tdarr" : "conversion-webhook",
      action: "reconcile",
      itemCount,
      status,
      createdAt: reconciledAt,
      detail,
    });
    res.json({
      batchId: reconciled.batchId,
      status: reconciled.status,
      reconciled: true,
      ...(trackingWarning ? { trackingWarning } : {}),
    });
  });
}
