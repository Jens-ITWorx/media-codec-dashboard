# Release executor

`project_release.py` performs only the image switch for Media Codec Dashboard on a single Docker host, using the local Docker Engine and the existing Compose deployment. Release and rollback use images that are already present, addressed by their full image ID; the executor never pulls images during a switch. The running application keeps its own mounted configuration and file-backed secrets. The executor checks public readiness and the revision reported by the process, without tokens.

The host paths in `project_release.py` follow the Unraid appdata layout (`/mnt/user/appdata/media-codec-dashboard`, `/mnt/cache/appdata/...`). Adjust them for another layout.

## Configuration

| Variable | Purpose |
| --- | --- |
| `MCD_RELEASE_HOST_IP` | Required. The host address that publishes port `1211`. The executor refuses to inspect or switch without it, and verifies the live port binding against it. |

## Procedure

1. Verify the runtime with `python3 project_release.py inspect` and keep the result privately. Build a local image from a Git archive of the reviewed source with `docker build --build-arg APP_REVISION=<full-revision> -`. Record the full OCI revision and the full local `sha256:` image ID. Do not change the live Compose configuration or ingress.
2. Run the isolated rehearsal on the host: `python3 project_release_rehearsal.py --image <image-id> --revision <revision> --proof <unique-id>`. It checks the schema of the real production database, starts the candidate image with a synthetic database and start-up fixtures on an internal bridge network with separate mounts, tests readiness from a second container through the service alias, completes a test job and switches back to the previous image. Evidence stays in the private `release-rehearsals` directory.
3. Run the tested executor from a root-owned installation on the host. The project lock at `/mnt/cache/appdata/media-codec-dashboard/release/release.lock` serialises release and rollback for this application.
4. Release with `python3 project_release.py release --operation <id> --image <candidate-image> --revision <candidate-revision> --expected-live-image <live-image> --expected-live-revision <live-revision>`. The previous image is kept as a SHA-256-checked archive and an online SQLite backup is taken. A different bind, ingress, runtime setting, unexpected image ID, held project lock or changed migration file blocks the switch. If readiness fails, the executor restores the previous image.
   - **Migrations.** A candidate may add migrations, but only after every live one; an applied migration never changes, and the live database must hold exactly the running image's set. Such a release stops the live version first, so the backup is the last state it wrote, then starts the candidate, which migrates. If the candidate does not become ready, the executor stops it, puts that backup back (checksum-checked, `quick_check`, stale `-wal`/`-shm` removed, owner and mode kept) and starts the previous image. The rehearsal exercises the same path on its private copy and checks that rollback removes the new migrations.
   - **Environment.** The image's environment, entrypoint and command must stay the same; a new setting needs a default in code. Setting it on the host (`.env`, Compose) is a separate change of the host configuration.
5. Roll back the same operation with `python3 project_release.py rollback --operation <id>`. Image, process, mounts and readiness are verified again. Rollback leaves the current SQLite database and job files on the same mount; the backup copy is separate recovery evidence. A release that added migrations refuses a plain rollback: `--restore-database` stops the current version, puts the pre-release backup back and starts the previous image. That discards every write since the release, which is why it must be asked for.

A build or merge alone is not a deployment: only the verified image, container, process and API revision plus health/readiness on port `1211` confirm a release.

## Tests

Run `npm run test:deployment-recovery`. Cases that need root on POSIX are skipped elsewhere.
