import json
from pathlib import Path
import signal
import sys
import tempfile
import unittest
from unittest.mock import patch

if sys.platform == 'linux':
    import tdarr_stall_watchdog as watchdog


@unittest.skipUnless(sys.platform == 'linux', 'Stall watchdog uses Linux procfs and pidfds')
class StallWatchdogTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.guard_state = Path(self.tmp.name) / 'state.json'
        self.stall_state = Path(self.tmp.name) / 'stall.json'
        self.proc = dict(pid=123, start='456', exe='tdarr-ffmpeg', cgroup='node', state='S')
        self.work = {'cpu': 100.0, 'read_bytes': 5000, 'write_bytes': 4000}

    def run_tick(self, now, procs=None, work=None, dry_run=False):
        with patch.object(watchdog.guard, 'candidates', return_value=[self.proc] if procs is None else procs), \
                patch.object(watchdog, 'progress', return_value=work or self.work), \
                patch.object(watchdog.guard, 'send', return_value=True) as send, \
                patch.object(watchdog, 'log'):
            state = watchdog.tick(self.guard_state, self.stall_state, 'test', 900, dry_run, now)
        return state, send

    def test_only_ffmpeg_encoders_are_watched(self):
        for name in ['ffmpeg', 'tdarr-ffmpeg', 'ffmpeg-7.1']:
            self.assertTrue(watchdog.encoder(name))
        for name in ['ffprobe', 'ab-av1-mfc-0.11.7.1', 'Tdarr_Node', 'mediainfo']:
            self.assertFalse(watchdog.encoder(name))

    def test_deadlocked_encoder_is_killed_after_the_window(self):
        _, send = self.run_tick(0)
        send.assert_not_called()
        _, send = self.run_tick(600)
        send.assert_not_called()
        state, send = self.run_tick(900)
        send.assert_called_once_with(self.proc, signal.SIGKILL)
        self.assertEqual(state['ended'][0]['stalledMinutes'], 15)
        self.assertEqual(state['observed'], [])

    def test_any_io_or_cpu_progress_restarts_the_window(self):
        self.run_tick(0)
        for change in [{'write_bytes': 4001}, {'read_bytes': 5001}, {'cpu': 102.5}]:
            work = {**self.work, **change}
            _, send = self.run_tick(900, work=work)
            send.assert_not_called()
            self.work = work
        _, send = self.run_tick(1700)
        send.assert_not_called()

    def test_idle_cpu_jitter_below_slack_still_counts_as_stalled(self):
        self.run_tick(0)
        _, send = self.run_tick(900, work={**self.work, 'cpu': 101.0})
        send.assert_called_once()

    def test_baseline_from_older_release_starts_a_new_window(self):
        self.stall_state.write_text(json.dumps({
            'boot': Path('/proc/sys/kernel/random/boot_id').read_text().strip(), 'ended': [],
            'observed': [{**self.proc, 'baseline': {'cpu': 100.0, 'rchar': 1, 'wchar': 1}, 'since': 0}]}))
        state, send = self.run_tick(900)
        send.assert_not_called()
        self.assertEqual(state['observed'][0]['since'], 900)

    def test_status_line_output_is_not_progress(self):
        # A deadlocked ffmpeg still prints its status line to Tdarr's pipe.
        before = watchdog.progress(watchdog.os.getpid())
        read, write = watchdog.os.pipe()
        self.addCleanup(watchdog.os.close, read)
        self.addCleanup(watchdog.os.close, write)
        watchdog.os.write(write, b'frame=1 fps=0.0 speed=0x\r' * 100)
        self.assertFalse(watchdog.advanced(before, watchdog.progress(watchdog.os.getpid())))

    def test_running_disk_wait_and_stopped_processes_are_left_alone(self):
        for state in ['R', 'D', 'T', 't']:
            proc = {**self.proc, 'state': state}
            self.run_tick(0, procs=[proc])
            _, send = self.run_tick(2000, procs=[proc])
            send.assert_not_called()

    def test_guard_pause_suspends_and_resets_observation(self):
        self.run_tick(0)
        self.guard_state.write_text(json.dumps({'active': True}))
        with patch.object(watchdog.guard, 'candidates') as candidates:
            state = watchdog.tick(self.guard_state, self.stall_state, 'test', 900, False, 900)
            candidates.assert_not_called()
        self.assertEqual(state['observed'], [])
        self.guard_state.write_text(json.dumps({'active': False}))
        _, send = self.run_tick(1000)
        send.assert_not_called()

    def test_reused_pid_starts_a_new_window(self):
        self.run_tick(0)
        self.proc = {**self.proc, 'start': '999'}
        _, send = self.run_tick(900)
        send.assert_not_called()

    def test_missing_guard_directory_after_boot_is_created(self):
        self.guard_state = Path(self.tmp.name) / 'not-yet' / 'state.json'
        state, _ = self.run_tick(0)
        self.assertEqual(len(state['observed']), 1)

    def test_dry_run_reports_without_signalling(self):
        self.run_tick(0)
        state, send = self.run_tick(900, dry_run=True)
        send.assert_not_called()
        self.assertEqual(len(state['observed']), 1)


if __name__ == '__main__':
    unittest.main()
