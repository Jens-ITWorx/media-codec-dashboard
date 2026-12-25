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

Under the queue and the media detail, the **De plank** section draws the shelves of
every screen from `shelfFixtures`: Overzicht (klaar, nu en hierna), Bibliotheek
with 250 films (a few of unknown size and without a poster), a series with a
shelf per season, Kwaliteit and the lying spine of Verwerking. Its own switch
picks one of five states: `running` (a conversion in the final encode, with an
estimate), `blocker` (a blocker in words, nothing running), `unreachable` (Tdarr
fell away: the last known shelf with its time, no running spine, status
unknown), `empty` (empty shelves that say so) and `error` (a failed first load,
shown as an alert instead of the shelves). These are fixed data; nothing is
fetched except the fixed artwork.

Run the harness-only typecheck from `frontend/` with
`npx tsc -p acceptance/tsconfig.json --noEmit`. The normal app build remains
`npm run build`; the harness has no build output and is not included in
`frontend/dist`.
