# Release acceptance

This runbook closes the gap between a green repository and a proven production release. It deliberately separates read-only checks from operations that can affect Tdarr work or persistent state.

## 1. Repository gate

Required for the exact release head:

- exact-head checks satisfy the current repository delivery policy;
- backend/frontend/reporter tests are green;
- lint and typecheck are green;
- production build and container build are green;
- dependency/secret checks are green;
- the exact head SHA is recorded before deployment.

Do not infer runtime acceptance from CI alone.

Preserve branch protection, required reviews and a normal merge of the exact reviewed head. Require remote CI wherever the repository policy enables it.

## 2. Read-only production smoke

The bundled smoke probe performs GET-only requests and validates JSON responses without printing library metadata. Responses are bounded to 2 MiB, including chunked bodies; the timeout covers body consumption. Degraded health, malformed JSON and interrupted responses fail acceptance.

```text
MFC_BASE_URL=https://media.example.invalid
MFC_ACCESS_TOKEN_FILE=/path/to/read-only-app-token-file
npm run smoke:release
```

`MFC_ACCESS_TOKEN_FILE` is optional. Without it only public liveness/health checks run. The script never prints the token and never sends POST/PUT/PATCH/DELETE requests.

Expected authenticated checks:

- `/api/health/ready`
- `/api/platform/overview?limit=1`
- `/api/platform/films?limit=1`
- `/api/platform/series?limit=1&includeItems=false`
- `/api/platform/priorities?limit=1`
- `/api/platform/settings`

Record status and latency only. Do not paste payloads containing library titles or paths into public release evidence.

## 3. Stable Tdarr transport

Before changing the reporter callback:

- follow `docs/TDARR_NETWORKING.md`;
- persist the shared user-defined Docker network in the container configuration;
- verify stable DNS before deleting the rollback endpoint;
- prove the endpoint survives a relevant container recreate;
- do not alter managed Flow documents just to test networking.

## 4. Managed Flow maintenance window

Only update managed Tdarr Flow documents when all connected nodes are explicitly paused and zero workers are active. Empty or unknown node/worker responses cannot prove a maintenance window.

Required sequence:

1. verify the exact dashboard/reporter policy marker expected by `main`;
2. run installer/preflight without writes;
3. confirm every node is paused and has zero active workers;
4. apply the generated Flow documents;
5. run the installer/preflight again and require idempotent `changed: false`/equivalent evidence;
6. re-check Tdarr node/server health before admitting new work.

Do not cancel a healthy encode merely to obtain a zero-worker window.

## 5. Representative post-update lifecycle

Verify at least one fresh, current-generation source after the final Flow update. The test is complete only when all layers agree:

- source assessment and identity are current;
- sample metric path completes;
- CQ choice/observations are retained;
- final encode completes or preservation is explicitly selected;
- final size gate is applied to the actual candidate output;
- quality metric verdict is recorded;
- HDR/color/audio/subtitle/container checks are preserved;
- Processing shows the live/terminal truth;
- Quality Control shows the same final decision;
- Ledger identifies the same file and run without duplicate delivery.

A deliberate `preserved` outcome is a valid successful test when no candidate satisfies the quality/size policy.

## 6. Storage gate

Before broad retry or increasing concurrency:

- verify actual free space on every eligible target location;
- keep enough headroom for source + transient/sample + final output behavior;
- respect the configured free-space floor;
- do not treat the floor itself as evidence of available capacity;
- do not bulk-requeue historical errors while capacity is marginal.

Capacity changes remain operator-owned infrastructure work.

## 7. Authenticated browser matrix

Verify the current release in a real browser:

- desktop/laptop;
- mobile-width viewport;
- Overview;
- Library Films/Series;
- Quality Control;
- Processing;
- Ledger;
- Settings;
- login/session-expiry/relogin path;
- keyboard focus for primary actions and dialogs;
- no horizontal overflow on the supported mobile viewport.

Operations that mutate state must not be exercised casually. Use existing preview/dry-run paths where available.

For deterministic queue/detail states, use the separate [frontend acceptance harness](../frontend/acceptance/README.md). It binds only to loopback port 5175, shares the production components/styles, and serves fixed local artwork/ledger/403 responses without an upstream proxy. All API writes return 405. Its blocked fixture covers queue presentation only, not the admission gate. Run its separate typecheck; the harness is excluded from the normal production build. Fixture viewport checks do not certify real browser 200% zoom, authentication lifecycle or production admission behavior.

## 8. Restart/recreate recovery

Perform a controlled application restart/recreate only after the repository/runtime gate is green.

Verify:

- container returns healthy;
- `/api/health/live` and authenticated readiness recover;
- SQLite opens cleanly;
- pending restore marker is absent unless intentionally staged;
- source/quality snapshots recover without a destructive resync;
- stable Tdarr DNS still resolves;
- no duplicate handoff is emitted after restart.

## 9. Bounded soak

Observe a representative always-on period after release. Capture only aggregate operational evidence:

- route latency/error rate;
- worker/workspace refresh duration;
- memory behavior;
- SQLite/database growth;
- backup creation/retention;
- webhook retry/failure count;
- cleanup/retention behavior;
- no runaway polling when browser tabs are hidden.

The soak does not require generating artificial media mutations.

### Bounded route window

`tools/release-acceptance/route-performance-window.mjs` wraps the existing six-route sampler. Set the following environment variables using your shell before starting. Run where Node, the repository tools and the token file are available; never paste token contents into a command or evidence.

```text
MFC_PERF_BASE_URL=http://127.0.0.1:1211
MFC_ACCESS_TOKEN_FILE=/path/to/app-access-token-file
MFC_PERF_EXPECTED_REVISION=FULL_40_OR_64_CHARACTER_HEX_REVISION
MFC_PERF_WINDOW_ROUNDS=3
MFC_PERF_WINDOW_INTERVAL_SECONDS=300
MFC_PERF_WINDOW_SAMPLES=3
```

Then run:

```text
node tools/release-acceptance/route-performance-window.mjs
```

The revision line is a placeholder to replace with the full intended revision. Defaults schedule three serial rounds at 0/5/10 minutes. Supported bounds are 3–6 rounds, 60–600 seconds between starts, 3–5 samples per route and at most 1800 seconds planned duration. The origin must be explicitly allowlisted by the existing sampler.

The report records planned/actual monotonic elapsed duration, offsets, every round, worst route values and live revisions before/after each round. Calendar timestamps use a separate wall clock. Every round must contain the exact route IDs/paths, requested sample counts, no failed samples and the unchanged route budgets. Missing/early rounds, a short duration, unavailable/changed revision or any budget failure cannot pass. Exit 0 means the complete bounded window passed; exit 1 means incomplete/budget-failed; exit 2 means configuration/execution failed.

Preserve failed or interrupted evidence. Do not repeat unchanged measurements until green or raise the budget to accept them. A relevant diagnosis/change justifies one newly specified window. Keep competing diagnostic probes and maintenance outside that window. Even a passing ten-minute window is bounded acceptance, not a long-term SLO certification or proof that one code change caused every timing difference.

## 10. Release evidence

Record the following in the release notes or change description:

- exact repository head;
- exact-head checks and applicable policy/remote-validation evidence;
- deployed revision/image evidence when available;
- read-only smoke result;
- stable-network result;
- Flow installer idempotency result;
- representative lifecycle result;
- remaining accepted risks.

Only after this evidence is complete should a formal release/tag be considered.

### Route-stage diagnostics

The sampler retains only numeric allowlisted Server-Timing stages (quality, outcomes, projection, backups, operations, connection, runtime). Connection/runtime reads can overlap: their durations start together and must not be summed. HTTP latency includes scheduling, network and response work beyond those stages. These diagnostics do not replace the unchanged full-window route budgets.
