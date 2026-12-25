#!/usr/bin/env python3
"""Project-owned image switch using the local Docker Engine."""
from __future__ import annotations

import argparse
from contextlib import closing, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import subprocess
import sys
import time
from dataclasses import dataclass
from urllib.request import ProxyHandler, build_opener

PROJECT = "media-codec-dashboard"
SERVICE = PROJECT
CONTAINER = "Media-Codec-Dashboard"
REVISION = "org.opencontainers.image.revision"
HOST_ROOT = Path("/mnt/user/appdata/media-codec-dashboard")
DATA = Path("/mnt/cache/appdata/media-codec-dashboard/data")
STATE = DATA.parent / "release"
LOCAL_HTTP = build_opener(ProxyHandler({}))
MOUNTS = {
    "/app/data": (str(DATA), True),
    "/app/data/quality-runtime": ("/mnt/user/appdata/tdarr/logs/media-codec-dashboard-quality-audit", False),
    "/run/secrets": (str(HOST_ROOT / "secrets"), False),
    "/tdarr-output": ("/mnt/user/Media", False),
}
PROCESS_PROBE = """
const fs=require('node:fs');
const env=fs.readFileSync('/proc/1/environ').toString().split(String.fromCharCode(0));
if(!env.includes('APP_REVISION='+process.argv[1]))process.exit(1);
fetch('http://127.0.0.1:1211/api/health/ready',{signal:AbortSignal.timeout(4000)})
.then(async r=>{if(!r.ok||!(await r.json()).ready)process.exit(1)})
.catch(()=>process.exit(1));
"""
SCHEMA_PROBE = """
const fs=require('node:fs'),crypto=require('node:crypto'),path='/app/backend/dist/db/migrations/';
console.log(JSON.stringify(fs.readdirSync(path).filter(x=>x.endsWith('.sql')).sort()
.map(x=>[x,crypto.createHash('sha256').update(fs.readFileSync(path+x)).digest('hex')])));
"""
NETWORK_PROBE = """
fetch('http://media-codec-dashboard:1211/api/health/ready',{signal:AbortSignal.timeout(6000)})
.then(async r=>{if(!r.ok||!(await r.json()).ready)process.exit(1)})
.catch(()=>process.exit(1));
"""


class ReleaseError(RuntimeError):
    pass


def require(ok, message):
    if not ok:
        raise ReleaseError(message)


def digest(value):
    return hashlib.sha256(value).hexdigest()


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def docker(*args, timeout=180, output=None):
    # A Docker context, environment override or remote SSH endpoint cannot change
    # the destination of this privileged executor.
    proc = subprocess.run(
        ["docker", "--host", "unix:///var/run/docker.sock", *map(str, args)],
        stdout=subprocess.PIPE if output is None else output, stderr=subprocess.DEVNULL,
        env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin"},
        timeout=timeout, check=False,
    )
    require(proc.returncode == 0, f"Docker {args[0]} failed (exit {proc.returncode})")
    return proc.stdout


def inspect(kind, value):
    rows = json.loads(docker(kind, "inspect", value, timeout=20))
    require(len(rows) == 1, f"Expected exactly one {kind}")
    return rows[0]


def valid_image(image):
    return isinstance(image, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", image)


def valid_revision(revision):
    return isinstance(revision, str) and re.fullmatch(r"[0-9a-f]{40}", revision)


def image_identity(image_id, revision):
    require(valid_image(image_id) and valid_revision(revision), "Full image ID and source revision required")
    image = inspect("image", image_id)
    config = image["Config"]
    require(image["Id"] == image_id and config.get("Labels", {}).get(REVISION) == revision
            and f"APP_REVISION={revision}" in config.get("Env", [])
            and config.get("User") == "node" and config.get("Cmd") == ["node", "backend/dist/server.js"],
            "Image identity or entrypoint differs")
    return {"image": image_id, "revision": revision}


@dataclass(frozen=True)
class Target:
    project: str
    container: str
    root: Path
    state: Path
    mounts: dict
    network: str
    host_ip: str
    port: str
    ingress_peer: str | None = None


# The LAN address the dashboard publishes port 1211 on is host-specific and stays
# out of the source tree; the executor refuses to inspect or switch without it.
PROD = Target(PROJECT, CONTAINER, HOST_ROOT, STATE, MOUNTS, "media-codec-control",
              os.environ.get("MCD_RELEASE_HOST_IP", ""), "1211")


def topology(container, target):
    cfg = container["Config"]
    host = container["HostConfig"]
    labels = cfg.get("Labels", {})
    mounts = container["Mounts"]
    actual = {m["Destination"]: (m["Source"], m["RW"]) for m in mounts if m["Type"] == "bind"}
    require(actual == target.mounts and len(mounts) == len(actual), "Live bind mounts differ")
    networks = container["NetworkSettings"]["Networks"]
    require(set(networks) == {target.network} and SERVICE in networks[target.network]["Aliases"],
            "Live service network or alias differs")
    ports = {"1211/tcp": [{"HostIp": target.host_ip, "HostPort": target.port}]}
    require(host.get("NetworkMode") == target.network and host.get("PortBindings") == ports,
            "Live ingress binding differs")
    require(container["Name"] == "/" + target.container and labels.get("com.docker.compose.project") == target.project
            and labels.get("com.docker.compose.service") == SERVICE and host.get("ReadonlyRootfs") is True
            and host.get("Init") is True and not host.get("Privileged")
            and host.get("CapDrop") == ["ALL"] and cfg.get("User") == "node"
            and cfg.get("Cmd") == ["node", "backend/dist/server.js"], "Live application or isolation differs")
    # Include environment and host controls without writing sensitive values to reports.
    return digest(canonical({
        "env": sorted(x for x in cfg["Env"] if not x.startswith("APP_REVISION=")),
        "stopTimeout": cfg.get("StopTimeout"),
        "mounts": actual, "network": target.network, "ports": ports,
        "controlled": {k:host.get(k) for k in ("ReadonlyRootfs", "Init", "CapDrop", "CapAdd",
            "SecurityOpt", "Privileged", "RestartPolicy", "Tmpfs", "LogConfig", "PidsLimit",
            "Memory", "MemorySwap", "MemoryReservation", "CpuShares")},
    }))


def observed(target):
    require(target.host_ip, "Set MCD_RELEASE_HOST_IP to the address that publishes port 1211")
    container = inspect("container", target.container)
    revision = container["Config"]["Labels"].get(REVISION)
    identity = image_identity(container["Image"], revision)
    return dict(identity, container=container["Id"], topology=topology(container, target))


def verify_ingress(target):
    if target.ingress_peer:
        # Docker does not publish ports on an internal-only bridge. Probe from
        # a second container through the service alias used by the real proxy.
        docker("exec", target.ingress_peer, "node", "-e", NETWORK_PROBE, timeout=20)
    else:
        with LOCAL_HTTP.open(f"http://{target.host_ip}:{target.port}/api/health/ready", timeout=10) as response:
            require(response.status == 200 and json.load(response).get("ready") is True, "Ingress is not ready")


def wait_healthy(target, expected, topology_sha, seconds=250):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        try:
            container = inspect("container", target.container)
        except subprocess.TimeoutExpired:
            # A busy local daemon may miss one inspect. Keep checking within
            # the same readiness window without accepting a different image.
            continue
        state = container["State"]
        require(topology(container, target) == topology_sha, "Recreated runtime topology differs")
        require(container["Image"] == expected["image"]
                and container["Config"]["Labels"][REVISION] == expected["revision"], "Started a different image")
        if state.get("Health", {}).get("Status") == "healthy":
            try:
                docker("exec", target.container, "node", "-e", PROCESS_PROBE, expected["revision"], timeout=12)
                verify_ingress(target)
                return observed(target)
            except subprocess.TimeoutExpired:
                continue
        require(state.get("Status") not in {"dead", "exited"}, "Container stopped during readiness")
        time.sleep(3)
    raise ReleaseError("Readiness deadline expired")


def read_private(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(file.fileno())
        require(info.st_uid == os.geteuid() and stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                and info.st_mode & 0o077 == 0 and info.st_size <= 1024 * 1024, "Unsafe release record")
        return file.read()


def require_private_directory(path):
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_mode & 0o077 == 0, "Unsafe release directory")


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_record(path, value):
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600), "wb") as file:
        file.write(canonical(value) + b"\n")
        file.flush()
        os.fsync(file.fileno())
    sync_directory(path.parent)


@contextmanager
def locked(path):
    import fcntl
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
                and info.st_nlink == 1 and info.st_mode & 0o077 == 0, "Unsafe project release lock")
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def db_path(target):
    container = inspect("container", target.container)
    values = [x.split("=", 1)[1] for x in container["Config"]["Env"] if x.startswith("SQLITE_PATH=")]
    location = Path("/app") / (values[0] if values else "data/media-codec-dashboard.db")
    relative = location.relative_to("/app/data")
    require(relative.parts and ".." not in relative.parts and len(values) <= 1, "SQLite path outside appdata")
    root = Path(target.mounts["/app/data"][0]).resolve(strict=True)
    file = (root / relative).resolve(strict=True)
    require(file.is_relative_to(root) and file.is_file(), "SQLite file outside appdata")
    return file


def open_readonly(path):
    return sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=15)


def backup_database(source, destination):
    deadline = time.monotonic() + 180
    with closing(open_readonly(source)) as incoming, closing(sqlite3.connect(destination)) as backup:
        incoming.backup(backup, pages=512, progress=lambda *_: require(time.monotonic() < deadline, "SQLite backup timed out"))
        require(backup.execute("PRAGMA quick_check").fetchall() == [("ok",)], "SQLite backup quick_check failed")
    return file_checksum(destination)


def file_checksum(destination):
    with destination.open("r+b") as file:
        checksum = hashlib.file_digest(file, "sha256").hexdigest()
        os.fsync(file.fileno())
    sync_directory(destination.parent)
    return checksum


def archive_image(identity, folder):
    destination = folder / "previous-image.tar"
    with os.fdopen(os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as file:
        docker("image", "save", identity["image"], output=file, timeout=300)
    return file_checksum(destination)


def recover_image(folder, plan):
    identity = plan["baseline"]
    try:
        image_identity(identity["image"], identity["revision"])
    except ReleaseError:
        archive = folder / "previous-image.tar"
        require(file_checksum(archive) == plan["imageArchiveSha256"], "Rollback image archive checksum differs")
        docker("image", "load", "--input", archive, timeout=300)
        image_identity(identity["image"], identity["revision"])
    tag = json.loads(read_private(folder / "previous.json"))["services"][SERVICE]["image"]
    require(tag == f"mcd-release-local:{identity['image'][7:]}", "Rollback image tag differs")
    docker("image", "tag", identity["image"], tag)


def require_compatible_schema(source, previous, candidate):
    """The migrations the candidate adds: [] for the same schema. Only migrations appended after every live one
    are accepted, each applied one byte for byte unchanged; the live database must hold exactly the live set."""
    old = json.loads(docker("run", "--rm", "--network", "none", "--read-only",
                            "--entrypoint", "node", previous["image"], "-e", SCHEMA_PROBE, timeout=30))
    new = json.loads(docker("run", "--rm", "--network", "none", "--read-only",
                            "--entrypoint", "node", candidate["image"], "-e", SCHEMA_PROBE, timeout=30))
    with closing(open_readonly(source)) as conn:
        recorded = sorted(row[0] for row in conn.execute("SELECT id FROM schema_migrations"))
    require(old and sorted(x[0] for x in old) == recorded,
            "Schema differs. The live database does not hold exactly the running image's migrations.")
    if old == new:
        return []
    added = new[len(old):]
    require(len(new) > len(old) and new[:len(old)] == old and all(name > old[-1][0] for name, _ in added),
            "Schema differs. Only migrations appended after the live ones can be released; an applied one never changes.")
    return [name for name, _ in added]


def restore_database(source, backup, checksum):
    """Put the pre-release backup back in place of the live database while no container uses it."""
    require(file_checksum(backup) == checksum, "Database backup checksum differs")
    info = source.stat()
    staged = source.with_name(source.name + ".restore")
    with closing(sqlite3.connect(backup)) as incoming, closing(sqlite3.connect(staged)) as copy:
        incoming.backup(copy)
        require(copy.execute("PRAGMA quick_check").fetchall() == [("ok",)], "Restored database quick_check failed")
    os.chown(staged, info.st_uid, info.st_gid)
    os.chmod(staged, stat.S_IMODE(info.st_mode))
    for suffix in ("-wal", "-shm"):
        sidecar = source.with_name(source.name + suffix)
        if sidecar.exists():
            sidecar.unlink()
    os.replace(staged, source)
    sync_directory(source.parent)


def compose(target, override, *args, timeout=180):
    return docker("compose", "--project-name", target.project, "--project-directory", target.root,
                  "--env-file", target.root / ".env", "-f", target.root / "docker-compose.yml",
                  "-f", override, *args, timeout=timeout)


def compose_plan(target, folder, role, identity):
    # Compose supports a local repository tag reliably. Bind the private tag to
    # the full image ID and revalidate it before each use. Never resolve a
    # registry tag or pull during device-side cutover.
    tag = f"mcd-release-local:{identity['image'][7:]}"
    docker("image", "tag", identity["image"], tag)
    override = folder / f"{role}.json"
    write_record(override, {"services": {SERVICE: {
        "image": tag,
        "labels": {REVISION: identity["revision"]},
        "environment": {"APP_REVISION": identity["revision"]},
    }}})
    return override


def render(target, override):
    config = json.loads(compose(target, override, "config", "--format", "json", timeout=30))
    require(set(config["services"]) == {SERVICE}, "Compose contains another service")
    service = config["services"][SERVICE]
    require(service.get("container_name") == target.container and service.get("read_only") is True
            and not service.get("privileged") and set(service.get("networks", {})) == {"media-control"},
            "Compose service identity, isolation or network differs")
    return config


def environment(rows):
    return dict(row.split("=", 1) for row in rows)


def memory_bytes(value):
    if isinstance(value, int):
        return value
    match = re.fullmatch(r"(-?\d+)([kmg])?b?", str(value).lower())
    require(match is not None, "Unrecognized Compose memory size")
    return int(match[1]) * 1024 ** {"": 0, "k": 1, "m": 2, "g": 3}[match[2] or ""]


def compose_seconds(value):
    match = re.fullmatch(r"(?:(\d+)m)?(\d+)s", str(value))
    require(match is not None, "Unrecognized Compose stop timeout")
    return 60 * int(match[1] or "0") + int(match[2])


def verify_render(target, config, baseline, identity):
    service = config["services"][SERVICE]
    live = baseline["Config"]
    host = baseline["HostConfig"]
    net = config["networks"]["media-control"]
    mounts = service.get("volumes", [])
    require(net.get("name") == target.network and net.get("external") is True
            and SERVICE in service["networks"]["media-control"]["aliases"]
            and {(m["target"], m["source"], not m.get("read_only", False)) for m in mounts}
            == {(key, source, writable) for key, (source, writable) in target.mounts.items()}
            and all(m["type"] == "bind" for m in mounts) and len(mounts) == len(target.mounts),
            "Rendered Compose mounts or network differ from live")
    ports = service.get("ports", [])
    require(len(ports) == 1 and str(ports[0].get("target")) == "1211"
            and str(ports[0].get("published")) == target.port and ports[0].get("host_ip") == target.host_ip
            and ports[0].get("protocol", "tcp") == "tcp", "Rendered ingress differs from live")
    image = inspect("image", identity["image"])["Config"]
    expected_env = environment(image["Env"])
    expected_env.update(service.get("environment", {}))
    expected_env.pop("APP_REVISION", None)
    live_env = environment(live["Env"])
    live_env.pop("APP_REVISION", None)
    require(expected_env == live_env and not any(service.get(k) is not None for k in ("entrypoint", "command", "user",
            "devices", "volumes_from", "pid", "ipc", "network_mode", "cap_add", "extra_hosts"))
            and live.get("Entrypoint") == image.get("Entrypoint"),
            "Rendered environment or execution differs from live")
    require(service.get("init") is True and service.get("cap_drop") == host.get("CapDrop")
            and compose_seconds(service.get("stop_grace_period", "10s")) == (live.get("StopTimeout") or 10)
            and sorted(service.get("security_opt", [])) == sorted(host.get("SecurityOpt", []))
            and service.get("restart", "no") == host.get("RestartPolicy", {}).get("Name")
            and (service.get("logging", {}).get("driver"), service.get("logging", {}).get("options", {}))
            == (host["LogConfig"]["Type"], host["LogConfig"]["Config"]),
            "Rendered security or logging differs from live")
    tmpfs = dict(value.split(":", 1) for value in service.get("tmpfs", []))
    require(tmpfs == host.get("Tmpfs"), "Rendered temporary filesystem differs from live")
    for compose_key, docker_key in (("mem_limit", "Memory"),
                                    ("mem_reservation", "MemoryReservation"), ("cpu_shares", "CpuShares"),
                                    ("pids_limit", "PidsLimit")):
        require(memory_bytes(service.get(compose_key, 0)) == host.get(docker_key), "Rendered resource limits differ from live")
    swap = memory_bytes(service.get("memswap_limit", 0))
    # Docker reports -1 on Unraid because the kernel has no swap-limit support.
    # Compare the real host capabilities instead of treating that as drift.
    if swap != host.get("MemorySwap"):
        require(host.get("MemorySwap") == -1 and swap == host.get("Memory")
                and docker("info", "--format", "{{.SwapLimit}}", timeout=15).strip() == b"false",
                "Rendered swap limit differs from live")


def switch(target, override, expected, topology_sha, config_hash):
    cfg = render(target, override)
    tag = cfg["services"][SERVICE]["image"]
    require(digest(canonical(cfg)) == config_hash and inspect("image", tag)["Id"] == expected["image"],
            "Compose inputs or pinned image changed")
    compose(target, override, "up", "-d", "--no-build", "--pull", "never", "--no-deps", SERVICE)
    return wait_healthy(target, expected, topology_sha)


def stop_service(target, override):
    # A client that gives up leaves the container running, and its database must not be replaced underneath it.
    try:
        compose(target, override, "stop", SERVICE, timeout=120)
    except (ReleaseError, subprocess.SubprocessError):
        compose(target, override, "kill", SERVICE, timeout=60)


def cutover(target, operation, candidate, baseline):
    require(observed(target) == baseline and candidate["image"] != baseline["image"],
            "Live baseline drifted or candidate is already active")
    require(inspect("container", target.container)["State"].get("Health", {}).get("Status") == "healthy",
            "Live baseline is unhealthy")
    source = db_path(target)
    migrations = require_compatible_schema(source, baseline, candidate)
    folder = target.state / operation
    folder.mkdir(mode=0o700)
    previous = compose_plan(target, folder, "previous", baseline)
    next_image = compose_plan(target, folder, "candidate", candidate)
    plans = {"previous": render(target, previous), "candidate": render(target, next_image)}
    live_container = inspect("container", target.container)
    verify_render(target, plans["previous"], live_container, baseline)
    verify_render(target, plans["candidate"], live_container, candidate)
    hashes = {role:digest(canonical(doc)) for role, doc in plans.items()}
    for doc in plans.values():
        service = doc["services"][SERVICE]
        del service["image"]
        del service["labels"][REVISION]
        del service["environment"]["APP_REVISION"]
    require(plans["previous"] == plans["candidate"], "Candidate changes Compose runtime settings")
    archived = archive_image(baseline, folder)
    try:
        if migrations:
            # The candidate migrates the database as it starts. Stop the live version first, so the backup is the
            # last state it wrote and a failed start can put exactly that back.
            stop_service(target, previous)
        backup = backup_database(source, folder / "sqlite.sqlite3")
        record = {"baseline": baseline, "candidate": candidate, "compose": hashes, "databaseSha256": backup,
                  "imageArchiveSha256": archived, "migrations": migrations}
        write_record(folder / "plan.json", record)
        if not migrations:
            require(observed(target) == baseline, "Live runtime changed after backup")
    except (ReleaseError, subprocess.SubprocessError, OSError, ValueError, sqlite3.Error):
        if migrations:
            switch(target, previous, baseline, baseline["topology"], hashes["previous"])
        raise
    try:
        live = switch(target, next_image, candidate, baseline["topology"], hashes["candidate"])
    except (ReleaseError, subprocess.SubprocessError, OSError, ValueError):
        if migrations:
            stop_service(target, next_image)
            restore_database(source, folder / "sqlite.sqlite3", backup)
        recover_image(folder, record)
        live = switch(target, previous, baseline, baseline["topology"], hashes["previous"])
        write_record(folder / "automatic-rollback.json", live)
        raise ReleaseError(f"Candidate failed; previous image restored. Operation {operation}.")
    write_record(folder / "released.json", live)
    return dict(live, operation=operation, databaseSha256=backup, imageArchiveSha256=archived)


def rollback(target, operation, restore=False):
    folder = target.state / operation
    require_private_directory(folder)
    require(not (folder / "rollback.json").exists(), "Rollback already recorded")
    plan = json.loads(read_private(folder / "plan.json"))
    previous, candidate = plan["baseline"], plan["candidate"]
    migrated = bool(plan.get("migrations"))
    backup = folder / "sqlite.sqlite3"
    taken = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(backup.stat().st_mtime)) if migrated else None
    require(restore == migrated, "This release added migrations: roll back with --restore-database, which returns the "
            f"database to the backup of {taken} and discards every write since"
            if migrated else "This release added no migrations; the database stays as it is")
    containers = docker("ps", "-aq", "--no-trunc", "--filter", f"label=com.docker.compose.project={target.project}",
                        "--filter", f"label=com.docker.compose.service={SERVICE}", timeout=15).decode().splitlines()
    if containers:
        live = observed(target)
        require(containers == [live["container"]] and live["image"] in {previous["image"], candidate["image"]}
                and live["topology"] == previous["topology"], "Current runtime is outside the recorded cutover")
    else:
        names = docker("ps", "-aq", "--filter", f"name=^/{target.container}$", timeout=15)
        require(not names.strip(), "Container name is occupied by a different runtime")
    recover_image(folder, plan)
    if migrated:
        if containers:
            stop_service(target, folder / "candidate.json")
        restore_database(db_path(target), backup, plan["databaseSha256"])
    restored = switch(target, folder / "previous.json", previous, previous["topology"], plan["compose"]["previous"])
    write_record(folder / "rollback.json", restored)
    return dict(restored, operation=operation)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["inspect", "release", "rollback"])
    parser.add_argument("--revision")
    parser.add_argument("--image")
    parser.add_argument("--operation")
    parser.add_argument("--expected-live-image")
    parser.add_argument("--expected-live-revision")
    parser.add_argument("--restore-database", action="store_true",
                        help="Rollback of a release that added migrations: put the pre-release database back")
    args = parser.parse_args()
    require(os.geteuid() == 0, "Use the project-owned root executor")
    os.umask(0o077)
    if args.action == "inspect":
        print(json.dumps(observed(PROD)))
        return
    require(args.operation and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,62}", args.operation), "Invalid operation ID")
    STATE.mkdir(mode=0o700, exist_ok=True)
    require_private_directory(STATE)
    with locked(STATE / "release.lock"):
        require(os.getloadavg()[0] < 20, "Host load is outside the release window")
        if args.action == "release":
            require(valid_image(args.expected_live_image) and valid_revision(args.expected_live_revision),
                    "Full expected live image ID and source revision required")
            current = observed(PROD)
            require(current["image"] == args.expected_live_image and current["revision"] == args.expected_live_revision,
                    "Live baseline differs from the requested release")
            candidate = image_identity(args.image, args.revision)
            result = cutover(PROD, args.operation, candidate, current)
        else:
            result = rollback(PROD, args.operation, args.restore_database)
    print(json.dumps(result))


if __name__ == "__main__":
    try:
        main()
    except (ReleaseError, subprocess.SubprocessError, OSError, ValueError, sqlite3.Error) as exc:
        # Diagnostic messages are controlled above. Third-party errors may include
        # configuration, file names or credentials.
        print(str(exc) if isinstance(exc, ReleaseError) else type(exc).__name__, file=sys.stderr)
        sys.exit(1)
