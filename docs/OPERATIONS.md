# Operations guide

Detailed behaviour of the quality loop, the Tdarr integration and the security profiles. The [README](../README.md) gives the overview and quick start.

## Quality-control workflow

Every file moves through eight durable lifecycle states: not yet assessed, source check, ready to encode, processing, awaiting QC, verified, QC rejected and exception.

- **Overzicht** (Overview) picks the next safe action and summarises those lifecycle states.
- **Bibliotheek** (Library) holds Films and Series as focused views, including a file-integrity check (*Bestandscontrole*) that reads every inventory file once through the read-only media mount, at up to 32 MiB/s, and reports zero-filled regions, size mismatches, empty files and read failures. Pause and resume survive a restart.
- **Kwaliteit** (Quality) separates source assessment from the codec inventory. A non-AV1 codec is an optimisation signal, never permission to convert.
- **Verwerking** (Processing) checks the live Tdarr connection, maps approved files to exact Tdarr libraries, lets batches be reviewed beforehand and follows encoder and QC evidence. Mount the read-only auditor runtime at `/app/data/quality-runtime` to show the active audit phase, file, progress and throughput without giving the dashboard access to media.
- Filters are bookmarkable in the URL, so views like `/priorities?status=non-av1&codec=h265` can be reopened or shared.
- Films and Priorities expose CSV downloads that respect the active filters: `/api/platform/films/export.csv` and `/api/platform/priorities/export.csv`.
- AV1 is an encoding state, not a quality verdict. A completed output is only `verified` after an objective comparison and all stream checks pass.

## Source-quality audit

The bundled scanner is read-only and uses FFprobe metadata plus optional sampled FFmpeg block/blur detection. It does not call the result VMAF: VMAF requires a pristine reference and cannot prove the absolute quality of one library file.

Run a resumable metadata scan from the repository root:

```powershell
.\tools\library-quality-auditor\run-library-audit.ps1 -Mode quick -Roots 'D:\Media\Films','D:\Media\Series' -Workers 4
```

Then optionally sample only high-priority candidates:

```powershell
.\tools\library-quality-auditor\run-library-audit.ps1 -Mode deep -Roots 'D:\Media\Films','D:\Media\Series' -Workers 4 -DeepWorkers 1
```

Reports are written to `data/quality-audit/`, become available at `/quality`, and are idempotently imported into SQLite. Matching is case-insensitive by media path and preserves the Arr media ID when a source is found. Set `QUALITY_REPORT_PATH` only when the report lives elsewhere. In Docker/Unraid the default path is `/app/data/quality-audit/library-quality-audit.json` inside the existing persistent data mount.

The scanner reports low/medium/high source confidence plus explicit reasons and a separate action priority. Its codec-normalized density remains a heuristic signal; it is never presented as VMAF or as an exact absolute quality measurement.

Every audited item also receives a deterministic transcode passport in `Kwaliteitscontrole`: verdict, confidence, expected savings range, evidence, risks and the required QC path. Set `OLLAMA_URL` (for example `http://127.0.0.1:11434` for a host-local development service) and optionally `OLLAMA_MODEL=qwen3.5:9b` to enrich that passport locally. Ollama responses use a strict structured-output schema and remain advisory; they cannot weaken source eligibility, submit to Tdarr or change QC thresholds.

Operator feedback and completed Tdarr outcomes are retained as calibration evidence. The corpus analysis groups real codec/HDR/source/CQ outcomes, objective pass rates and savings, then asks Ollama for reviewable proposals. Nothing is auto-trained or auto-applied: a proposal always requires explicit approval and a representative sample.

## Tdarr quality results

Tdarr can update an encode run through `POST /api/webhooks/tdarr-quality`, protected by the existing `X-Media-Codec-Webhook-Secret`. Updates use a stable `externalRunId`, so retries are idempotent. SDR comparisons can record VMAF, while HDR workflows can record XPSNR; the metric name, model and model version are all persisted. Stream validation records HDR metadata, audio, subtitles and container checks independently.

The complete payload contract and Flow setup are documented in `tools/tdarr-quality-reporter/README.md`.

## Tdarr processing and handoff safety

Set `TDARR_URL` and `TDARR_PATH_MAPPINGS_JSON` for the preferred direct integration. The server checks Tdarr status, version, libraries and nodes without exposing credentials to the browser. Preview maps every canonical Arr path to the longest matching Tdarr mount and library. Existing Tdarr records are explicitly requeued through Tdarr's exact file update operation; files not indexed yet are sent through its individual-path scanner. Connection checks never mutate Tdarr.

Processing also verifies the assigned Tdarr Flows themselves. Queueing stays fail-closed unless every assigned Flow contains the enabled Media Fidelity reporter as the only path into `Replace Original`, after the Flow's HDR, health, duration and size checks, with reporter errors routed to `Fail Flow`. This distinguishes “Tdarr is online” from “the complete quality loop is ready.”

The managed HDR policy treats HDR10 as the standard delivery target. HDR10+ and Dolby Vision sources are eligible for AV1 only when the source exposes a verifiable PQ/BT.2020 HDR10-compatible base layer; the dynamic metadata is then deliberately discarded and the candidate must pass XPSNR 42, the 85% size limit, 10-bit/color/static-HDR validation and complete audio/subtitle preservation. Dolby Vision profiles without an explicit HDR10-compatible base layer remain protected and are never guessed into HDR10. Historical dynamic-HDR protection decisions from an older policy are reopened as explicitly labelled, manual-only HDR10 reassessments when the current source assessment is still safe; they are excluded from automatic Tdarr admission, and the Flow probes compatibility again before encoding.

Automatic admission also requires `TDARR_STORAGE_PATH`: a read-only mount of the actual Tdarr destination filesystem. Missing, failed or invalid capacity measurements block submission; the application data volume is not a substitute. For example, add `/your/tdarr/destination:/tdarr-output:ro` to a deployment-specific Compose override and set `TDARR_STORAGE_PATH=/tdarr-output`. Verify that the reported space represents the actual allocation target, especially with Unraid user shares spanning multiple disks. The configured floor plus the selected batch's full source sizes must fit before preflight.

With `TDARR_AUTO_QUEUE_ENABLED=true`, the backend maintains a bounded automatic work buffer. Only `ready-to-encode` sources enter it; every candidate is mapped and preflighted again before submission. Queued files immediately leave the ready category. A completed quality report moves them to verified, while an adaptive `Not required` result moves them to deliberately preserved. The buffer refills until the ready category is empty and later accepts newly audited files automatically. Manual preview and submission remain available only as an exception path.

Both preview and submission resolve every selected media ID against its current lifecycle state and fail closed unless every item is `ready-to-encode`; saved Plan/Defer/Exclude notes cannot override source evidence. The UI limits a controlled batch to 50 files and requires target preview plus an explicit review checkbox. The server persists one canonical batch identity, records each Tdarr handoff and reconciles queue status into the quality lifecycle every 30 seconds. A timeout or interrupted submission is marked `indeterminate` and is never automatically redelivered; the Processing workspace asks the operator to verify Tdarr before recording delivery or absence.

`CONVERSION_WEBHOOK_URL` remains available only as a legacy generic fallback when direct Tdarr configuration is absent. Its downstream consumer must enforce the supplied `Idempotency-Key` for end-to-end duplicate protection.

Restore remains staged and typed-confirmed. Once the `202` response is flushed, the runtime performs a graceful shutdown; startup revalidates the staged database before applying it.

## Authentication and hardening

The default `development` profile stays open only on `LISTEN_HOST=127.0.0.1`. A non-loopback development bind is rejected unless both application and webhook secrets are configured. For deployment, create two different random secrets of at least 32 characters in `secrets/app_access_token` and `secrets/webhook_shared_secret`, use `APP_ENV=production`, configure an HTTPS `PUBLIC_BASE_URL`, and terminate TLS at a trusted reverse proxy. For example, `openssl rand -base64 32` creates suitable material for each file. The browser exchanges the token once for an opaque HttpOnly SameSite session cookie; the token is not stored in browser storage. Logout revokes that server-side session. Sessions survive an application restart or release: the database stores only a SHA-256 hash of the cookie value and a slow scrypt fingerprint of the access token, and the CSRF token is derived from the cookie, so it is never stored. Sessions still expire after the configured TTL, and changing the access token invalidates all of them. API clients may still use `Authorization: Bearer <token>`.

For explicitly selected private LAN use, `APP_ENV=trusted-lan` also accepts an operator access passphrase of at least 16 characters in `APP_ACCESS_TOKEN_FILE`. Webhook secrets still require 32 characters; the other profiles retain the 32-character application-token minimum. Changing the file requires a dashboard restart and invalidates existing sessions. Keep the value in the private secret file, never in source code or deployment manifests.

To protect Arr webhook endpoints, create a secret file and set `WEBHOOK_SHARED_SECRET_FILE=/run/secrets/webhook_shared_secret`; Sonarr/Radarr webhook calls then need header `X-Media-Codec-Webhook-Secret`. Webhook burst limiting defaults to `WEBHOOK_RATE_LIMIT_PER_MINUTE=120`.

`APP_ENV=production` fails fast unless the app access token, webhook secret, an HTTPS `PUBLIC_BASE_URL` and at least one trusted reverse-proxy hop are configured. Credential-bearing integrations must use HTTPS (and GPU telemetry WSS). Isolated legacy networks may set `ALLOW_INSECURE_INTEGRATION_URLS=true`, but that is an explicit acceptance that credentials and private media metadata can cross cleartext transport.

Normal Sonarr/Radarr synchronisation remains read-only. A separately confirmed source-upgrade action may issue an `EpisodeSearch` or `MoviesSearch` command after evidence, source identity and duplicate-request checks. Sync control, backups, restore, local decisions, Arr searches and conversion handoff are mutating admin operations and therefore require the authenticated browser session plus CSRF protection.

## Multi-instance identity

`SONARR_INSTANCES_JSON` and `RADARR_INSTANCES_JSON` may be used without the legacy single-instance URL variables. Every entry needs an `id`; treat it as the immutable identity of that physical Arr instance. Labels and array order may change safely, but reusing or changing an ID means a different source identity. Duplicate IDs are rejected during configuration loading. API keys remain file references and never enter frontend payloads.
