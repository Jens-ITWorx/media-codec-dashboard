"""Install the tested heartbeat-preserving helper into the existing Unraid guard."""
import argparse
import datetime
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile


ROOT = Path('/boot/config/plugins/user.scripts/scripts/Host_Resource_Guard')
CACHED = Path('/tmp/user.scripts/tmpScripts/Host_Resource_Guard/script')
EXPECTED = '6e82056f19449cf0eb38bfac69fb4cfb0ab6f5041e1aabab2881d147a7c1f974'
PAUSE = '''# Pause native work only: the Tdarr control plane must continue heartbeats.
# A container freeze longer than 300 seconds destroys server staging state.
node_state="$(timeout 10 docker inspect -f '{{.State.Running}}|{{.State.Paused}}' "$TDARR_NODE" 2>/dev/null || true)"
if [ "$runner_critical" -eq 1 ]; then
  echo "Hard host-safety pressure active:$reasons"
  if [ "$node_state" = "true|false" ]; then
    printf '%s|%s\\n' "$(date --iso-8601=seconds)" "${reasons# }" > "$TDARR_MARKER"
    if timeout 25 python3 "$STATE_DIR/tdarr_process_guard.py" pause; then
      logger -t host-resource-guard "Paused Tdarr native work; heartbeats remain active:$reasons"
    else
      logger -t host-resource-guard "Tdarr native-work pause needs attention; recovery marker retained"
    fi
  fi
fi

'''
RESUME = '''  if timeout 25 python3 "$STATE_DIR/tdarr_process_guard.py" resume; then
    rm -f "$TDARR_MARKER"
    logger -t host-resource-guard "Resumed Tdarr native work after recovery: temp=${temp_mc}mC mem_available=${mem_kb}kB load1=$load1 runnable=$runnable"
  else
    logger -t host-resource-guard "Tdarr native-work resume failed; recovery marker retained"
  fi
fi

exit 0
'''


def transform(source):
    start = source.index('# A GPU transcode still needs CPU time')
    end = source.index('# Keep the lightweight Media Codec Dashboard', start)
    result = source[:start] + PAUSE + source[end:]
    start = result.index('  node_state=', result.index('if [ -e "$TDARR_MARKER" ] && [ "$runner_healthy"'))
    result = result[:start] + RESUME
    assert 'docker pause "$TDARR_NODE"' not in result
    assert 'docker unpause "$TDARR_NODE"' not in result
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    with Path('/var/run/host-resource-guard.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        target = ROOT / 'script'
        original = target.read_bytes()
        if hashlib.sha256(original).hexdigest() != EXPECTED:
            raise RuntimeError('Guard changed since review; inspect before applying')
        if CACHED.exists() and CACHED.read_bytes() != original:
            raise RuntimeError('Scheduled guard copy differs')
        legacy_pause = (ROOT / 'TDARR_PAUSED_BY_GUARD').exists()
        state = subprocess.check_output(['docker', 'inspect', '--format', '{{.State.Running}}|{{.State.Paused}}', 'tdarr_node'], text=True).strip()
        if state not in ('true|false', 'true|true') or (state == 'true|true' and not legacy_pause):
            raise RuntimeError('Expected running node; refuse an unowned Docker pause')
        result = transform(original.decode())
        with tempfile.NamedTemporaryFile(mode='w', suffix='.sh') as tmp:
            tmp.write(result)
            tmp.flush()
            subprocess.run(['bash', '-n', tmp.name], check=True)
        if not args.apply:
            print('Preflight passed: exact guard revision, matching scheduled copy, bash syntax, owned node state')
            return
        backup = Path('/mnt/user/appdata/media-codec-dashboard-release-backups') / ('heartbeat-guard-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
        backup.mkdir(mode=0o700)
        shutil.copy2(target, backup / 'guard-before.sh')
        if CACHED.exists():
            shutil.copy2(CACHED, backup / 'scheduled-before.sh')
        helper = ROOT / 'tdarr_process_guard.py'
        if helper.exists():
            shutil.copy2(helper, backup / 'helper-before.py')
        helper.write_bytes(Path(__file__).with_name('tdarr_process_guard.py').read_bytes())
        helper.chmod(0o700)
        if legacy_pause:
            # Queue native STOP before thawing a legacy frozen container.
            subprocess.run(['python3', str(helper), 'pause'], check=True, timeout=25)
        # Both executions use the same lock; no guard run can see a partial update.
        for path in [target] + ([CACHED] if CACHED.exists() else []):
            temp = path.with_name(path.name + '.new')
            temp.write_text(result)
            temp.chmod(path.stat().st_mode & 0o777)
            temp.replace(path)
        if state == 'true|true':
            subprocess.run(['docker', 'unpause', 'tdarr_node'], check=True, timeout=15)
        proof = {'backup': str(backup), 'guardSha256': hashlib.sha256(result.encode()).hexdigest(),
                 'helperSha256': hashlib.sha256(helper.read_bytes()).hexdigest(),
                 'thresholdsChanged': False, 'scheduledCopyUpdated': CACHED.exists(),
                 'migratedLegacyPause': legacy_pause}
        (backup / 'deployment.json').write_text(json.dumps(proof, indent=2))
        print(json.dumps(proof))


if __name__ == '__main__':
    main()
