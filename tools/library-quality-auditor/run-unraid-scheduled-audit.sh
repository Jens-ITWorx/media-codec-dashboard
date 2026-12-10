#!/bin/sh
set -eu

MODE="${1:-quick}"
case "$MODE" in quick|deep) ;; *) echo "Gebruik: $0 [quick|deep]" >&2; exit 2 ;; esac

AUDIT_DIR=/mnt/user/appdata/tdarr/logs/media-codec-dashboard-quality-audit
DASHBOARD_DIR=/mnt/user/appdata/media-codec-dashboard/data/quality-audit
# Open the live WAL database through the same direct cache path the container
# uses. Through the /mnt/user shfs layer SQLite's locks are not shared, so this
# client would see itself as the only connection, truncate the -shm wal-index
# and crash the dashboard with SIGBUS.
DATABASE="${MEDIA_FIDELITY_DATABASE:-/mnt/cache/appdata/media-codec-dashboard/data/media-codec-dashboard.db}"
CONTAINER_DIR=/app/logs/media-codec-dashboard-quality-audit
CONTAINER_MEDIA_PREFIX="${MEDIA_FIDELITY_AUDIT_MEDIA_PREFIX:-/mnt/media}"
RUN_DIR="$AUDIT_DIR/$MODE"
CONTAINER_RUN_DIR="$CONTAINER_DIR/$MODE"
LOCK_FILE="$AUDIT_DIR/tracked-$MODE-audit.lock"
PID_FILE="$AUDIT_DIR/tracked-$MODE-audit.pid"
STARTED_FILE="$AUDIT_DIR/tracked-$MODE-audit.started"
COMPLETED_FILE="$AUDIT_DIR/tracked-$MODE-audit.completed"
FAILED_FILE="$AUDIT_DIR/tracked-$MODE-audit.failed"
STATUS_FILE="$AUDIT_DIR/tracked-$MODE-audit.status"
AV1_HEALTH_LIMIT="${MEDIA_FIDELITY_AV1_HEALTH_LIMIT:-250}"
DEEP_PRIORITY_LIMIT="${MEDIA_FIDELITY_DEEP_PRIORITY_LIMIT:-500}"
DEEP_MIN_PRIORITY="${MEDIA_FIDELITY_DEEP_MIN_PRIORITY:-60}"
case "$AV1_HEALTH_LIMIT" in ''|*[!0-9]*) echo "MEDIA_FIDELITY_AV1_HEALTH_LIMIT moet een positief geheel getal zijn." >&2; exit 2 ;; esac
case "$DEEP_PRIORITY_LIMIT" in ''|*[!0-9]*) echo "MEDIA_FIDELITY_DEEP_PRIORITY_LIMIT moet een positief geheel getal zijn." >&2; exit 2 ;; esac
case "$DEEP_MIN_PRIORITY" in
  [0-9]|[0-9][0-9]|100) ;;
  *) echo "MEDIA_FIDELITY_DEEP_MIN_PRIORITY moet tussen 0 en 100 liggen." >&2; exit 2 ;;
esac
case "$DATABASE" in
  /mnt/user/*) echo "Open de dashboarddatabase niet via /mnt/user (shfs): SQLite-locks gelden daar niet en de live database kan crashen. Gebruik het directe /mnt/cache-pad." >&2; exit 2 ;;
esac

mkdir -p "$AUDIT_DIR" "$RUN_DIR" "$DASHBOARD_DIR"
if [ ! -r "$DATABASE" ]; then
  echo "Dashboarddatabase is niet leesbaar: $DATABASE" >&2
  exit 1
fi
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "Een kwaliteitsaudit is al actief; deze geplande run wordt veilig overgeslagen."
  exit 0
fi

existing_pid=$(cat "$PID_FILE" 2>/dev/null || true)
if [ -n "$existing_pid" ] && kill -0 "$existing_pid" 2>/dev/null; then
  echo "Auditproces $existing_pid is nog actief; deze geplande run wordt veilig overgeslagen."
  exit 0
fi

echo $$ > "$PID_FILE"
finished=0
cleanup() {
  rm -f "$PID_FILE"
  if [ "$finished" -ne 1 ]; then
    echo failed > "$STATUS_FILE"
    date -Iseconds > "$FAILED_FILE"
  fi
}
trap cleanup EXIT INT TERM

sqlite3 -readonly -noheader "$DATABASE" \
  "SELECT path FROM media_items WHERE TRIM(path) <> '' GROUP BY LOWER(path)
   ORDER BY
     CASE codec_normalized WHEN 'h264' THEN 0 WHEN 'h265' THEN 1 WHEN 'unknown' THEN 2 ELSE 3 END,
     CASE WHEN codec_normalized = 'h265' THEN COALESCE(size_bytes, 0) ELSE 0 END DESC,
     COALESCE(last_imported_at, updated_at) DESC,
     LOWER(path);" \
  | awk -v prefix="$CONTAINER_MEDIA_PREFIX" '
      index($0, prefix "/") == 1 { print; next }
      substr($0, 1, 1) == "/" { print prefix $0; next }
      { print }
    ' > "$RUN_DIR/tracked-media-paths.txt.tmp"
mv "$RUN_DIR/tracked-media-paths.txt.tmp" "$RUN_DIR/tracked-media-paths.txt"

run_started_epoch=$(date +%s)
date -Iseconds > "$STARTED_FILE"
echo "$MODE" > "$STATUS_FILE"
rm -f "$FAILED_FILE" "$COMPLETED_FILE"

extra_args=""
if [ "$MODE" = deep ]; then
  extra_args="--deep --deep-min-priority $DEEP_MIN_PRIORITY --deep-priority-limit $DEEP_PRIORITY_LIMIT --av1-health --av1-health-limit $AV1_HEALTH_LIMIT --sample-count 3 --sample-seconds 2"
fi

if ! docker exec tdarr_node nice -n 15 python3 -u \
  "$CONTAINER_DIR/library_quality_auditor.py" \
  --file-list "$CONTAINER_RUN_DIR/tracked-media-paths.txt" \
  --output-dir "$CONTAINER_RUN_DIR" \
  --cache-path "$CONTAINER_DIR/audit-cache.json" \
  --ffprobe /usr/local/bin/ffprobe --ffmpeg /usr/local/bin/ffmpeg \
  --workers 4 --deep-workers 1 $extra_args \
  > "$AUDIT_DIR/tracked-$MODE-audit.log" 2>&1; then
  echo failed > "$STATUS_FILE"
  date -Iseconds > "$FAILED_FILE"
  exit 1
fi

echo publishing > "$STATUS_FILE"
exec 8>"$AUDIT_DIR/tracked-audit-publish.lock"
flock 8
published_started_epoch=$(cat "$DASHBOARD_DIR/.published-start-epoch" 2>/dev/null || echo 0)
if [ "$run_started_epoch" -ge "$published_started_epoch" ]; then
  for report in library-quality-audit.json library-quality-audit.csv redownload-candidates.csv library-quality-audit.html; do
    cp "$RUN_DIR/$report" "$DASHBOARD_DIR/$report.tmp"
    chown 1000:1000 "$DASHBOARD_DIR/$report.tmp"
    mv "$DASHBOARD_DIR/$report.tmp" "$DASHBOARD_DIR/$report"
  done
  echo "$run_started_epoch" > "$DASHBOARD_DIR/.published-start-epoch.tmp"
  chown 1000:1000 "$DASHBOARD_DIR/.published-start-epoch.tmp"
  mv "$DASHBOARD_DIR/.published-start-epoch.tmp" "$DASHBOARD_DIR/.published-start-epoch"
fi

date -Iseconds > "$COMPLETED_FILE"
echo completed > "$STATUS_FILE"
finished=1
