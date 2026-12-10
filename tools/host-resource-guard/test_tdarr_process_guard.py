import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import signal
import sys

if sys.platform == 'linux':
    import tdarr_process_guard as guard


@unittest.skipUnless(sys.platform == 'linux', 'Host guard uses Linux procfs and pidfds')
class GuardTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / 'state.json'
        self.proc = dict(pid=123, start='456', exe='ffmpeg', cgroup='node', state='S')

    def test_only_native_work_matches(self):
        for name in ['ffmpeg', 'tdarr-ffmpeg', 'ab-av1-mfc-0.11.7.1', 'ffprobe']:
            self.assertTrue(guard.native_work(name))
        for name in ['Tdarr_Node', 'node', 'bash', 'sleep', 'ffmpeg-unrelated/evil']:
            self.assertFalse(guard.native_work(name))

    def test_reused_pid_or_changed_container_not_same_process(self):
        self.assertTrue(guard.same_process(self.proc, self.proc))
        for key in ['start', 'exe', 'cgroup', 'pid']:
            self.assertFalse(guard.same_process(self.proc, {**self.proc, key: 'different'}))
        self.assertFalse(guard.same_process(self.proc, None))

    def test_discovers_native_work_before_thawing_legacy_freeze(self):
        obj = [{'State': {'Running': True, 'Paused': True, 'Pid': 1}}]
        with patch.object(guard, 'docker', side_effect=[json.dumps(obj), 'PID\n123\n']), patch.object(guard, 'identity', return_value=self.proc):
            self.assertEqual(guard.candidates('test'), [self.proc])

    def test_pause_intent_is_durable_before_signal_and_resume_clears(self):
        calls = []
        def send(item, sig):
            self.assertEqual(json.loads(self.path.read_text())['processes'], [self.proc])
            calls.append(sig)
        with patch.object(guard, 'candidates', return_value=[self.proc]), patch.object(guard, 'send', side_effect=send):
            guard.transaction(self.path, 'test', 'pause')
            guard.transaction(self.path, 'test', 'pause')
            guard.transaction(self.path, 'test', 'resume')
        self.assertEqual(calls, [signal.SIGSTOP, signal.SIGSTOP, signal.SIGCONT])
        self.assertFalse(json.loads(self.path.read_text())['active'])

    def test_foreign_stop_not_resumed(self):
        with patch.object(guard, 'candidates', return_value=[{**self.proc, 'state': 'T'}]), patch.object(guard, 'send') as send:
            guard.transaction(self.path, 'test', 'pause')
            guard.transaction(self.path, 'test', 'resume')
            send.assert_not_called()

    def test_resume_failure_keeps_recovery_state(self):
        with patch.object(guard, 'candidates', return_value=[self.proc]), patch.object(guard, 'send'):
            guard.transaction(self.path, 'test', 'pause')
        with patch.object(guard, 'send', side_effect=PermissionError):
            with self.assertRaises(PermissionError):
                guard.transaction(self.path, 'test', 'resume')
        self.assertTrue(json.loads(self.path.read_text())['active'])

    def test_wrong_container_rejected(self):
        with patch.object(guard, 'candidates', return_value=[]):
            guard.transaction(self.path, 'test', 'pause')
        with self.assertRaises(RuntimeError):
            guard.transaction(self.path, 'other', 'resume')

    def test_inactive_tick_does_not_discover_or_signal(self):
        with patch.object(guard, 'candidates') as candidates:
            self.assertFalse(guard.transaction(self.path, 'test', 'tick')['active'])
            candidates.assert_not_called()


if __name__ == '__main__':
    unittest.main()
