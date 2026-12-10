import { performance } from "node:perf_hooks";
import type { TdarrClient } from "../integrations/tdarrClient";
import type { StructuredLogger } from "../logger";
import type { QualityRetryService } from "./qualityRetryService";
import type { ArrayDiskProblem, ArrayState } from "./unraidArrayState";

type SourceCheck = (canonicalPath: string) => Promise<"present" | "missing" | "unknown">;
export type RecoverySourceCheck = SourceCheck & {
  forReview?: () => SourceCheck & { prepare?: (canonicalPaths: readonly string[]) => Promise<void> };
};

type RecoveryReviewInputs = {
  client: Pick<TdarrClient, "getRecoveryFiles">;
  qualityRetries?: Pick<QualityRetryService, "reviewRecovery">;
  sourceExists?: RecoverySourceCheck;
  arrayState?: () => ArrayState;
};

/** File checks the recovery review runs at the same time against the media share. */
export const SOURCE_CHECK_CONCURRENCY = 8;

/** Maps items in order while at most `limit` calls are pending. */
export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await map(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));
  return results;
}

export function createTdarrRecoveryReviewService(
  getTdarr: () => RecoveryReviewInputs | null | undefined,
  logger: StructuredLogger,
) {
  // A file that no longer exists in the media root cannot be retried or settled
  // by a verdict; its stale Tdarr entry can only be removed from Tdarr's index.
  // While an Unraid data disk is down its files vanish from the user share
  // although their folders still list files from other disks, so a file
  // that looks gone may only be offline: "missing" is then never reported.
  async function reviewTdarrErrors() {
    const tdarr = getTdarr();
    const retries = tdarr?.qualityRetries;
    const getFiles = tdarr?.client.getRecoveryFiles;
    if (!retries || !getFiles) return null;
    const startedAt = performance.now();
    let stage: "tdarr" | "classify" | "source-check" = "tdarr";
    try {
      const files = await getFiles();
      const tdarrMs = performance.now() - startedAt;
      stage = "classify";
      const items = retries.reviewRecovery(files);
      const classifyMs = performance.now() - startedAt - tdarrMs;
      stage = "source-check";
      const sourceExists = getTdarr()?.sourceExists;
      // One resolved view of the media roots per review, and a bounded number
      // of file checks at a time: the error queue can hold hundreds of entries.
      const exists = sourceExists ? sourceExists.forReview?.() ?? sourceExists : null;
      const checked = (item: (typeof items)[number]) => item.status !== "requested" && item.sourcePath ? item.sourcePath : null;
      // One listing per folder, all folders first: items arrive sorted by path,
      // so checking file by file would leave the workers waiting on one folder.
      if (exists && "prepare" in exists) await exists.prepare?.(items.map(checked).filter((path): path is string => path !== null));
      const array = getTdarr()?.arrayState?.() ?? null;
      const arrayGuard: { active: boolean; problems: ArrayDiskProblem[] } = array?.known && !array.dataHealthy ? { active: true, problems: array.problems } : { active: false, problems: [] };
      const reviewed = !exists ? items : await mapWithConcurrency(items, SOURCE_CHECK_CONCURRENCY, async (item) => checked(item) && await exists(checked(item)!) === "missing" && !arrayGuard.active
        ? { ...item, status: "missing" as const, reason: "Het bestand bestaat niet meer; alleen de verouderde Tdarr-vermelding blijft over." }
        : item);
      // Where a slow review spends its time: the Tdarr queue read, the database
      // classification or the file checks on the media share.
      logger.write("info", "tdarr.recovery_review.completed", { items: reviewed.length, tdarrMs: Math.round(tdarrMs),
        classifyMs: Math.round(classifyMs), sourceCheckMs: Math.round(performance.now() - startedAt - tdarrMs - classifyMs),
        ...(arrayGuard.active ? { arrayGuard: arrayGuard.problems.map(problem => `${problem.disk}:${problem.status}`).join(",") || "not-started" } : {}) });
      return { items: reviewed, arrayGuard };
    } catch (error) {
      // A failed review is timed too: a read that runs into the Tdarr timeout looks different from one that fails at once.
      logger.write("warn", "tdarr.recovery_review.failed", { stage, durationMs: Math.round(performance.now() - startedAt) });
      throw error;
    }
  }

  // The last completed review is kept so the drawer can show it at once, with
  // its age, while a fresh review runs. It is display only: settling and
  // recovery never use it; they review afresh or check eligibility themselves.
  // Only settling and registering recoveries forget it. Other changes (Tdarr
  // itself, new runs) do not, which is why it is always shown with its age.
  type ReviewResult = NonNullable<Awaited<ReturnType<typeof reviewTdarrErrors>>>;
  type CompletedReview = { items: ReviewResult["items"]; total: number; checkedAt: string; arrayGuard: ReviewResult["arrayGuard"] };
  let lastReview: CompletedReview | null = null;
  let reviewInFlight: Promise<CompletedReview | null> | null = null;
  // Moves when settling or registering recoveries: a review that started
  // earlier is then neither stored nor shared.
  let reviewGeneration = 0;
  const forgetReview = () => { reviewGeneration += 1; lastReview = null; reviewInFlight = null; };
  const freshReview = (): Promise<CompletedReview | null> => {
    if (reviewInFlight) return reviewInFlight;
    const generation = reviewGeneration;
    const checkedAt = new Date().toISOString();
    const running = (async () => {
      const result = await reviewTdarrErrors();
      if (!result) return null;
      const review = { items: result.items, total: result.items.length, checkedAt, arrayGuard: result.arrayGuard };
      if (generation === reviewGeneration) lastReview = review;
      return review;
    })();
    reviewInFlight = running;
    const release = () => { if (reviewInFlight === running) reviewInFlight = null; };
    running.then(release, release);
    return running;
  };

  return { reviewTdarrErrors, freshReview, forgetReview, getLastReview: () => lastReview };
}
