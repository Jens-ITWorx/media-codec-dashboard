# Media Fidelity Control

**A self-hosted quality dashboard for Sonarr, Radarr and Tdarr libraries.**

Media Fidelity Control, available in the **Media Codec Dashboard** repository, tracks the evidence behind every re-encode. Assess source files, review which ones qualify for processing, follow the Tdarr queue and verify the resulting video, audio and subtitle streams.

[Run with Docker](#deployment-with-docker-compose) · [Operations guide](docs/OPERATIONS.md) · [Connect Tdarr](docs/TDARR_NETWORKING.md) · [Security policy](SECURITY.md)

![Media detail view showing the source codec, resolution and file information for a fictional film](docs/examples/screenshots/media-details.webp)

## From source file to verified result

The screenshots use fictional media and queue data in the current Dutch-language interface.

<!-- Screenshots: replaced with De plank images after the visual sweep of the redesign (task 11, step 4). -->

### Assess the source

Open a media record from **Bibliotheek** to inspect its codec, resolution, source size and file details. Use that information with **Kwaliteit** to decide whether to preserve the source, look for a better one or consider re-encoding.

### Review and process

Review eligible candidates in **Verwerking** before sending a batch to Tdarr. The dashboard checks the path mapping, storage reserve and Flow setup at handoff. The processing view shows active workers and separates work in progress from pending and completed tasks.

![Media Codec Dashboard showing a Tdarr worker, its progress, and the active processing queue](docs/examples/screenshots/tdarr-processing.webp)

### Verify the outcome

Use **Resultaten** and the history of an individual file to review its processing record. The Tdarr Flow reporter sends objective comparisons such as VMAF or XPSNR and checks whether expected HDR, audio and subtitle streams survived. The dashboard records whether that evidence supports replacing the original.

![Media detail history tab showing the processing evidence view for a fictional file](docs/examples/screenshots/media-history.webp)

## Features

| Workspace | What it does | Safety boundary |
| --- | --- | --- |
| **Overzicht** (Overview) | Shows what is running and the next action that needs attention | Summaries never grant processing permission |
| **Bibliotheek** (Library) | Films and series with source identity, codec, size, savings potential and a file-integrity check | Sonarr/Radarr synchronisation is read-only |
| **Kwaliteit** (Quality) | Source assessment and objective output checks per file | A non-AV1 codec is a signal, never consent to transcode |
| **Verwerking** (Processing) | Previews and follows Tdarr work, automatic or as a reviewed batch | Eligibility, path/library mapping, storage reserve and Tdarr Flow checks run again before every handoff |
| **Resultaten** (Results) | History, insights and Codec Lab research results | Stable file identity and idempotent batches prevent duplicate delivery |
| **Instellingen** (Settings) | Integrations, security posture, notifications and backups | Every mutation requires an authenticated session and CSRF protection |

The interface is in Dutch, works on desktop and mobile, and explains *why* an item is blocked, ready, processing, preserved or verified instead of only showing codec counts.

Its look is called *De plank* (the shelf): every file is a spine on a shelf and the width of the spine is the real file size, on one scale per shelf. A conversion leaves open space where the file shrank; a striped spine is an estimate until the quality and stream checks have passed. One type family (Archivo, shipped with the app), a light wall with ink by default, and a dark variant and high contrast under **Instellingen › Weergave**. Choosing a spine fills a fixed block under the shelf; nothing slides over the page. What blocks processing is always shown in words under the top bar.

Other highlights:

- **Source-quality auditor** — a read-only FFprobe/FFmpeg scanner that ranks files by source confidence and action priority.
- **Tdarr quality reporter** — a Flow plugin and webhook contract that reports objective quality and stream checks back to the dashboard before a file may replace its original.
- **HDR policy** — HDR10 is the delivery target; dynamic-HDR sources are only eligible with a verifiable HDR10 base layer and stricter thresholds.
- **Optional local AI** — an Ollama model can enrich explanations and propose calibration changes. It is advisory only and can never weaken a gate.
- **Codec Lab** — an isolated research bridge for experimental codecs (for example AV2) that imports results only.

## Architecture

```text
 Sonarr / Radarr ──(read-only sync + webhooks)──┐
                                                ▼
 Library quality auditor ──(JSON report)──▶  Express backend ──▶ SQLite
                                                │   ▲
                                 guarded queue  │   │ quality webhook
                                                ▼   │
                                              Tdarr + Flow reporter
                                                │
                     React frontend ◀───────────┘ (served by the backend in production)
```

- **Backend** — Node.js 22, Express 5, TypeScript, `better-sqlite3`. All credentials stay server-side.
- **Frontend** — React 18, TypeScript, Vite. In production the backend serves the built frontend from one origin.
- **Tools** — Python and Node utilities for auditing, Tdarr integration, codec research and host operations (see [Repository layout](#repository-layout)).

## Quick start (local development)

Requirements: Node.js 22, npm, and Python 3 for the tool test suites. FFmpeg/FFprobe are only needed for the source-quality auditor.

```sh
cp .env.example .env          # then set SONARR_URL and RADARR_URL
mkdir -p secrets
printf '%s' '<sonarr-api-key>' > secrets/sonarr_api_key
printf '%s' '<radarr-api-key>' > secrets/radarr_api_key
npm ci
npm run dev
```

- Frontend: <http://localhost:5173>
- Backend: <http://localhost:4000>

API keys are always read from files (`*_API_KEY_FILE`), never from plain environment variables or the frontend.

## Deployment with Docker Compose

1. Copy the [example environment file](.env.example) to `.env` in the deployment directory. Its defaults are for local development, so change these values for the container:

   ```dotenv
   APP_ENV=production
   PORT=1211
   LISTEN_HOST=0.0.0.0
   PUBLIC_BASE_URL=https://media.example.invalid
   TRUST_PROXY_HOPS=1
   SQLITE_PATH=/app/data/media-codec-dashboard.db
   BACKUP_DIR=/app/data/backups
   ARTWORK_CACHE_DIR=/app/data/artwork-cache
   QUALITY_REPORT_PATH=/app/data/quality-audit/library-quality-audit.json
   SONARR_API_KEY_FILE=/run/secrets/sonarr_api_key
   RADARR_API_KEY_FILE=/run/secrets/radarr_api_key
   APP_ACCESS_TOKEN_FILE=/run/secrets/app_access_token
   WEBHOOK_SHARED_SECRET_FILE=/run/secrets/webhook_shared_secret
   ```

   Then set the service URLs and the `*_HOST_DIR` paths of your host.
2. Create the secret files in `secrets/` (`sonarr_api_key`, `radarr_api_key`, `app_access_token`, `webhook_shared_secret`). Generate tokens with `openssl rand -base64 32`.
3. Make the data directory (`APP_DATA_HOST_DIR`) writable for uid/gid `1000`; the hardened container runs as that user.
4. For Tdarr callbacks, create the external network named by `MEDIA_CONTROL_NETWORK` (default `media-codec-control`) and attach the dashboard and the Tdarr containers. See [docs/TDARR_NETWORKING.md](docs/TDARR_NETWORKING.md).
5. Start the stack with `docker compose up -d --build`.

The container listens on port `1211`, bound to `127.0.0.1` by default. Put it behind an HTTPS reverse proxy, set `PUBLIC_BASE_URL` to that HTTPS origin and `TRUST_PROXY_HOPS` to the number of trusted proxies.

### Webhook endpoints

| Source | Endpoint |
| --- | --- |
| Sonarr | `POST /api/webhooks/sonarr` |
| Radarr | `POST /api/webhooks/radarr` |
| Tdarr quality reporter | `POST /api/webhooks/tdarr-quality` |

Webhooks are authenticated with the `X-Media-Codec-Webhook-Secret` header when `WEBHOOK_SHARED_SECRET_FILE` is set.

## Configuration

All settings are environment variables; [.env.example](.env.example) documents every option with safe defaults. The most important groups:

| Area | Variables |
| --- | --- |
| Runtime profile | `APP_ENV` (`development`, `trusted-lan`, `production`), `PORT`, `LISTEN_HOST`, `PUBLIC_BASE_URL`, `TRUST_PROXY_HOPS` |
| Sonarr / Radarr | `SONARR_URL`, `RADARR_URL`, `*_API_KEY_FILE`, or `SONARR_INSTANCES_JSON` / `RADARR_INSTANCES_JSON` for several instances |
| Security | `APP_ACCESS_TOKEN_FILE`, `WEBHOOK_SHARED_SECRET_FILE`, `SESSION_TTL_MS`, `SESSION_MAX_LIFETIME_MS` |
| Tdarr | `TDARR_URL`, `TDARR_API_KEY_FILE`, `TDARR_PATH_MAPPINGS_JSON`, `TDARR_STORAGE_PATH`, `TDARR_AUTO_QUEUE_*` |
| Quality audit | `QUALITY_REPORT_PATH`, `QUALITY_PATH_MAPPINGS_JSON`, `QUALITY_RUNTIME_DIR` |
| Optional | `OLLAMA_URL`, `OLLAMA_MODEL`, `NOTIFY_URL_FILE`, `BACKUP_DIR`, `BACKUP_INTERVAL_HOURS` |

`APP_ENV=production` refuses to start without an access token, a webhook secret, an HTTPS `PUBLIC_BASE_URL` and at least one trusted proxy hop.

## Security model

- Sonarr, Radarr and Tdarr credentials are file-backed and never reach the browser.
- Library scanning and Arr synchronisation are read-only. Arr searches only run as an explicitly confirmed source-upgrade action.
- Tdarr queue writes only happen through authenticated, CSRF-protected and quality-gated workflows, or the bounded automatic queue that applies the same gates.
- The dashboard never deletes, moves or re-profiles media.
- Browser sessions use an opaque HttpOnly SameSite cookie; only hashes are stored.

Report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Development

| Command | Purpose |
| --- | --- |
| `npm run dev` | Backend and frontend in watch mode |
| `npm run lint` | ESLint for both workspaces |
| `npm run typecheck` | TypeScript checks |
| `npm test` | Backend, frontend, tool and Python test suites |
| `npm run build` | Production build |
| `npm run smoke:release` | GET-only smoke probe against a running instance |

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Repository layout

```text
backend/                     Express API, SQLite schema and migrations, integrations
frontend/                    React application and design system
tools/
  library-quality-auditor/   Read-only source-quality scanner (Python)
  tdarr-quality-reporter/    Tdarr Flow plugin, installer and webhook contract
  codec-lab/                 Reference codec builds and measurements
  ab-av1/                    Pinned ab-av1 patches used by the Flow
  host-resource-guard/       Tdarr pressure guard for the host
  deployment-recovery/       Image-switch release executor with rollback
  release-acceptance/        Smoke and route-performance probes
docs/                        Guides and contracts (see below)
```

## Documentation

- [docs/OPERATIONS.md](docs/OPERATIONS.md) — quality workflow, source audit, Tdarr handoff safety, authentication profiles
- [docs/TDARR_NETWORKING.md](docs/TDARR_NETWORKING.md) — stable container networking for Tdarr callbacks
- [tools/tdarr-quality-reporter/README.md](tools/tdarr-quality-reporter/README.md) — Flow setup and the quality payload contract
- [docs/AUTOMATION_RECOVERY.md](docs/AUTOMATION_RECOVERY.md) — how automation recovers from storage and node pauses
- [docs/RELEASE_ACCEPTANCE.md](docs/RELEASE_ACCEPTANCE.md) — release acceptance checklist
- [docs/CODEC_LAB_BRIDGE.md](docs/CODEC_LAB_BRIDGE.md) — research boundary and experiment schema
- [docs/DESIGN_SYSTEM.md](docs/DESIGN_SYSTEM.md) — frontend design tokens and components
- [docs/PUBLIC_RELEASE.md](docs/PUBLIC_RELEASE.md) and [docs/LICENSING.md](docs/LICENSING.md) — publishing and licence

## License

Media Codec Dashboard is free software, licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (`AGPL-3.0-or-later`). If you run a modified version as a network service, you must offer its users the corresponding source code. See [docs/LICENSING.md](docs/LICENSING.md) for the reasoning and for third-party material.

## Optional private inference gateway

For a server on an isolated internal network, set both server-only variables
`ITWORX_AI_URL=http://itworx-ai-gateway:8080` and `ITWORX_AI_TOKEN` (a dedicated
secret restricted to the configured capabilities). Keep the existing AI feature enabled.
In production, mounting a dedicated read-only /run/secrets/itworx-ai.token
selects the private gateway without environment variables. Remove the mounted
token and restart to disable this option. Only corpus advice for groups of at
least five samples uses public.text@1. At most 24 groups are projected to a
fixed codec label, sample count and rounded success and savings percentages.
Single-item analysis and all free text stay on local.text@1.
Never expose these settings in a frontend build. The gateway handles local
ModelForge inference. Free text and private evidence are ineligible for public
routing. Incomplete configuration fails closed. Remove both variables and
restart to restore the previous provider. Test with synthetic input first.
