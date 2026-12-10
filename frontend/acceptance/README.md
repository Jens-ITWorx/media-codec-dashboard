# Frontend acceptance harness

Run from `frontend/` with `npx vite --config acceptance/vite.config.ts`. The
fixture server binds only to `127.0.0.1:5175` and has no proxy configuration.
Its API middleware serves one fixed SVG, an empty ledger evidence page, and a
403 ledger response for media ID `403`; all non-GET API methods return 405 and
unknown API paths return 404. It does not contact the application API, a
database, or an authenticated session.

The `blocked` option is a simulated queue view with one confirmed `queued`
fixture. It checks queue presentation only; it does not claim to exercise the
admission or automation gate. `empty` has no active worker. `stale` explicitly
shows the last contact as old, marks Tdarr unreachable, and keeps current task
status unknown. `permissionerror` returns 403 when the media detail's History
tab requests its local ledger fixture.

Run the harness-only typecheck from `frontend/` with
`npx tsc -p acceptance/tsconfig.json --noEmit`. The normal app build remains
`npm run build`; the harness has no build output and is not included in
`frontend/dist`.
