# Library Quality Auditor

Read-only scanner that ranks files for manual review or a possible higher-quality redownload.

VMAF is intentionally not used as an absolute library score: it needs a pristine reference video. The auditor instead combines:

- FFprobe integrity and stream metadata;
- codec-normalized bits per pixel per frame;
- resolution, source-tier hints and interlacing;
- HDR/bit-depth/metadata consistency;
- audio and subtitle inventory;
- optional sampled FFmpeg `blockdetect` and `blurdetect` measurements.

The action priority is a transparent heuristic, not proof that a better release exists. `source_confidence` deliberately uses only high/medium/low so the dashboard does not imply false precision. Files are never modified.

## Recommended workflow

Quick, resumable metadata scan of Films and Series:

```powershell
.\run-library-audit.ps1 -Mode quick -Workers 4
```

Test the first 100 files:

```powershell
.\run-library-audit.ps1 -Mode quick -Limit 100
```

After the quick scan, run expensive artifact sampling for high-risk sources and a bounded next batch of existing AV1 files:

```powershell
.\run-library-audit.ps1 -Mode deep -Workers 4 -DeepWorkers 1
```

Open `data/quality-audit/library-quality-audit.html`, or use `Review > Source quality` in Media Codec Dashboard. The JSON snapshot is imported idempotently into SQLite and linked to the matching Arr media path. The full CSV and a separate `redownload-candidates.csv` are written beside it. Subsequent runs reuse cached probes for unchanged files.

### Video bitrate

FFmpeg copies the source's Matroska statistics tags (`BPS`) to a re-encoded track, and Matroska streams have no `bit_rate` of their own. A tag is therefore only used when it can be true: the video must fit in the file, also next to the audio that was certainly copied (5% margin). Subtitles do not count, because their tags hold the uncompressed size; missing tags, covers and fonts cannot discredit a correct tag. `video_bitrate_basis` in the JSON and CSV says where the value comes from:

- `stream`: the `bit_rate` of the stream;
- `statistics-tag`: a tag that fits;
- `derived`: the whole-file bitrate minus the audio, when neither of those can be true;
- `total`: the whole-file bitrate, when no usable audio bitrate is known;
- `cached`: a value from before this field existed that can be true;
- `unknown`: no bitrate at all.

A stale tag that is too low is not detected: it cannot be told from a file with untagged tracks. Older cache entries are repaired once from their own numbers, without reading the media file. They only hold the bitrate of the default audio track, so a repaired file with more audio tracks keeps a slightly high value until it is probed again.

### Failures and retries

- A failed probe gives an error row and is tried again after 15 minutes, 1 hour, 6 hours, 1 day and then every 7 days. An earlier good result of the same file (size and modification time) is kept instead of the error.
- When the HDR frame of a file cannot be read, `hdr_metadata_complete` is false and the mastering and content-light fields are null. That costs no points and follows the same retry steps.
- A deep sample without a decoded frame is a failed measurement, never a healthy one. A failed deep scan is listed in `reasons` and `deep_error` for every codec, and tried again after 6 hours, 1 day, 7 days and then every 30 days. A deep run takes at most `--deep-retry-limit` (default 4) of these, after the files that were never measured. Values that were measured before are kept.
- Listed files that cannot be read are counted in the log, split into deleted and unavailable (a read error or a missing folder). An unavailable file keeps its last evidence in the report with `file_unavailable: true`. When at least 10 files and more than 5% of the list are missing, the run stops with exit code 3: nothing is published and no cache entry is removed.
- Cache entries of files that left the list are only removed when they are still requested and confirmed deleted. Quick, deep and manual runs share the cache with different lists, so a path that is absent from one list proves nothing.
- A second audit in the same output directory stops with exit code 75.

### Incremental audit cache

Keep the existing `--cache-path` (default `audit-cache.json` in the output directory). The auditor imports a legacy JSON object once, leaving the original untouched. New caches only create the SQLite store. The authoritative file is the configured path with `.sqlite3` appended. An invalid legacy document aborts migration and can be repaired before retrying. The dashboard report `library-quality-audit.json` remains a complete JSON snapshot.

Use Python with the standard `sqlite3` module and a local writable directory with SQLite locking. Run quick and deep scans against the same path with the same auditor version. Each checkpoint merges only affected entries in one transaction. The old JSON file is not synchronized. Stop older writers before upgrading. Keep the database and any SQLite journal together.

For rollback, stop both scans and export to a **different** file before switching versions. Run from the auditor directory with the actual cache path.

```sh
python3 library_quality_auditor.py --cache-path /path/to/audit-cache.json --export-cache-json > /path/to/restored-cache.json
```

Check the exit status and validate the exported JSON before pointing the older auditor at the restored file. Use a fresh cache path when migrating that restored file again. Keep exports private because they contain media paths.

### Scheduled audits on Unraid

`run-unraid-scheduled-audit.sh` builds a unique path list from the dashboard database on every run. The quick scan uses the metadata cache and checks new or changed files every fifteen minutes. The deep scan samples, every thirty minutes, up to 24 risky sources with priority 50 or higher that have not been measured deeply yet, plus eight additional AV1 files. Both scans share the same resumable cache. A `flock` prevents the same mode from running twice. The backend imports new snapshots automatically; the Tdarr scheduler still judges every candidate against the quality rules and re-measures free storage before a handoff. The helper translates dashboard paths to the media prefix inside the Tdarr node container via `MEDIA_FIDELITY_AUDIT_MEDIA_PREFIX`.

A quick run is stopped after 2 hours and a deep run after 6 hours (`MEDIA_FIDELITY_AUDIT_TIME_LIMIT`, in seconds). The limit is set inside the container, because stopping `docker exec` leaves the process there running; a second limit five minutes later covers a Docker that does not answer. Checkpoints stay, so the next run continues.

An unchanged report is not copied again, only its time moves. `.published-complete` in the dashboard directory is removed before the first copy and written after the last one: when it is missing, the previous publication broke off and the HTML view is copied again. An unusable `.published-start-epoch` counts as no earlier publication.

Every invocation, also one that is skipped because another audit is busy, writes `storage-allocation.json` for the dashboard, and a run writes it again when it publishes:

```json
{"version":1,"measuredAt":"2026-12-24T15:00:00+01:00","share":"Media","floorBytes":51200000000,"pool":{"name":"ssd","availableBytes":1000000000},"disks":[{"name":"disk1","availableBytes":2000000000}]}
```

The share settings come from `/boot/config/shares/Media.cfg` (`MEDIA_FIDELITY_SHARE_CONFIG`), which is read as text. `pool` is null when the share does not use a mounted cache pool; `disks` holds the mounted `/mnt/diskN` disks that the share may use and is empty for a cache-only share. Without a readable share configuration nothing is written. A failed measurement leaves the previous file and never stops the audit.

Install both schedules:

```sh
node install-unraid-quick-schedule.js --apply
node install-unraid-quick-schedule.js --deep --apply
```

For an exact Arr-controlled inventory, pass `--file-list tracked-media-paths.txt` with one UTF-8 path per line instead of scanning whole roots. This excludes trailers and bonus files that exist on disk but are not tracked media items. Deep scans checkpoint every 25 files and skip already completed samples when resumed.

## Interpretation

- `ZEER HOOG` / `KRITIEK`: investigate first; never automatically delete.
- `HOOG`: likely worth comparing with available Blu-ray, REMUX or WEB-DL releases.
- `MIDDEL`: inspect representative scenes manually.
- `LAAG` / `GEEN`: no strong technical reason to replace.

Animation, intentional soft focus, heavy grain and genuinely old sources can influence no-reference metrics. The report therefore shows every reason and labels sampled blur/blocking as content-dependent.

## AV1 health statuses

- `Geverifieerd met bron`: toekomstige Tdarr-output met geslaagde VMAF/XPSNR-vergelijking en streamvalidatie; dit is het sterkste bewijsniveau.
- `Geen afwijkingen gevonden`: blur/block-steekproeven leverden geen opvallende signalen op; zonder originele bron is dit uitdrukkelijk geen kwaliteitsgarantie.
- `Visuele controle aanbevolen`: één sterk of meerdere gematigde signalen verdienen een korte menselijke controle.
- `Waarschijnlijk kwaliteitsverlies`: alleen wanneer meerdere onafhankelijke sterke signalen samenkomen.
- `Technisch probleem`: probe of sampled decode kon niet foutloos afronden, of een steekproef leverde geen beelden op; dit wordt later opnieuw geprobeerd.
- `Nog niet diep gecontroleerd`: metadata is beschikbaar en de file wordt door een volgende begrensde deep-run meegenomen.

De cohortpercentiel vergelijkt alleen technisch vergelijkbare AV1-files op resolutie, HDR/SDR, bitdiepte en framerate. Het bepaalt de volgorde van onderzoek, nooit zelfstandig een vervangingsbesluit.


### HDR10 playback evidence (1.6)

Metadata reports now include `playback_metadata_version: 1`, `dolby_vision`, `dovi_profile`, `dovi_bl_signal_compatibility_id`, `dovi_bl_present_flag`, `dovi_el_present_flag`, and `dovi_metadata_conflict`, alongside measured `color_transfer`, `color_primaries`, `bit_depth`, and `codec`. Missing or conflicting DOVI fields remain null/flagged; filenames never establish an HDR10 fallback. Older cached rows without these fields are re-probed on the next audit. Existing reports remain explicitly unassessed until refreshed.

The dashboard distinguishes confirmed Dolby Vision-only playback incompatibility from source-quality risk. It provides a dedicated replacement reason/filter for HDR10 devices; unknown profiles require review. Compatible HDR10 base layers remain subject to existing quality and size gates. Classification does not remove metadata, replace media, enable searches, or promise HDR10+ preservation.
