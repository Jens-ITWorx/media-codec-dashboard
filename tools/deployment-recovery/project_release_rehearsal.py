#!/usr/bin/env python3
"""Exercise the local release and rollback on a private copy of the server's topology."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3

import project_release as release

LAB_ROOT = release.DATA.parent / "release-rehearsals"
JOB = "standalone-release-rehearsal"
SEED_SCHEMA = """
const {createDatabaseConnection}=require('/app/backend/dist/db/connection.js');
const {runMigrations}=require('/app/backend/dist/db/migrate.js');
const db=createDatabaseConnection('/seed/fixture.sqlite3');
runMigrations(db);
db.close();
"""
ARR_FIXTURE = """
require('node:http').createServer((req,res)=>{
    const allowed=req.method==='GET' && ['/api/v3/series','/api/v3/movie'].includes(req.url);
    res.writeHead(allowed?200:404,{'content-type':'application/json'});
    res.end(allowed?'[]':'{}');
}).listen(1211,'0.0.0.0');
"""


def loopback_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return str(sock.getsockname()[1])


def labspec(witness, baseline, work, name):
    services = witness["services"]
    release.require(set(services) == {release.SERVICE}, "Unexpected deployed Compose service count")
    app = services[release.SERVICE]
    network = name + "-internal"
    port = loopback_port()
    mounts = {}
    for index, (destination, (_, rw)) in enumerate(release.PROD.mounts.items(), start=1):
        path = work / f"mount-{index}"
        path.mkdir(mode=0o700)
        os.chown(path, 1000, 1000)
        mounts[destination] = (str(path), rw)
    state = work / "state"
    state.mkdir(mode=0o700)
    target = release.Target(name, name, work, state, mounts, network, "127.0.0.1", port, ingress_peer=name + "-arr")
    tag = f"mcd-release-local:{baseline['image'][7:]}"
    release.docker("image", "tag", baseline["image"], tag)
    app.pop("build", None)
    app.pop("env_file", None)
    secret_dir = Path(mounts["/run/secrets"][0])
    for filename in ("app_access_token", "webhook_secret", "arr_fixture_key"):
        path = secret_dir / filename
        path.write_text(secrets.token_urlsafe(32), encoding="utf-8")
        path.chmod(0o400)
        os.chown(path, 1000, 1000)
    app.update(container_name=name, image=tag, labels={release.REVISION: baseline["revision"]},
               environment={"APP_REVISION":baseline["revision"], "PORT": "1211", "LISTEN_HOST": "0.0.0.0",
                            "SQLITE_PATH": "/app/data/media-codec-dashboard.db", "TDARR_STORAGE_PATH": "/tdarr-output",
                            "APP_ENV": "production", "PUBLIC_BASE_URL": "https://mcd-rehearsal.invalid",
                            "TRUST_PROXY_HOPS": "1", "FULL_RESYNC_INTERVAL_MS": "86400000", "FRONTEND_POLL_MS": "10000",
                            "APP_ACCESS_TOKEN_FILE": "/run/secrets/app_access_token",
                            "WEBHOOK_SHARED_SECRET_FILE": "/run/secrets/webhook_secret",
                            "SONARR_URL": "http://arr-fixture:1211", "RADARR_URL": "http://arr-fixture:1211",
                            "ALLOW_INSECURE_INTEGRATION_URLS": "true",
                            "SONARR_API_KEY_FILE": "/run/secrets/arr_fixture_key", "RADARR_API_KEY_FILE": "/run/secrets/arr_fixture_key",
                            "TDARR_AUTO_QUEUE_ENABLED": "false"},
               ports=[{"target":1211,"published":port,"host_ip":"127.0.0.1","protocol":"tcp"}],
               volumes=[{"type":"bind","source":src,"target":dst,"read_only":not rw,"bind":{"create_host_path":False}}
                        for dst,(src,rw) in mounts.items()])
    release.write_record(work / "docker-compose.yml", {
        "services": services,
        "networks": {"media-control":{"name":network,"external":True}},
    })
    (work / ".env").touch(mode=0o600)
    return target


def job_state(db):
    with closing(release.open_readonly(db)) as conn:
        return conn.execute("SELECT state FROM transcode_runs WHERE external_run_id=?", (JOB,)).fetchone()


def applied(db):
    with closing(release.open_readonly(db)) as conn:
        return {row[0] for row in conn.execute("SELECT id FROM schema_migrations")}


def seed_database(baseline, work):
    seed = work / "seed"
    seed.mkdir(mode=0o700)
    os.chown(seed, 1000, 1000)
    release.docker("run", "--rm", "--network", "none", "--read-only",
                   "--mount", f"type=bind,source={seed},target=/seed",
                   "--entrypoint", "node", baseline["image"], "-e", SEED_SCHEMA, timeout=100)
    return seed / "fixture.sqlite3"


def exercise(target, baseline_image, candidate, source, work, migrations=()):
    db = Path(target.mounts["/app/data"][0]) / "media-codec-dashboard.db"
    copy_digest = release.backup_database(source, db)
    os.chown(db, 1000, 1000)
    # This database is the private copy and never shares an inode with production.
    with closing(sqlite3.connect(db)) as conn, conn:
        conn.execute("""INSERT INTO transcode_runs(external_run_id,source_path,state,created_at,updated_at)
            VALUES (?, '/tdarr-output/rehearsal-job.mkv', 'processing', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)""", (JOB,))
    release.docker("network", "create", "--internal", "--label", "media-codec-dashboard.rehearsal=true", target.network)
    arr = target.ingress_peer
    release.require(arr is not None, "Missing isolated ingress peer")
    fixture_started = False
    initial = None
    try:
        release.docker("run", "-d", "--rm", "--name", arr, "--network", target.network,
                       "--network-alias", "arr-fixture", "--read-only", "--cap-drop", "ALL",
                       "--security-opt", "no-new-privileges:true", "--entrypoint", "node",
                       baseline_image["image"], "-e", ARR_FIXTURE, timeout=60)
        fixture_started = True
        initial = release.compose_plan(target, work, "initial", baseline_image)
        release.compose(target, initial, "up", "-d", "--no-build", "--pull", "never", release.SERVICE)
        baseline = release.observed(target)
        release.wait_healthy(target, baseline_image, baseline["topology"])
        deployed = release.cutover(target, "proof", candidate, baseline)
        release.require(job_state(db) == ("processing",), "Active job disappeared at cutover")
        release.require(applied(db) >= set(migrations), "Candidate did not apply its migrations")
        with closing(sqlite3.connect(db)) as conn, conn:
            conn.execute("UPDATE transcode_runs SET state='completed' WHERE external_run_id=?", (JOB,))
        restored = release.rollback(target, "proof", bool(migrations))
        # A migrating release rolls back to the database before it; any other keeps every write.
        after = ("processing",) if migrations else ("completed",)
        release.require(job_state(db) == after, "Rollback left the wrong job state")
        release.require(not (applied(db) & set(migrations)), "Rollback kept the candidate's migrations")
        record = {"baseline":baseline, "candidate":deployed, "restored":restored, "sourceCopySha256":copy_digest,
                  "jobBefore":"processing","jobAfterRollback":after[0], "migrations":list(migrations),
                  "isolatedNetwork":target.network}
        release.write_record(work / "proof.json", record)
        print(json.dumps(record))
    finally:
        # Keep the private database and release evidence for audit. Stop only
        # Compose's temporary stack and discard its uniquely named bridge.
        try:
            if initial:
                release.compose(target, initial, "down", timeout=60)
        finally:
            if fixture_started:
                release.docker("stop", "--time", "3", arr, timeout=30)
            release.docker("network", "rm", target.network, timeout=30)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--proof", required=True)
    args = parser.parse_args()
    release.require(os.geteuid() == 0 and os.getloadavg()[0] < 20, "Requires project host access and a load below 20")
    release.require(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,20}", args.proof), "Invalid proof identifier")
    os.umask(0o077)
    baseline = release.observed(release.PROD)
    candidate = release.image_identity(args.image, args.revision)
    release.require(baseline["image"] != candidate["image"], "A distinct release image is required")
    source = release.db_path(release.PROD)
    migrations = release.require_compatible_schema(source, baseline, candidate)
    LAB_ROOT.mkdir(mode=0o700, exist_ok=True)
    release.require_private_directory(LAB_ROOT)
    name = "mcd-proof-" + args.proof
    work = LAB_ROOT / name
    work.mkdir(mode=0o700)
    prod = release.PROD
    # The rendered production configuration stays in memory. All runtime
    # credentials and live paths are replaced before writing the lab manifest.
    override = release.compose_plan(prod, work, "witness", baseline)
    witness = release.render(prod, override)
    release.verify_render(prod, witness, release.inspect("container", prod.container), baseline)
    target = labspec(witness, baseline, work, name)
    release.require(release.observed(prod) == baseline, "Production changed while creating the proof")
    exercise(target, baseline, candidate, seed_database(baseline, work), work, migrations)
    release.require(release.observed(prod) == baseline, "Production changed during the proof")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        import sys
        print(str(exc) if isinstance(exc, release.ReleaseError) else type(exc).__name__, file=sys.stderr)
        sys.exit(1)
