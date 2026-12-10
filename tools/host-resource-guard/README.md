# Heartbeat-preserving Tdarr pressure guard

The Unraid Host_Resource_Guard froze `tdarr_node` with `docker pause`. At more than 300 seconds without node heartbeats, Tdarr removed the active item from staging. Resuming FFmpeg then wasted the entire encode: completion failed with missing `flowPluginStates` and missing temporary output. This occurred twice for the same title on 2026-09-09, confirmed against host, server and node logs.

The replacement suspends only native media processes inside that container with SIGSTOP. Tdarr's Node.js processes remain running. A one-second watcher finds native processes started after pressure begins. Recovery resumes only processes owned by this guard. PID file descriptors, process start time, boot identity and container cgroup prevent signalling reused PIDs or other containers. Already externally stopped processes are not adopted. State is written before STOP; failed recovery keeps it for retry.

Temperature, RAM, swap, CI draining, resource ceilings and recovery thresholds in the existing host script remain unchanged. This does not release already allocated memory (neither did container freezing), guarantee a final quality pass, or extend analysis deadlines. A sufficiently long pause can still reach the existing bounded analysis timeout. No media or quality policy is modified.

## Validation and installation

Run the Linux unit suite with `npm run test:host-guard`. Windows skips the Linux-specific tests. `integration_test.py` runs on the Docker host using the existing Tdarr image, a read-only isolated container, a tiny tmpfs, no network/GPU/media mounts, and a sleep executable named ffmpeg. It verifies stopped native work and a live control heartbeat for more than 300 seconds, then verifies recovery. It removes only its uniquely named test container.

Copy this directory to a private staging directory on Unraid. Run `python3 install.py` for preflight, then `python3 install.py --apply`. The installer pins the reviewed existing guard SHA, holds its execution lock, preserves backup copies, and updates both persistent and scheduled scripts. It rejects changed scripts and an unowned Docker pause. An existing guard-owned freeze is migrated by stopping native work before thawing the container, preserving pressure protection. The helper is installed next to the persistent guard; transient process ownership lives under `/var/run/tdarr-process-guard`.

Rollback: while holding the guard lock, first run the installed helper with `resume` and verify its state is inactive; then restore both guard script copies from the private deployment backup. Never restore the Docker-freezing guard while native processes remain stopped. Changing the guard later requires reviewing its updated content and expected hash rather than bypassing the installer assertion.

## Stall watchdog

ffmpeg 7.1 can deadlock at end of stream: every thread waits on a futex, CPU and I/O stop, and Tdarr keeps the worker at for example 99.87 % indefinitely, because its ffmpeg step has no timeout. This happened on 2026-10-26 and twice on 2026-10-29 with the night SVT-AV1 pass and blocked the night window. A deadlocked ffmpeg still writes its status line to Tdarr's pipe, so `rchar`/`wchar` keep rising; only storage I/O and CPU show that it stopped.

`tdarr_stall_watchdog.py` runs every 5 minutes. It watches only `ffmpeg`/`tdarr-ffmpeg` processes in the `tdarr_node` cgroup that are in state `S`. When CPU time rises by less than 2 seconds and the storage counters (`read_bytes`, `write_bytes`) stay exactly the same for 15 minutes, it sends SIGKILL through the guard's pidfd identity check. SIGKILL and not SIGTERM, so ffmpeg cannot finalize a truncated output file. Tdarr then records a transcode error; the original stays untouched, and a second pass can be offered once more through the existing requeue path.

Not touched: running (`R`), disk-waiting (`D`) or stopped (`T`) processes, ffprobe, ab-av1 and the Node.js control plane. While the pressure guard has paused native work, the watchdog does nothing and resets its observation; it holds the same lock as the guard. Endings go to syslog under `tdarr-stall-watchdog` and into `/var/run/tdarr-process-guard/stall.json`.

Installation on Unraid: `python3 install-stall-watchdog.py` (preflight: installed guard helper equal to this release, dry run) and then `--apply`. That writes the watchdog next to the guard helper and adds the User Script `Tdarr_Stall_Watchdog` (`*/5 * * * *`), with a backup under `media-codec-dashboard-release-backups/stall-watchdog-*`. Rollback: remove the schedule line and the User Script from that backup.
