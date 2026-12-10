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
                 patch.object(release, "require_compatible_schema"), \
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
