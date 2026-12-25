#!/bin/sh
set -eu

MODE="${1:-quick}"
case "$MODE" in quick|deep) ;; *) echo "Gebruik: $0 [quick|deep]" >&2; exit 2 ;; esac

AUDIT_DIR="${MEDIA_FIDELITY_AUDIT_DIR:-/mnt/user/appdata/tdarr/logs/media-codec-dashboard-quality-audit}"
DASHBOARD_DIR="${MEDIA_FIDELITY_DASHBOARD_DIR:-/mnt/user/appdata/media-codec-dashboard/data/quality-audit}"
# Open the live WAL database through the same direct cache path the container
# uses. Through the /mnt/user shfs layer SQLite's locks are not shared, so this
# client would see itself as the only connection, truncate the -shm wal-index
# and crash the dashboard with SIGBUS.
DATABASE="${MEDIA_FIDELITY_DATABASE:-/mnt/cache/appdata/media-codec-dashboard/data/media-codec-dashboard.db}"
SHARE_CONFIG="${MEDIA_FIDELITY_SHARE_CONFIG:-/boot/config/shares/Media.cfg}"
DISK_ROOT="${MEDIA_FIDELITY_DISK_ROOT:-/mnt}"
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
# Far above a normal run. A run that is stopped keeps its checkpoints, so the next one continues from there.
case "$MODE" in quick) TIME_LIMIT=7200 ;; *) TIME_LIMIT=21600 ;; esac
TIME_LIMIT="${MEDIA_FIDELITY_AUDIT_TIME_LIMIT:-$TIME_LIMIT}"
case "$TIME_LIMIT" in ''|0*|*[!0-9]*) echo "MEDIA_FIDELITY_AUDIT_TIME_LIMIT moet een aantal seconden groter dan 0 zijn." >&2; exit 2 ;; esac
case "$DATABASE" in
  /mnt/user/*) echo "Open de dashboarddatabase niet via /mnt/user (shfs): SQLite-locks gelden daar niet en de live database kan crashen. Gebruik het directe /mnt/cache-pad." >&2; exit 2 ;;
esac

# What the dashboard needs to know before it lets a conversion write to the share: the free space per disk and
# on the cache pool, and the minimum the share keeps free. Runs in a subshell; the caller ignores a failure.
write_storage_allocation() (
  [ -r "$SHARE_CONFIG" ] || return 0
  # The Unraid configuration is read as text and never executed. It can have Windows line endings.
  use_cache="" pool="" floor="" include="" exclude="" carriage_return=$(printf '\r')
  while IFS='=' read -r key value || [ -n "$key" ]; do
    value=${value%"$carriage_return"}
    value=${value#\"}
    value=${value%\"}
    case "$key" in
      shareUseCache) use_cache=$value ;;
      shareCachePool) pool=$value ;;
      shareFloor) floor=$value ;;
      shareInclude) include=$value ;;
      shareExclude) exclude=$value ;;
    esac
  done < "$SHARE_CONFIG" || return 1
  # A minimum that cannot be read is not the same as no minimum.
  case "$floor" in *[!0-9]*) return 1 ;; esac
  case "$use_cache" in yes|prefer|only) ;; *) pool="" ;; esac
  case "$pool" in *[!A-Za-z0-9._-]*) pool="" ;; esac

  paths=${pool:+"$DISK_ROOT/$pool"}
  if [ "$use_cache" != only ]; then
    for number in $(ls "$DISK_ROOT" | sed -n 's/^disk\([0-9][0-9]*\)$/\1/p' | sort -n); do
      disk="disk$number"
      case ",${include:-$disk}," in *[,\ ]"$disk",*) ;; *) continue ;; esac
      case ",$exclude," in *[,\ ]"$disk",*) continue ;; esac
      paths="$paths $DISK_ROOT/$disk"
    done
  fi

  measured_at=$(date -Iseconds) || return 1
  table="" df_status=0
  if [ -n "$paths" ]; then table=$(timeout -k 5 30 df -Pk $paths 2>/dev/null) || df_status=$?; fi
  # 1 only means that one of the paths does not exist; the others are in the table.
  [ "$df_status" -le 1 ] || return 1
  # Only what is mounted at the path itself counts: for any other directory df shows the filesystem around it.
  allocation=$(printf '%s\n' "$table" | awk -v root="$DISK_ROOT/" -v pool="$pool" '
    NR > 1 && index($NF, root) == 1 && $(NF - 2) ~ /^[0-9]+$/ {
      name = substr($NF, length(root) + 1)
      entry = sprintf("{\"name\":\"%s\",\"availableBytes\":%.0f}", name, $(NF - 2) * 1024)
      if (name == pool) pool_entry = entry
      else if (name ~ /^disk[0-9]+$/) disks = disks (disks == "" ? "" : ",") entry
    }
    END { printf "\"pool\":%s,\"disks\":[%s]", (pool_entry == "" ? "null" : pool_entry), disks }') || return 1

  # Two runs can be here at the same time, so each has its own temporary file.
  temporary="$DASHBOARD_DIR/storage-allocation.json.$$.tmp"
  if printf '{"version":1,"measuredAt":"%s","share":"Media","floorBytes":%s,%s}\n' \
      "$measured_at" "$((${floor:-0} * 1024))" "$allocation" > "$temporary" \
    && chown 1000:1000 "$temporary" \
    && mv "$temporary" "$DASHBOARD_DIR/storage-allocation.json"; then
    return 0
  fi
  rm -f "$temporary"
  return 1
)

refresh_storage_allocation() {
  write_storage_allocation || echo "De opslagmeting kon niet worden vernieuwd; de audit gaat gewoon verder." >&2
}

mkdir -p "$AUDIT_DIR" "$RUN_DIR" "$DASHBOARD_DIR"
# Before the lock: the dashboard ignores an old measurement, and a deep run can hold the lock for hours.
refresh_storage_allocation
if [ ! -r "$DATABASE" ]; then
  echo "Dashboarddatabase is niet leesbaar: $DATABASE" >&2
  exit 1
fi
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "Een kwaliteitsaudit is al actief; deze geplande run wordt veilig overgeslagen."
  exit 0
fi

# For the operator only. The lock decides: a process id in a file can belong to another process by now.
echo $$ > "$PID_FILE"
finished=0
cleanup() {
  rm -f "$PID_FILE"
  if [ "$finished" -ne 1 ]; then
    echo failed > "$STATUS_FILE"
    date -Iseconds > "$FAILED_FILE"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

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

# Stopping `docker exec` leaves the process in the container running, so the limit that counts is set inside the
# container, where it ends the auditor with its ffprobe and ffmpeg processes. The outer one is for a Docker that
# no longer answers. An auditor that survives both holds its own lock and stops the next one with exit code 75.
audit_status=0
timeout -k 60 "$((TIME_LIMIT + 300))" docker exec tdarr_node timeout -k 60 "$TIME_LIMIT" nice -n 15 python3 -u \
  "$CONTAINER_DIR/library_quality_auditor.py" \
  --file-list "$CONTAINER_RUN_DIR/tracked-media-paths.txt" \
  --output-dir "$CONTAINER_RUN_DIR" \
  --cache-path "$CONTAINER_DIR/audit-cache.json" \
  --ffprobe /usr/local/bin/ffprobe --ffmpeg /usr/local/bin/ffmpeg \
  --workers 4 --deep-workers 1 $extra_args \
  > "$AUDIT_DIR/tracked-$MODE-audit.log" 2>&1 || audit_status=$?
if [ "$audit_status" -ne 0 ]; then
  case "$audit_status" in
    124|137) echo "De audit is gestopt op de tijdslimiet van $TIME_LIMIT seconden; de volgende run gaat verder waar deze bleef." >&2 ;;
    75) echo "In de container draait nog een eerdere audit; deze run is gestopt." >&2 ;;
    *) echo "De audit is mislukt (code $audit_status); zie de log $AUDIT_DIR/tracked-$MODE-audit.log." >&2 ;;
  esac
  exit 1
fi

echo publishing > "$STATUS_FILE"
refresh_storage_allocation
exec 8>"$AUDIT_DIR/tracked-audit-publish.lock"
flock 8
published_started_epoch=$(cat "$DASHBOARD_DIR/.published-start-epoch" 2>/dev/null || echo 0)
# An unusable marker, or one from a clock that ran ahead, must not block publishing.
case "$published_started_epoch" in ''|*[!0-9]*|????????????*) published_started_epoch=0 ;; esac
if [ "$published_started_epoch" -gt "$(date +%s)" ]; then published_started_epoch=0; fi
if [ "$run_started_epoch" -ge "$published_started_epoch" ]; then
  # An unchanged report is not copied again (about 145 MB every five minutes on the cache SSD):
  # its time is moved forward instead, so the dashboard still sees a fresh scan. The HTML view
  # carries its own timestamp, so it follows the JSON report rather than its own bytes. That only holds when the
  # previous publication was finished: its marker goes before the first copy and returns after the last one.
  html_follows=0
  if [ -f "$DASHBOARD_DIR/.published-complete" ] \
    && cmp -s "$RUN_DIR/library-quality-audit.json" "$DASHBOARD_DIR/library-quality-audit.json"; then html_follows=1; fi
  for report in library-quality-audit.json library-quality-audit.csv redownload-candidates.csv library-quality-audit.html; do
    if [ -f "$DASHBOARD_DIR/$report" ] && { cmp -s "$RUN_DIR/$report" "$DASHBOARD_DIR/$report" \
      || { [ "$report" = library-quality-audit.html ] && [ "$html_follows" -eq 1 ]; }; }; then
      touch "$DASHBOARD_DIR/$report"
      continue
    fi
    rm -f "$DASHBOARD_DIR/.published-complete"
    cp "$RUN_DIR/$report" "$DASHBOARD_DIR/$report.tmp"
    chown 1000:1000 "$DASHBOARD_DIR/$report.tmp"
    mv "$DASHBOARD_DIR/$report.tmp" "$DASHBOARD_DIR/$report"
  done
  : > "$DASHBOARD_DIR/.published-complete"
  echo "$run_started_epoch" > "$DASHBOARD_DIR/.published-start-epoch.tmp"
  chown 1000:1000 "$DASHBOARD_DIR/.published-start-epoch.tmp"
  mv "$DASHBOARD_DIR/.published-start-epoch.tmp" "$DASHBOARD_DIR/.published-start-epoch"
fi

date -Iseconds > "$COMPLETED_FILE"
echo completed > "$STATUS_FILE"
finished=1
