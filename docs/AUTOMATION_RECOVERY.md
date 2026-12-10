# Automation recovery contract

## Purpose

This document defines what happens when Tdarr admission is blocked by storage or worker state. It separates automatic dashboard recovery from operator-owned Tdarr node state.

## Storage recovery

- The automation scheduler runs at `TDARR_AUTO_QUEUE_INTERVAL_MS` (default 60 seconds; allowed range 30 seconds to 60 minutes).
- Every run re-measures `TDARR_STORAGE_PATH` before any remote readiness or queue mutation.
- Admission requires at least `TDARR_MIN_FREE_BYTES` (default 250 GiB) and, before claiming a batch, enough additional free space for the accepted batch reserve.
- When storage is below the requirement, the run ends fail-closed with status `attention` and submits nothing.
- After free space recovers, a later scheduler tick can proceed automatically without toggling automation off/on, provided every other gate is green.

## Node and worker recovery

Storage recovery does **not** unpause a Tdarr node and does not alter worker limits. A node with `nodePaused=true` is excluded from usable capacity; when all nodes are paused or have zero configured transcode workers, automation stops with `Tdarr heeft geen actieve verwerkingsworker`.

This is intentional. A manual node pause can represent maintenance, GPU pressure or another operator decision, so storage becoming healthy is not sufficient proof that the pause may be reversed.

After a node was deliberately paused and storage headroom has been restored, perform a fresh read-only preflight and explicitly return the intended Tdarr node/worker configuration to service once. From then on, ordinary future storage-floor blocks recover automatically as long as the node itself remains available.

## Other gates that still apply

When only GPU transcode capacity is available and the configured GPU monitor
reports no usable device, automatic admission stops before candidate selection
or a queue write. A configured worker is not proof of working NVIDIA hardware.
A later healthy tick can recover without changing worker limits. No GPU reset,
container restart or retry of historical errors is performed by this gate.

Admission waits at most five seconds for an in-progress quality projection.
UI reads remain immediate. Timeout, changed source revisions and audit evidence
older than six hours still block submission.

Automatic submission also requires:

- automation enabled;
- the current maintenance window active;
- Tdarr reachable;
- required quality-reporting Flows ready;
- a non-stale quality workspace;
- at least one usable worker;
- current generation/source/quality eligibility;
- per-collection and global active-job limits;
- a second storage measurement immediately before batch claim.

No historical bulk retry, Flow mutation, Arr profile mutation, media move/delete or quality-threshold relaxation is implied by storage recovery.

## Host resource guard

The host resource guard is separate from dashboard admission. It suspends only guard-owned native media processes under resource pressure and resumes only those processes when its own recovery conditions are met. It does not change Tdarr's persisted `nodePaused` flag or worker limits.
