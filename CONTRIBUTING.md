# Contributing

Thanks for helping improve Media Fidelity Control. Keep changes portable, privacy-conscious and safe for private media libraries.

- Branch from the protected default branch and keep each change focused.
- Use synthetic filenames, metadata, service responses and webhook payloads in tests and documentation.
- Never commit API keys, `.env` files, media inventories, production databases, rollback copies, private endpoints, webhook secrets or screenshots of real libraries.
- Keep Sonarr, Radarr, Tdarr and Ollama endpoints and storage roots configurable; examples must use neutral hosts.
- Preserve explicit source-admission, path, preview, confirmation and quality gates for Arr searches and Tdarr writes.
- Add tests for behavioural changes and run `npm run lint`, `npm run typecheck`, `npm run test` and `npm run build`.
- Explain schema, migration, privacy, automation and deployment impact in the change description.

Report vulnerabilities according to [SECURITY.md](SECURITY.md), never in a public issue.
