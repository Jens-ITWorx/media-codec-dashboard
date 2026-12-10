"""Run on the Docker host; isolated sleep workload, no GPU/media/network access."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import tdarr_process_guard as guard


def run(*args):
    return subprocess.check_output(args, text=True, timeout=15).strip()


def main():
    name = 'tdarr-guard-test-' + str(int(time.time()))
    image = run('docker', 'inspect', '--format', '{{.Config.Image}}', 'tdarr_node')
    helper = str(Path(guard.__file__).resolve())
    with tempfile.TemporaryDirectory(prefix='tdarr-guard-test-') as tmp:
        state = str(Path(tmp) / 'state.json')
        def control(action):
            return run(sys.executable, helper, action, '--container', name, '--state', state)
        try:
            run('docker', 'run', '-d', '--name', name, '--network', 'none', '--read-only',
                '--memory', '64m', '--cpus', '0.1', '--pids-limit', '32', '--tmpfs', '/tmp:rw,exec,size=4m',
                '--entrypoint', '/bin/sh', image, '-c',
                'cp /bin/sleep /tmp/ffmpeg; /tmp/ffmpeg 600 & '
                'while true; do date +%s > /tmp/heartbeat; sleep 1; done')
            time.sleep(2)
            run('docker', 'pause', name)
            print(control('pause'), flush=True)
            run('docker', 'unpause', name)
            started = time.monotonic()
            late_started = False
            while time.monotonic() - started < 310:
                time.sleep(15)
                heartbeat = int(run('docker', 'exec', name, 'cat', '/tmp/heartbeat'))
                assert abs(time.time() - heartbeat) < 5, 'Control process stopped responding'
                assert run('docker', 'inspect', '--format', '{{.State.Paused}}', name) == 'false'
                processes = guard.candidates(name)
                assert processes and all(p['state'] == 'T' for p in processes), processes
                if not late_started:
                    run('docker', 'exec', '-d', name, '/tmp/ffmpeg', '600')
                    late_started = True
                elif late_started:
                    assert len(processes) == 2, 'Late native workload was not discovered'
                print('PASS stopped native workload; control heartbeat alive: %ds' % (time.monotonic() - started), flush=True)
            # Repeated pause must preserve ownership and not duplicate state.
            control('pause')
            print(control('resume'), flush=True)
            time.sleep(2)
            assert all(p['state'] != 'T' for p in guard.candidates(name))
            assert not json.loads(Path(state).read_text())['active']
            print('PASS resumed after >300 seconds; control plane alive throughout native-work pause', flush=True)
        finally:
            if Path(state).exists():
                control('resume')
                time.sleep(2)
            subprocess.run(['docker', 'rm', '-f', name], check=False, stdout=subprocess.DEVNULL)


if __name__ == '__main__':
    main()
