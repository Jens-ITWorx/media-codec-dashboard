#!/usr/bin/env python3
"""End a Tdarr ffmpeg that deadlocked: no CPU and no I/O for the whole window (Linux).

ffmpeg 7.1 can hang at end of stream with every thread in a futex wait. Tdarr has no
timeout for its ffmpeg step, so such a job blocks a worker indefinitely. Killing the
process makes Tdarr record a transcode error; the original file is never touched.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tdarr_process_guard as guard  # noqa: E402

CLK_TCK = os.sysconf('SC_CLK_TCK') if hasattr(os, 'sysconf') else 100
# A deadlocked encoder uses no CPU at all; a working one uses far more than this.
CPU_SLACK_SECONDS = 2.0


def encoder(executable):
    return bool(re.fullmatch(r"(?:tdarr-)?ffmpeg(?:[.-][\w.-]+)?", executable))


def progress(pid):
    """CPU seconds and storage I/O; any change means the process still works."""
    try:
        root = Path('/proc') / str(pid)
        fields = (root / 'stat').read_text().rsplit(')', 1)[1].split()
        io = dict(line.split(': ') for line in (root / 'io').read_text().splitlines())
        # Not rchar/wchar: a deadlocked ffmpeg keeps writing its status line to Tdarr's pipe.
        return {'cpu': (int(fields[11]) + int(fields[12])) / CLK_TCK,
                'read_bytes': int(io['read_bytes']), 'write_bytes': int(io['write_bytes'])}
    except (FileNotFoundError, ProcessLookupError, PermissionError, KeyError, ValueError):
        return None


def advanced(baseline, current):
    # A baseline from an older release lacks these keys and so starts a new window.
    return (any(current[key] != baseline.get(key) for key in ('read_bytes', 'write_bytes'))
            or current['cpu'] - baseline['cpu'] >= CPU_SLACK_SECONDS)


def log(message):
    subprocess.run(['logger', '-t', 'tdarr-stall-watchdog', message], check=False)


def tick(guard_state, stall_state, container, stall_seconds, dry_run=False, now=None):
    now = time.time() if now is None else now
    for directory in {stall_state.parent, guard_state.parent}:
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    # The guard's lock: a pressure pause cannot interleave with a stall decision.
    with guard_state.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        state = json.loads(stall_state.read_text()) if stall_state.exists() else {}
        if state.get('boot') != boot:
            state = {'boot': boot, 'observed': [], 'ended': []}
        paused = guard_state.exists() and json.loads(guard_state.read_text()).get('active')
        observed = []
        if not paused:
            known = {item['pid']: item for item in state['observed']}
            for item in guard.candidates(container):
                # R is running, D waits on disk, T was stopped on purpose: none is a deadlock.
                if not encoder(item['exe']) or item['state'] != 'S':
                    continue
                current = progress(item['pid'])
                if current is None:
                    continue
                saved = known.get(item['pid'])
                if not saved or not guard.same_process(saved, item) or advanced(saved['baseline'], current):
                    observed.append({**{k: item[k] for k in ('pid', 'start', 'exe', 'cgroup')}, 'baseline': current, 'since': now})
                    continue
                if now - saved['since'] < stall_seconds:
                    observed.append(saved)
                    continue
                minutes = round((now - saved['since']) / 60)
                if dry_run:
                    print(json.dumps({'wouldEnd': item['pid'], 'stalledMinutes': minutes}))
                    observed.append(saved)
                    continue
                # SIGKILL, not SIGTERM: ffmpeg must not finalize a truncated output file.
                if guard.send(item, signal.SIGKILL):
                    log(f"Ended deadlocked {item['exe']} pid {item['pid']}: no CPU or I/O for {minutes} min")
                    state['ended'] = (state['ended'] + [{'pid': item['pid'], 'at': now, 'stalledMinutes': minutes}])[-20:]
        # A pause resets every window: stopped work is expected to stand still.
        state['observed'] = observed
        state['lastScanAt'] = now
        guard.write_state(stall_state, state)
        return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--container', default='tdarr_node')
    parser.add_argument('--guard-state', type=Path, default=Path('/var/run/tdarr-process-guard/state.json'))
    parser.add_argument('--state', type=Path, default=Path('/var/run/tdarr-process-guard/stall.json'))
    parser.add_argument('--stall-minutes', type=float, default=15)
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args()
    state = tick(args.guard_state, args.state, args.container, args.stall_minutes * 60, args.dry_run)
    print(json.dumps({'observed': len(state['observed']), 'ended': len(state['ended'])}))


if __name__ == '__main__':
    main()
