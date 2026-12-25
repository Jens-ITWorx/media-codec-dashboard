from contextlib import closing
from dataclasses import replace
import importlib.util
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

path = Path(__file__).with_name("project_release.py")
spec = importlib.util.spec_from_file_location("project_release", path)
release = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = release
spec.loader.exec_module(release)

OLD = {"image": "sha256:" + "1" * 64, "revision": "a" * 40, "topology": "same", "container": "original"}
NEW = {"image": "sha256:" + "2" * 64, "revision": "b" * 40}


class ProjectReleaseTest(unittest.TestCase):
    @unittest.skipUnless(os.name == "posix" and os.geteuid() == 0, "project executor requires root on POSIX")
    def test_release_uses_only_project_state_and_checks_the_expected_live_identity(self):
        argv = ["project_release.py", "release", "--operation", "test", "--image", NEW["image"],
                "--revision", NEW["revision"], "--expected-live-image", OLD["image"],
                "--expected-live-revision", OLD["revision"]]
        with tempfile.TemporaryDirectory() as work:
            state = Path(work) / "release"
            original_umask = os.umask(0o077)
            try:
                with patch.object(release, "STATE", state), patch.object(sys, "argv", argv), \
                     patch.object(os, "getloadavg", return_value=(1, 1, 1)), \
                     patch.object(release, "observed", return_value=OLD), \
                     patch.object(release, "image_identity", return_value=NEW), \
                     patch.object(release, "cutover", return_value=NEW) as deploy, patch("builtins.print"):
                    release.main()
                    deploy.assert_called_once_with(release.PROD, "test", NEW, OLD)
                    self.assertEqual([x.name for x in state.iterdir()], ["release.lock"])
                    with patch.object(release, "observed", return_value=dict(OLD, image=NEW["image"])):
                        with self.assertRaisesRegex(release.ReleaseError, "Live baseline differs"):
                            release.main()
                    deploy.assert_called_once()
            finally:
                os.umask(original_umask)

    def test_readiness_retries_a_timed_out_container_inspection(self):
        state = {"State": {"Status": "running", "Health": {"Status": "healthy"}},
                 "Image": OLD["image"], "Config": {"Labels": {release.REVISION: OLD["revision"]}}}
        with patch.object(release, "inspect", side_effect=[subprocess.TimeoutExpired("inspect", 20), state]), \
             patch.object(release, "topology", return_value="same"), patch.object(release, "docker"), \
             patch.object(release.LOCAL_HTTP, "open") as opener, patch.object(release, "observed", return_value=OLD):
            response = opener.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b'{"ready":true}'
            self.assertEqual(release.wait_healthy(release.PROD, OLD, "same"), OLD)

    def test_sqlite_backup_captures_wal_data_and_is_separate_from_activity_after_snapshot(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            source, backup = folder / "live.db", folder / "backup.db"
            with closing(sqlite3.connect(source)) as writer:
                writer.execute("PRAGMA journal_mode=WAL")
                writer.execute("CREATE TABLE jobs (id INTEGER PRIMARY KEY, state TEXT)")
                writer.execute("INSERT INTO jobs VALUES (1,'encoding')")
                writer.commit()
                checksum = release.backup_database(source, backup) if sys.platform != "win32" else None
                if checksum is None:
                    with patch.object(release, "sync_directory"):
                        checksum = release.backup_database(source, backup)
                writer.execute("UPDATE jobs SET state='verified' WHERE id=1")
                writer.commit()
                with closing(sqlite3.connect(backup)) as copy_db:
                    self.assertEqual(copy_db.execute("SELECT state FROM jobs").fetchall(), [("encoding",)])
                self.assertEqual(writer.execute("SELECT state FROM jobs").fetchall(), [("verified",)])
                self.assertRegex(checksum, r"^[0-9a-f]{64}$")

    def test_schema_preflight_rejects_even_in_place_changes_to_an_applied_migration(self):
        with tempfile.TemporaryDirectory() as work:
            source = Path(work) / "live.db"
            with sqlite3.connect(source) as conn:
                conn.execute("CREATE TABLE schema_migrations (id TEXT)")
                conn.execute("INSERT INTO schema_migrations VALUES ('051.sql')")
            conn.close()
            original = json.dumps([["051.sql", "old"]]).encode()
            modified = json.dumps([["051.sql", "new"]]).encode()
            with patch.object(release, "docker", side_effect=[original, modified]):
                with self.assertRaisesRegex(release.ReleaseError, "Schema differs"):
                    release.require_compatible_schema(source, OLD, NEW)

    def test_rollback_rejects_unrelated_runtime_and_does_not_replace_database(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / "proof-1"
            folder.mkdir(mode=0o700)
            target = replace(release.PROD, state=Path(work))
            plan = {"baseline": OLD, "candidate": NEW, "compose": {"previous": "expected"}}
            with patch.object(release, "require_private_directory"), patch.object(release, "read_private", return_value=json.dumps(plan)), \
                 patch.object(release, "docker", return_value=b"current\n"), \
                 patch.object(release, "observed", return_value=dict(NEW, image="other", topology="same", container="current")), \
                 patch.object(release, "recover_image") as recover, patch.object(release, "switch") as switch:
                with self.assertRaisesRegex(release.ReleaseError, "outside the recorded"):
                    release.rollback(target, "proof-1")
                recover.assert_not_called()
                switch.assert_not_called()
                with patch.object(release, "observed", return_value=dict(NEW, topology="same", container="current")), \
                     patch.object(release, "write_record"):
                    switch.return_value = OLD
                    self.assertEqual(release.rollback(target, "proof-1")["image"], OLD["image"])
                    switch.assert_called_once_with(target, folder / "previous.json", OLD, "same", "expected")

    def test_failed_candidate_automatically_restores_the_pinned_previous_image(self):
        config = {"services": {release.SERVICE: {"image": "test", "labels": {release.REVISION: "a"},
                    "environment": {"APP_REVISION": "a"}}}}
        with tempfile.TemporaryDirectory() as work:
            target = replace(release.PROD, state=Path(work))
            restored = dict(OLD, container="recreated")
            with patch.object(release, "observed", return_value=OLD), \
                 patch.object(release, "inspect", return_value={"State":{"Health":{"Status":"healthy"}}}), \
                 patch.object(release, "db_path", return_value=Path(work) / "live.db"), \
                 patch.object(release, "require_compatible_schema", return_value=[]), \
                 patch.object(release, "verify_render"), \
                 patch.object(release, "compose_plan", side_effect=[Path("previous"), Path("candidate")]), \
                 patch.object(release, "render", side_effect=lambda *_: json.loads(json.dumps(config))), \
                 patch.object(release, "archive_image", return_value="image-checksum"), \
                 patch.object(release, "backup_database", return_value="db-checksum"), \
                 patch.object(release, "write_record") as record, \
                 patch.object(release, "recover_image"), \
                 patch.object(release, "switch", side_effect=[release.ReleaseError("unhealthy"), restored]) as switch:
                with self.assertRaisesRegex(release.ReleaseError, "previous image restored"):
                    release.cutover(target, "proof-2", NEW, OLD)
                self.assertEqual(switch.call_count, 2)
                self.assertEqual(switch.call_args.args[2], OLD)
                record.assert_called_with(Path(work) / "proof-2" / "automatic-rollback.json", restored)


def live_db(work, applied):
    source = Path(work) / "live.db"
    with closing(sqlite3.connect(source)) as conn, conn:
        conn.execute("CREATE TABLE schema_migrations (id TEXT)")
        conn.executemany("INSERT INTO schema_migrations VALUES (?)", [(x,) for x in applied])
    return source


class MigrationReleaseTest(unittest.TestCase):
    def schema(self, work, old, new, applied=None):
        source = live_db(work, applied if applied is not None else [name for name, _ in old])
        with patch.object(release, "docker", side_effect=[json.dumps(old).encode(), json.dumps(new).encode()]):
            return release.require_compatible_schema(source, OLD, NEW)

    def test_appended_migrations_are_named_and_anything_else_is_refused(self):
        old = [["050.sql", "a"], ["051.sql", "b"]]
        with tempfile.TemporaryDirectory() as work:
            self.assertEqual(self.schema(work, old, old), [])
        with tempfile.TemporaryDirectory() as work:
            self.assertEqual(self.schema(work, old, old + [["052.sql", "c"], ["053.sql", "d"]]), ["052.sql", "053.sql"])
        for new in ([["050.sql", "a"], ["051.sql", "changed"], ["052.sql", "c"]],
                    [["049b.sql", "x"], ["050.sql", "a"], ["051.sql", "b"]],
                    [["050.sql", "a"]]):
            with tempfile.TemporaryDirectory() as work, self.assertRaisesRegex(release.ReleaseError, "Schema differs"):
                self.schema(work, old, new)
        with tempfile.TemporaryDirectory() as work, self.assertRaisesRegex(release.ReleaseError, "does not hold exactly"):
            self.schema(work, old, old + [["052.sql", "c"]], applied=["050.sql"])

    def test_restore_puts_the_backup_back_and_drops_stale_sidecars(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work)
            source, backup = folder / "live.db", folder / "backup.db"
            with closing(sqlite3.connect(source)) as conn, conn:
                conn.execute("CREATE TABLE jobs (state TEXT)")
                conn.execute("INSERT INTO jobs VALUES ('before')")
            with patch.object(release, "sync_directory"):
                checksum = release.backup_database(source, backup)
                with closing(sqlite3.connect(source)) as conn, conn:
                    conn.execute("UPDATE jobs SET state='migrated'")
                (folder / "live.db-wal").write_bytes(b"stale")
                with patch.object(os, "chown", create=True):
                    release.restore_database(source, backup, checksum)
                self.assertFalse((folder / "live.db-wal").exists())
                with closing(sqlite3.connect(source)) as conn:
                    self.assertEqual(conn.execute("SELECT state FROM jobs").fetchall(), [("before",)])
                with self.assertRaisesRegex(release.ReleaseError, "checksum differs"):
                    release.restore_database(source, backup, "0" * 64)

    def cutover(self, work, migrations, switch_effect):
        config = {"services": {release.SERVICE: {"image": "test", "labels": {release.REVISION: "a"},
                    "environment": {"APP_REVISION": "a"}}}}
        target = replace(release.PROD, state=Path(work))
        calls = []
        with patch.object(release, "observed", return_value=OLD), \
             patch.object(release, "inspect", return_value={"State": {"Health": {"Status": "healthy"}}}), \
             patch.object(release, "db_path", return_value=Path(work) / "live.db"), \
             patch.object(release, "require_compatible_schema", return_value=migrations), \
             patch.object(release, "verify_render"), \
             patch.object(release, "compose_plan", side_effect=[Path("previous"), Path("candidate")]), \
             patch.object(release, "render", side_effect=lambda *_: json.loads(json.dumps(config))), \
             patch.object(release, "archive_image", return_value="image-checksum"), \
             patch.object(release, "compose", side_effect=lambda t, o, *a, **k: calls.append(("stop", str(o)))), \
             patch.object(release, "backup_database", side_effect=lambda *a: calls.append(("backup",)) or "db-checksum"), \
             patch.object(release, "restore_database", side_effect=lambda *a: calls.append(("restore", a[2]))), \
             patch.object(release, "write_record"), patch.object(release, "recover_image"), \
             patch.object(release, "switch", side_effect=lambda t, o, e, *a: calls.append(("switch", str(o))) or switch_effect(o)):
            try:
                release.cutover(target, "proof-3", NEW, OLD)
            except release.ReleaseError as error:
                calls.append(("error", str(error)))
        return calls

    def test_a_migrating_release_stops_before_its_backup_and_restores_it_when_the_candidate_fails(self):
        def failing(override):
            if str(override) == "candidate":
                raise release.ReleaseError("unhealthy")
            return OLD
        with tempfile.TemporaryDirectory() as work:
            calls = self.cutover(work, ["052.sql"], failing)
        self.assertEqual(calls[:5], [("stop", "previous"), ("backup",), ("switch", "candidate"), ("stop", "candidate"),
                                     ("restore", "db-checksum")])
        self.assertEqual(calls[5], ("switch", "previous"))
        self.assertIn("previous image restored", calls[6][1])

    def test_a_stop_that_fails_before_the_backup_starts_the_live_version_again(self):
        calls = []
        def stopping(target, override):
            calls.append(("stop", str(override)))
            raise subprocess.TimeoutExpired("docker", 120)
        with tempfile.TemporaryDirectory() as work, patch.object(release, "stop_service", side_effect=stopping):
            with self.assertRaises(subprocess.TimeoutExpired):
                self.cutover(work, ["052.sql"], lambda override: calls.append(("switch", str(override))) or OLD)
        self.assertEqual(calls, [("stop", "previous"), ("switch", "previous")])

    def test_a_container_that_does_not_stop_in_time_is_killed_so_the_database_is_free(self):
        calls = []
        def compose(target, override, *args, timeout=180):
            calls.append(args)
            if args[0] == "stop":
                raise subprocess.TimeoutExpired("docker", timeout)
        with patch.object(release, "compose", side_effect=compose):
            release.stop_service(release.PROD, Path("candidate"))
        self.assertEqual([args[0] for args in calls], ["stop", "kill"])

    def test_a_release_without_migrations_keeps_the_online_backup_and_the_database(self):
        def failing(override):
            if str(override) == "candidate":
                raise release.ReleaseError("unhealthy")
            return OLD
        with tempfile.TemporaryDirectory() as work:
            calls = self.cutover(work, [], failing)
        self.assertEqual([c[0] for c in calls], ["backup", "switch", "switch", "error"])

    def test_rollback_of_a_migrating_release_needs_the_explicit_restore(self):
        with tempfile.TemporaryDirectory() as work:
            folder = Path(work) / "proof-4"
            folder.mkdir(mode=0o700)
            target = replace(release.PROD, state=Path(work))
            plan = {"baseline": OLD, "candidate": NEW, "compose": {"previous": "expected"}, "databaseSha256": "db",
                    "migrations": ["052.sql"]}
            live = dict(NEW, topology="same", container="current")
            with patch.object(release, "require_private_directory"), \
                 patch.object(release, "read_private", return_value=json.dumps(plan)), \
                 patch.object(release, "docker", return_value=b"current\n"), patch.object(release, "observed", return_value=live), \
                 patch.object(release, "recover_image"), patch.object(release, "compose") as compose, \
                 patch.object(release, "db_path", return_value=Path(work) / "live.db"), \
                 patch.object(release, "restore_database") as restore, patch.object(release, "write_record"), \
                 patch.object(release, "switch", return_value=OLD) as switch:
                (folder / "sqlite.sqlite3").write_bytes(b"backup")
                os.utime(folder / "sqlite.sqlite3", (0, 0))
                # The refusal says how old the backup is: everything written since is lost with a restore.
                with self.assertRaisesRegex(release.ReleaseError, "--restore-database.*1970-01-01 00:00 UTC"):
                    release.rollback(target, "proof-4")
                switch.assert_not_called()
                release.rollback(target, "proof-4", restore=True)
                compose.assert_called_once()
                restore.assert_called_once_with(Path(work) / "live.db", folder / "sqlite.sqlite3", "db")
                switch.assert_called_once()
