#!/usr/bin/env node

"use strict";

const { execFileSync } = require("node:child_process");
const { createHmac, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULTS = {
  dashboardDb: "/mnt/user/appdata/media-codec-dashboard/data/media-codec-dashboard.db",
  tdarrDb: "/mnt/user/appdata/tdarr/server/Tdarr/DB2/SQL/database.db",
  jobReports: "/mnt/user/appdata/tdarr/server/Tdarr/DB2/JobReports",
  tdarrPrefix: "/mnt/media",
  apiUrl: "http://127.0.0.1:1211/api/webhooks/tdarr-quality/history",
  secretFile: "/mnt/user/appdata/media-codec-dashboard/secrets/webhook_shared_secret",
};

function createWebhookHeaders(apiUrl, secret, body, overrides = {}) {
  const endpoint = new URL(apiUrl);
  if (endpoint.protocol !== "http:" && endpoint.protocol !== "https:") {
    throw new Error(`Niet-ondersteund webhookprotocol: ${endpoint.protocol}`);
  }
  if (endpoint.username || endpoint.password) throw new Error("De webhook-URL mag geen credentials bevatten");
  const timestamp = String(overrides.timestamp ?? Math.floor(Date.now() / 1000));
  const nonce = overrides.nonce ?? randomBytes(16).toString("hex");
  const requestPath = `${endpoint.pathname}${endpoint.search}`;
  const canonical = `${timestamp}\n${nonce}\nPOST\n${requestPath}\n`;
  const signature = `sha256=${createHmac("sha256", secret).update(canonical).update(body).digest("hex")}`;
  return {
    "content-type": "application/json",
    "x-media-codec-webhook-secret": secret,
    "x-media-codec-webhook-timestamp": timestamp,
    "x-media-codec-webhook-nonce": nonce,
    "x-media-codec-webhook-signature": signature,
  };
}

function parseArgs(argv) {
  const options = { ...DEFAULTS, apply: false, json: false };
  for (const argument of argv) {
    if (argument === "--apply") options.apply = true;
    else if (argument === "--json") options.json = true;
    else if (argument.startsWith("--dashboard-db=")) options.dashboardDb = argument.slice(15);
    else if (argument.startsWith("--tdarr-db=")) options.tdarrDb = argument.slice(11);
    else if (argument.startsWith("--job-reports=")) options.jobReports = argument.slice(14);
    else if (argument.startsWith("--tdarr-prefix=")) options.tdarrPrefix = argument.slice(15);
    else if (argument.startsWith("--api-url=")) options.apiUrl = argument.slice(10);
    else if (argument.startsWith("--secret-file=")) options.secretFile = argument.slice(14);
    else throw new Error(`Onbekend argument: ${argument}`);
  }
  return options;
}

function sqlLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function queryJson(databasePath, sql) {
  const output = execFileSync("sqlite3", ["-readonly", "-json", databasePath, sql], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();
  return output ? JSON.parse(output) : [];
}

function canonicalPath(value, tdarrPrefix) {
  const normalized = String(value ?? "").replaceAll("\\", "/");
  const withoutPrefix = normalized.toLocaleLowerCase().startsWith(tdarrPrefix.toLocaleLowerCase())
    ? normalized.slice(tdarrPrefix.length)
    : normalized;
  return withoutPrefix.replace(/\/+$/, "").toLocaleLowerCase();
}

function queryCandidates(options) {
  const legacy = queryJson(options.dashboardDb, `
    SELECT external_run_id AS externalRunId, source_path AS sourcePath, updated_at AS updatedAt
    FROM transcode_runs
    WHERE preservation_reason IS NOT NULL
      AND (preservation_reason = 'legacy-unspecified' OR preservation_evidence_json IS NULL)
    ORDER BY source_path COLLATE NOCASE;
  `);
  const legacyPaths = new Set(legacy.map((item) => canonicalPath(item.sourcePath, options.tdarrPrefix)));
  const matchingJobs = queryJson(options.tdarrDb, `
    SELECT
      id AS jobId,
      COALESCE(json_extract(json_data, '$.job.footprintId'), json_extract(json_data, '$.footprintId')) AS footprintId,
      json_extract(json_data, '$.file') AS tdarrPath,
      timestamp AS jobTimestamp
    FROM jobsjsondb
    WHERE json_extract(json_data, '$.status') = 'Not required';
  `).filter((job) => legacyPaths.has(canonicalPath(job.tdarrPath, options.tdarrPrefix)));
  const jobsByPath = new Map();
  for (const job of matchingJobs) {
    const key = canonicalPath(job.tdarrPath, options.tdarrPrefix);
    const current = jobsByPath.get(key) ?? [];
    current.push(job);
    jobsByPath.set(key, current);
  }
  return legacy.flatMap((item) => {
    const jobs = jobsByPath.get(canonicalPath(item.sourcePath, options.tdarrPrefix)) ?? [];
    if (jobs.length === 0) return [];
    const dashboardTimestamp = Date.parse(item.updatedAt);
    const selected = jobs.sort((left, right) => {
      const leftDistance = Math.abs(Number(left.jobTimestamp) - dashboardTimestamp);
      const rightDistance = Math.abs(Number(right.jobTimestamp) - dashboardTimestamp);
      return leftDistance - rightDistance || Number(right.jobTimestamp) - Number(left.jobTimestamp);
    })[0];
    return [{ ...item, ...selected }];
  });
}

function findJobReport(jobReportsRoot, footprintId, jobId) {
  if (!footprintId || !jobId) return null;
  const directory = path.join(jobReportsRoot, String(footprintId));
  if (!fs.existsSync(directory)) return null;
  const marker = `()${jobId}()`;
  const candidates = fs.readdirSync(directory)
    .filter((name) => name.includes(marker) && name.endsWith(".txt"))
    .map((name) => ({ name, modified: fs.statSync(path.join(directory, name)).mtimeMs }))
    .sort((left, right) => right.modified - left.modified);
  return candidates[0] ? path.join(directory, candidates[0].name) : null;
}

function number(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function collectObservations(report) {
  const observations = new Map();
  const pattern = /\bcrf\s+(\d+(?:\.\d+)?)\s+(VMAF|XPSNR)\s+([\d.]+)\s+predicted video stream size[^\r\n]*?\(([\d.]+)%\)/gi;
  for (const match of report.matchAll(pattern)) {
    const cq = number(match[1]);
    const score = number(match[3]);
    const predictedSourcePercent = number(match[4]);
    if (cq == null || score == null || predictedSourcePercent == null) continue;
    observations.set(cq, { cq, metric: match[2].toLocaleLowerCase(), score, predictedSourcePercent });
  }
  return [...observations.values()].sort((left, right) => left.cq - right.cq);
}

function formatObservation(observation) {
  const ratio = observation.predictedSourcePercent / 100;
  const sizeExplanation = observation.predictedSourcePercent > 100
    ? `${observation.predictedSourcePercent}% van de huidige videostream (ongeveer ${ratio.toFixed(2).replace(".", ",")}× zo groot)`
    : `${observation.predictedSourcePercent}% van de huidige videostream`;
  return `CQ ${observation.cq} haalde ${observation.metric.toUpperCase()} ${observation.score} en voorspelde ${sizeExplanation}`;
}

function parsePreservationReport(report, jobId = null) {
  const analysis = report.match(/Adaptieve AV1-analyse:\s*(VMAF|XPSNR)\s*>=\s*([\d.]+),\s*CQ\s*(\d+)-(\d+),\s*(\d+)\s*x\s*(\d+)s/iu);
  const rejected = /Geen AV1-CQ voldoet tegelijk aan\s*(VMAF|XPSNR)\s*>=\s*([\d.]+)\s*en maximaal\s*([\d.]+)%/iu.exec(report);
  const observations = collectObservations(report);
  if (rejected && observations.length > 0) {
    const metric = (analysis?.[1] ?? rejected[1]).toLocaleLowerCase();
    const threshold = number(analysis?.[2] ?? rejected[2]);
    const maximumSourcePercent = number(rejected[3]);
    const bestQuality = observations.reduce((best, current) => current.score > best.score ? current : best);
    const mostCompact = observations.reduce((best, current) => current.predictedSourcePercent < best.predictedSourcePercent ? current : best);
    const sampling = analysis
      ? `Tdarr testte ${analysis[5]} beeldstalen van ${analysis[6]} seconden tussen CQ ${analysis[3]} en ${analysis[4]}. `
      : "Tdarr voerde representatieve proefencodes uit. ";
    const observationText = bestQuality.cq === mostCompact.cq
      ? `${formatObservation(bestQuality)}.`
      : `${formatObservation(bestQuality)}; de meest compacte geteste kandidaat, ${formatObservation(mostCompact).replace(/^CQ /, "CQ ")}.`;
    const detail = `${sampling}${metric.toUpperCase()} ≥ ${threshold} én maximaal ${maximumSourcePercent}% van de bronvideostroom waren vereist. ${observationText} Geen geteste kandidaat voldeed aan beide grenzen. Dit is een encoderrendementsbesluit: het bewijst niet dat de bron slecht is. Vervangen volgt alleen uit de afzonderlijke bronanalyse.`;

    return {
      preservationReason: "quality-size-tradeoff",
      preservationDetail: detail,
      error: `Bewust behouden: ${detail} Het originele bestand is niet vervangen.`,
      preservationEvidence: {
        provenance: "tdarr-job-report",
        quality: "exact",
        tdarrJobId: jobId,
        metric,
        threshold,
        cqMin: analysis ? number(analysis[3]) : null,
        cqMax: analysis ? number(analysis[4]) : null,
        maximumSourcePercent,
        sampleCount: analysis ? number(analysis[5]) : null,
        sampleDurationSeconds: analysis ? number(analysis[6]) : null,
        observations: observations.map(({ cq, score, predictedSourcePercent }) => ({ cq, score, predictedSourcePercent })),
      },
    };
  }

  // Flow source code is also embedded in a JobReport. Only a persisted user-variable
  // assignment is proof of the actual branch taken; a loose substring would create false positives.
  const dynamicStatus = /["']adaptive_vmaf_status["']\s*:\s*["']protected_dynamic_hdr["']/iu.test(report);
  if (dynamicStatus) {
    const detail = "Tdarr herkende Dolby Vision- of HDR10+-metadata die deze AV1/NVENC-route niet aantoonbaar veilig kan behouden. Dit is een metadata-beschermingsbesluit, geen oordeel dat de bron slecht is.";
    return {
      preservationReason: "dynamic-hdr-protected",
      preservationDetail: detail,
      error: `Bewust behouden: ${detail} Het originele bestand is niet vervangen.`,
      preservationEvidence: { provenance: "tdarr-job-report", quality: "exact", tdarrJobId: jobId },
    };
  }
  const ambiguousStatus = /["']adaptive_vmaf_status["']\s*:\s*["']ambiguous_hdr["']/iu.test(report);
  if (ambiguousStatus) {
    const detail = "Tdarr vond BT.2020-kleurmetadata zonder eenduidige PQ- of HLG-transferfunctie. Automatisch omzetten is geblokkeerd totdat de HDR-identiteit betrouwbaar vaststaat; vervanging is pas nodig als de afzonderlijke bronanalyse dat bevestigt.";
    return {
      preservationReason: "ambiguous-hdr-metadata",
      preservationDetail: detail,
      error: `Bewust behouden: ${detail} Het originele bestand is niet vervangen.`,
      preservationEvidence: { provenance: "tdarr-job-report", quality: "exact", tdarrJobId: jobId },
    };
  }
  return null;
}

function reconstruct(options) {
  const candidates = queryCandidates(options);
  const updates = [];
  let reportsFound = 0;
  let reportsUnparsed = 0;
  for (const candidate of candidates) {
    const reportPath = findJobReport(options.jobReports, candidate.footprintId, candidate.jobId);
    if (!reportPath) continue;
    reportsFound += 1;
    const parsed = parsePreservationReport(fs.readFileSync(reportPath, "utf8"), candidate.jobId);
    if (!parsed) { reportsUnparsed += 1; continue; }
    updates.push({ externalRunId: candidate.externalRunId, sourcePath: candidate.sourcePath, ...parsed });
  }
  return { candidates: candidates.length, reportsFound, reportsUnparsed, updates };
}

async function postHistory(options, updates) {
  const secret = fs.readFileSync(options.secretFile, "utf8").trim();
  if (!secret) throw new Error("Het webhooksecret-bestand is leeg");
  let updated = 0;
  let skipped = 0;
  const batchSize = 10;
  for (let offset = 0; offset < updates.length; offset += batchSize) {
    const body = JSON.stringify(updates.slice(offset, offset + batchSize));
    const response = await fetch(options.apiUrl, {
      method: "POST",
      headers: createWebhookHeaders(options.apiUrl, secret, body),
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Historische backfill geweigerd met HTTP ${response.status}: ${JSON.stringify(payload)}`);
    updated += Number(payload.updated ?? 0);
    skipped += Number(payload.skipped ?? 0);
  }
  return { updated, skipped };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = reconstruct(options);
  const summary = {
    runsMissingExactEvidenceWithTdarrJob: result.candidates,
    jobReportsFound: result.reportsFound,
    exactReasonsRecovered: result.updates.length,
    reportsNotSafelyParsed: result.reportsUnparsed,
    remainingWithoutReport: Math.max(0, result.candidates - result.reportsFound),
    reasons: result.updates.reduce((counts, item) => {
      counts[item.preservationReason] = (counts[item.preservationReason] ?? 0) + 1;
      return counts;
    }, {}),
  };
  if (options.apply) summary.applied = await postHistory(options, result.updates);
  if (options.json) {
    const examples = [...new Map(result.updates.map((item) => [item.preservationReason, item])).values()];
    process.stdout.write(`${JSON.stringify({ summary, examples }, null, 2)}\n`);
  } else {
    process.stdout.write(`${options.apply ? "Historische Tdarr-bewijzen toegepast" : "Read-only reconstructie"}\n${JSON.stringify(summary, null, 2)}\n`);
    for (const item of result.updates.slice(0, 3)) process.stdout.write(`\n${item.sourcePath}\n${item.preservationDetail}\n`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
    process.exitCode = 1;
  });
}

module.exports = { collectObservations, createWebhookHeaders, parsePreservationReport };
