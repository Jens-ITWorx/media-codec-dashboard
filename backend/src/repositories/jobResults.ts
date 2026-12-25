/**
 * One Tdarr job, one result.
 *
 * A handoff to Tdarr creates its own run (`tdarr:<batch>:<media>`), and the Flow's reporter adds a run of its own
 * (`tdarr-flow:…`, `tdarr-preserved:…`, `tdarr-failure:…`); both reach an end state. The reporter's run is the result.
 * The handoff's run counts only when no reporter run belongs to that handoff.
 *
 * A reporter run belongs to the handoff of the same source path during which it was created or finished. The reporter
 * reuses its row when the same source ends the same way again: created during one handoff, finished during a later one.
 * It then belongs to the later handoff and the earlier one keeps its own run, so a file that was processed twice still
 * counts twice.
 *
 * Every lookup goes through the index on the source path, and only for handoff rows, so a count over all runs stays a
 * single scan. The rule never looks beyond one source path: projections kept per path stay valid.
 */

/** The handoff ends when the queue monitor sees Tdarr finish; a report that arrives just after that still belongs to it. */
const REPORT_DELAY_DAYS = 5 / (24 * 60);

const isHandoff = (run: string) => `${run}.external_run_id LIKE 'tdarr:%'`;
// Creation times, and a handoff's submission and end, are this server's own ISO timestamps: those compare as text, which
// is what keeps the usual case cheap. A reporter's completion time may carry an offset and is always compared as instant.
const submittedAt = (handoff: string) => `COALESCE(${handoff}.started_at, ${handoff}.created_at)`;
// The dashboard itself closed these runs, long after the job: their completion time says nothing about which job it was.
const closedHere = (report: string) => `COALESCE(${report}.failure_code, '') IN ('tdarr-run-superseded', 'tdarr-run-abandoned')`;
const beforeEnd = (instant: string, handoff: string) => `julianday(${instant}) <= julianday(${handoff}.completed_at) + ${REPORT_DELAY_DAYS}`;
/** An open handoff has no end yet: everything after its submission is during it. */
const reportedDuring = (report: string, handoff: string) => `(
      (${report}.created_at >= ${submittedAt(handoff)}
        AND (${handoff}.completed_at IS NULL OR ${report}.created_at <= ${handoff}.completed_at OR ${beforeEnd(`${report}.created_at`, handoff)}))
      OR (NOT ${closedHere(report)} AND julianday(${report}.completed_at) >= julianday(${submittedAt(handoff)})
        AND (${handoff}.completed_at IS NULL OR ${beforeEnd(`${report}.completed_at`, handoff)})))`;

/**
 * SQL condition: this run is a handoff whose result is a reporter's run, so it is not a result of its own. A reporter
 * run without an end state is no result yet: it replaces a handoff that is still open, never one that has ended.
 */
export const reportedElsewhereSql = (run: string): string => `(${isHandoff(run)} AND EXISTS (
  SELECT 1 FROM transcode_runs report
  WHERE report.source_path = ${run}.source_path COLLATE NOCASE
    AND NOT ${isHandoff("report")}
    AND (report.state IN ('completed', 'failed') OR ${run}.state IN ('queued', 'processing'))
    AND ${reportedDuring("report", run)}
    AND NOT EXISTS (
      SELECT 1 FROM transcode_runs later
      WHERE later.source_path = ${run}.source_path COLLATE NOCASE
        AND ${isHandoff("later")}
        AND ${submittedAt("later")} > ${submittedAt(run)}
        AND ${reportedDuring("report", "later")}
    )
))`;

/** SQL expression: when the job of this result started. A reporter sends no start time; its handoff's submission is it. */
export const jobStartedAtSql = (run: string): string => `COALESCE(${run}.started_at, (
  SELECT handoff.started_at FROM transcode_runs handoff
  WHERE handoff.source_path = ${run}.source_path COLLATE NOCASE
    AND ${isHandoff("handoff")}
    AND ${reportedDuring(run, "handoff")}
  ORDER BY ${submittedAt("handoff")} DESC LIMIT 1
))`;
