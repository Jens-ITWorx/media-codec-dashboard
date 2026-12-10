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

Open `data/quality-audit/library-quality-audit.html`, or use `Review > Source quality` in Media Codec Dashboard. The JSON snapshot is imported idempotently into SQLite and linked to the matching Arr media path. The full CSV and a separate `redownload-candidates.csv` are written beside it. `audit-cache.json` makes subsequent runs resumable and only changed files are rescanned.

### Scheduled audits on Unraid

`run-unraid-scheduled-audit.sh` builds a unique path list from the dashboard database on every run. The quick scan uses the metadata cache and checks new or changed files every fifteen minutes. The deep scan samples, every thirty minutes, up to 24 risky sources with priority 50 or higher that have not been measured deeply yet, plus eight additional AV1 files. Both scans share the same resumable cache. A `flock` and a PID check prevent the same mode from running twice. The backend imports new snapshots automatically; the Tdarr scheduler still judges every candidate against the quality rules and re-measures free storage before a handoff. The helper translates dashboard paths to the media prefix inside the Tdarr node container via `MEDIA_FIDELITY_AUDIT_MEDIA_PREFIX`.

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
- `Technisch probleem`: probe of sampled decode kon niet foutloos afronden.
- `Nog niet diep gecontroleerd`: metadata is beschikbaar en de file wordt door een volgende begrensde deep-run meegenomen.

De cohortpercentiel vergelijkt alleen technisch vergelijkbare AV1-files op resolutie, HDR/SDR, bitdiepte en framerate. Het bepaalt de volgorde van onderzoek, nooit zelfstandig een vervangingsbesluit.


### HDR10 playback evidence (1.6)

Metadata reports now include `playback_metadata_version: 1`, `dolby_vision`, `dovi_profile`, `dovi_bl_signal_compatibility_id`, `dovi_bl_present_flag`, `dovi_el_present_flag`, and `dovi_metadata_conflict`, alongside measured `color_transfer`, `color_primaries`, `bit_depth`, and `codec`. Missing or conflicting DOVI fields remain null/flagged; filenames never establish an HDR10 fallback. Older cached rows without these fields are re-probed on the next audit. Existing reports remain explicitly unassessed until refreshed.

The dashboard distinguishes confirmed Dolby Vision-only playback incompatibility from source-quality risk. It provides a dedicated replacement reason/filter for HDR10 devices; unknown profiles require review. Compatible HDR10 base layers remain subject to existing quality and size gates. Classification does not remove metadata, replace media, enable searches, or promise HDR10+ preservation.
