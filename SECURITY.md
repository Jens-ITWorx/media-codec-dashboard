# Security Policy

Report suspected vulnerabilities through the forge's private vulnerability-reporting feature when it is enabled. Until a monitored public-project security address is confirmed, contact the repository owner privately before sharing details. Never publish Sonarr/Radarr/Tdarr API keys, private media paths, production database contents, library exports containing personal metadata, webhook secrets or exploit-sensitive evidence in a public issue.

Include the affected commit and component, minimal reproduction conditions using a synthetic media library, expected and observed behaviour, and impact. State whether the issue affects authentication, webhooks, media scanning, Arr searches, transcode admission, model enrichment, persistence or deployment.

The dashboard keeps media-service credentials server-side and must not expose them to the browser. Source-quality auditing and ordinary Arr synchronisation are read-only; explicitly confirmed source-upgrade actions may ask Arr to search. A quality or codec signal is never implicit permission to modify media. Processing actions must retain their exact source identity, current eligibility, path/library preflight, preview and confirmation or bounded automation gates.

Use synthetic fixtures for tests and examples. Never commit live `.env` files, mounted secret files, production SQLite databases or private media-library data.
