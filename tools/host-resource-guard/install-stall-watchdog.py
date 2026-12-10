"""Schedule the Tdarr stall watchdog as an Unraid User Script (preview unless --apply)."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

USER_SCRIPTS = Path('/boot/config/plugins/user.scripts')
GUARD_DIR = USER_SCRIPTS / 'scripts' / 'Host_Resource_Guard'
NAME = 'Tdarr_Stall_Watchdog'
CRON = '*/5 * * * *'
HERE = Path(__file__).resolve().parent


def source(path):
    # Line endings depend on the checkout; the reviewed content does not.
    return path.read_bytes().replace(b'\r\n', b'\n')


def sha(path):
    return hashlib.sha256(source(path)).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--apply', action='store_true')
    args = parser.parse_args()
    helper = GUARD_DIR / 'tdarr_process_guard.py'
    # The watchdog imports the installed guard helper; it must be the reviewed revision.
    if not helper.exists() or sha(helper) != sha(HERE / 'tdarr_process_guard.py'):
        raise RuntimeError('Installed guard helper differs from this release; install the guard first')
    schedule_path, cron_path = USER_SCRIPTS / 'schedule.json', USER_SCRIPTS / 'customSchedule.cron'
    schedule = json.loads(schedule_path.read_text())
    if not isinstance(schedule, dict):
        raise RuntimeError('Unknown User Scripts schedule structure')
    script_dir = USER_SCRIPTS / 'scripts' / NAME
    script = script_dir / 'script'
    subprocess.run(['python3', str(HERE / 'tdarr_stall_watchdog.py'), '--dry-run',
                    '--state', '/tmp/tdarr-stall-watchdog-preflight.json'], check=True, timeout=30)
    if not args.apply:
        print(f'Preflight passed: reviewed guard helper, dry run succeeded. --apply schedules {NAME} at {CRON}.')
        return
    backup = Path('/mnt/user/appdata/media-codec-dashboard-release-backups') / ('stall-watchdog-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ'))
    backup.mkdir(mode=0o700, parents=True)
    for path in [schedule_path, cron_path, script]:
        if path.exists():
            shutil.copy2(path, backup / path.name.replace('script', f'{NAME}-script'))
    watchdog = GUARD_DIR / 'tdarr_stall_watchdog.py'
    watchdog.write_bytes(source(HERE / 'tdarr_stall_watchdog.py'))
    watchdog.chmod(0o700)
    script_dir.mkdir(exist_ok=True)
    (script_dir / 'name').write_text(NAME)
    (script_dir / 'description').write_text('Beëindigt een vastgelopen Tdarr-ffmpeg (geen CPU of I/O gedurende 15 minuten); het origineel blijft onaangeroerd.')
    script.write_text(f'#!/bin/bash\n# Media Codec Dashboard: deadlocked encodes become a Tdarr transcode error.\nexec timeout 60 python3 {watchdog}\n')
    script.chmod(0o700)
    schedule[str(script)] = {'script': str(script), 'frequency': 'custom', 'id': f'schedule{NAME}', 'custom': CRON}
    schedule_path.write_text(json.dumps(schedule, indent=2) + '\n')
    lines = [line for line in cron_path.read_text().splitlines() if str(script) not in line]
    lines.append(f'{CRON} /usr/local/emhttp/plugins/user.scripts/startCustom.php {script} > /dev/null 2>&1')
    cron_path.write_text('\n'.join(lines) + '\n')
    # Unraid ships update_cron without a valid shebang; exec fails with ENOEXEC.
    subprocess.run(['sh', '/usr/local/sbin/update_cron'], check=True)
    proof = {'backup': str(backup), 'watchdogSha256': sha(watchdog), 'helperSha256': sha(helper), 'cron': CRON}
    (backup / 'deployment.json').write_text(json.dumps(proof, indent=2))
    print(json.dumps(proof))


if __name__ == '__main__':
    main()
