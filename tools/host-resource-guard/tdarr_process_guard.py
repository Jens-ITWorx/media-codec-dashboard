#!/usr/bin/env python3
"""Suspend native Tdarr work without freezing its Node.js control plane (Linux)."""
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


def native_work(executable):
    return bool(re.fullmatch(r"(?:tdarr-)?ff(?:mpeg|probe)(?:[.-][\w.-]+)?|ab-av1(?:[.-][\w.-]+)?|mediainfo", executable))


def identity(pid):
    try:
        root = Path('/proc') / str(pid)
        fields = (root / 'stat').read_text().rsplit(')', 1)[1].split()
        return {'pid': pid, 'start': fields[19], 'state': fields[0],
                'exe': Path(os.readlink(root / 'exe')).name,
                'cgroup': (root / 'cgroup').read_text()}
    except (FileNotFoundError, ProcessLookupError, PermissionError):
        return None


def same_process(saved, current):
    return current is not None and all(saved[k] == current[k] for k in ('pid', 'start', 'exe', 'cgroup'))


def send(saved, sig):
    # pidfd pins the process so PID reuse cannot redirect a signal.
    try:
        fd = os.pidfd_open(saved['pid'])
    except ProcessLookupError:
        return False
    try:
        if not same_process(saved, identity(saved['pid'])):
            return False
        signal.pidfd_send_signal(fd, sig)
        return True
    except ProcessLookupError:
        return False
    finally:
        os.close(fd)


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True, timeout=8)


def candidates(container):
    obj = json.loads(docker('inspect', container))[0]
    if not obj['State']['Running']:
        raise RuntimeError('Container must be running')
    init = identity(obj['State']['Pid'])
    if not init:
        raise RuntimeError('Container init disappeared')
    rows = docker('top', container, '-eo', 'pid').splitlines()[1:]
    result = []
    for row in rows:
        item = identity(int(row.strip()))
        if item and item['cgroup'] == init['cgroup'] and native_work(item['exe']):
            result.append(item)
    # Stop the search parent before its ffmpeg children, preventing new samples.
    return sorted(result, key=lambda item: not item['exe'].startswith('ab-av1'))


def write_state(path, state):
    temporary = path.with_suffix('.tmp')
    with temporary.open('w') as out:
        os.chmod(temporary, 0o600)
        json.dump(state, out)
        out.flush()
        os.fsync(out.fileno())
    temporary.replace(path)


def transaction(path, container, action):
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with path.with_suffix('.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        boot = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
        state = json.loads(path.read_text()) if path.exists() else {}
        if state.get('boot') != boot:
            state = {'boot': boot, 'active': False, 'processes': []}
        if state.get('container', container) != container:
            raise RuntimeError('State belongs to another container')
        state['container'] = container
        if action == 'status':
            return state
        if action == 'resume':
            # Remain active on an unexpected signal error, so recovery can retry.
            for item in state['processes']:
                send(item, signal.SIGCONT)
            state.update(active=False, processes=[])
            write_state(path, state)
            return state
        if action == 'tick' and not state['active']:
            return state
        state['active'] = True
        write_state(path, state)
        known = {item['pid']: item for item in state['processes']}
        for item in candidates(container):
            if item['pid'] in known and same_process(known[item['pid']], item):
                send(item, signal.SIGSTOP)
                continue
            if item['state'] in ('T', 't'):
                continue  # Never take ownership of somebody else's stop.
            state['processes'].append(item)
            # Record intent before STOP, so a killed helper remains recoverable.
            write_state(path, state)
            send(item, signal.SIGSTOP)
        state['lastScanAt'] = time.time()
        write_state(path, state)
        return state


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['pause', 'resume', 'status', 'watch'])
    parser.add_argument('--container', default='tdarr_node')
    parser.add_argument('--state', type=Path, default=Path('/var/run/tdarr-process-guard/state.json'))
    args = parser.parse_args()
    if args.action == 'watch':
        with args.state.with_suffix('.watch.lock').open('a') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            while transaction(args.state, args.container, 'status')['active']:
                try:
                    transaction(args.state, args.container, 'tick')
                except Exception as error:
                    subprocess.run(['logger', '-t', 'tdarr-process-guard', str(error)], check=False)
                time.sleep(1)
        return
    try:
        result = transaction(args.state, args.container, args.action)
    finally:
        if args.action == 'pause' and args.state.exists():
            # Restart scanning even if discovery failed after recording STOP intent.
            subprocess.Popen([sys.executable, str(Path(__file__).resolve()), 'watch',
                              '--container', args.container, '--state', str(args.state)],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, start_new_session=True, close_fds=True)
    print(json.dumps({'active': result['active'], 'tracked': len(result['processes']),
                      'lastScanAt': result.get('lastScanAt')}))


if __name__ == '__main__':
    main()
