# Stable Tdarr networking

## Goal

Media Fidelity Control and Tdarr must communicate over a stable container DNS name. Do not persist a webhook target that contains a container-private IP: that address can change when either container is recreated.

The supported Compose topology uses one persistent user-defined bridge named by `MEDIA_CONTROL_NETWORK` (default: `media-codec-control`). The dashboard registers the DNS alias `media-codec-dashboard` on that network.

## One-time network setup

Create the user-defined bridge once before the first Compose deployment. Keep the network outside the Compose lifecycle so recreating or replacing the dashboard does not remove the shared transport boundary.

Example network name:

```text
media-codec-control
```

Attach all containers that need direct dashboard/Tdarr communication to this same network through their persistent Docker/Unraid configuration:

- `Media-Codec-Dashboard`
- the Tdarr server when it calls dashboard webhooks
- the Tdarr node when reporter code runs from the node rather than the server

Do not rely on a one-off attachment that the container manager will discard on recreation.

Treat this bridge as a trusted private transport boundary. A plain-HTTP reporter callback carries its shared-secret header in cleartext inside that bridge, so do not attach unrelated/untrusted containers or expose the bridge beyond the Docker host. Use TLS between trust zones.

## Stable endpoints

From a container on the shared network, prefer service/container DNS instead of an IP address:

```text
http://media-codec-dashboard:1211/api/webhooks/tdarr-quality
```

The webhook still requires the existing shared-secret header. Stable DNS changes only routing; it does not weaken authentication or CSRF/application controls.

For dashboard-to-Tdarr calls, use the stable Tdarr DNS name configured on the same network when available. Keep `ALLOW_INSECURE_INTEGRATION_URLS=false` unless the deployment intentionally accepts cleartext communication inside an isolated private Docker network and the risk is documented.

## Migration checklist

1. Ensure no operation depends on the old container-private IP before changing it.
2. Create or verify the user-defined network.
3. Persistently attach dashboard and the relevant Tdarr containers.
4. Verify DNS resolution in both directions without printing credentials.
5. Change the file-backed Tdarr reporter/webhook target to `media-codec-dashboard:1211`.
6. Run a read-only reachability check first.
7. Recreate the dashboard once and verify that the DNS endpoint still resolves.
8. Recreate or restart the relevant Tdarr container when operationally convenient and verify the same endpoint again.
9. Only then remove rollback copies that reference the previous private-IP route.

## Failure policy

- DNS failure: stop and restore the previous known-good endpoint; do not requeue media as a networking test.
- Authentication failure: fix the secret/header configuration; never bypass webhook authentication.
- Dashboard unavailable: Tdarr quality reporting must fail visibly and retry only through the bounded idempotent reporter transport.
- Active encode: do not modify managed Flow documents merely to validate networking.

## Unraid note

The repository's generic Compose profile declares the shared network as external so its lifecycle is independent from the application stack. On Unraid, create/select the same custom Docker network and persist it in each relevant container template. The shipped XML remains a portable baseline; production operators should select the shared custom network rather than depending on Unraid's default `bridge` network when cross-container DNS is required.
