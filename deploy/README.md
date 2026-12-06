# VPS deployment

The production application runs in the Docker container `kafcord`, built from
`/opt/kafcord/current`. Persistent state lives under `/opt/kafcord/shared`, and
the application listens on `127.0.0.1:3201` behind Nginx.

Public host: `kafcord.kafly.com.br`.

## Application container

The production application runs from `deploy/compose.production.yml`. Nginx keeps
proxying `127.0.0.1:3201`; only the Node application moved into Docker. Persistent
state remains on the host under `/opt/kafcord/shared` and is bind-mounted into the
container. The image uses Node 24, runs as the unprivileged `node` user, drops Linux
capabilities, uses a read-only root filesystem, and exposes a health check.

Nginx accepts up to 11 MiB of multipart request data so the application can enforce
the exact 10 MiB file limit after multipart framing. Compressed request bodies are
rejected with `415`; KCord clients do not use them, and this avoids exposing the
JSON parser's decompression path.

From a prepared release directory:

```bash
docker compose -f deploy/compose.production.yml build
docker compose -f deploy/compose.production.yml up -d
docker compose -f deploy/compose.production.yml ps
```

Before the first container start, `shared/data` and `shared/uploads` must be writable
by UID/GID `1000:1000`. Back up both directories before changing ownership or
switching from PM2. Keep the previous release and PM2 definition available until
the public health and smoke checks pass.

## Discontinuing the service (reversible)

`KAFCORD_SHUTDOWN=1` turns the server into a farewell-only server: the client is still
served and shows the closing message, while accounts, the API, files, downloads and
real-time connections are refused (`410`, or `service_discontinued` on Socket.IO).
`/api/health` keeps answering, with `discontinued: true`. Nothing is deleted: the
database, uploads and backups stay as they were.

```bash
# On: add KAFCORD_SHUTDOWN=1 to the shared .env, then recreate the container
# (a plain restart does not reread the env file).
docker compose -f deploy/compose.production.yml up -d --force-recreate

# Off (bring the project back): remove the line, or set it to 0, and recreate again.
docker compose -f deploy/compose.production.yml up -d --force-recreate
```

No new image is needed to switch either way. Verify with `npm run test:shutdown`.
To close for good, also stop the nightly backup and decide what happens to
`shared/data` and `shared/uploads`: the flag does not remove any user data.

## Nightly backup

`deploy/backup/` copies the database (with SQLite's backup API, then an integrity
check), `shared/uploads/` and `shared/data/soundboard/` every night at about 04:15
into `/opt/kafcord/shared/backups/auto/<date-time>/`, readable only by root, and
keeps the last 14. The copies are on the same disk, so copy them elsewhere to
survive the loss of the server. Install it once on the host:

```bash
install -D -m 755 deploy/backup/kcord-backup.sh /opt/kafcord/bin/kcord-backup.sh
install -m 644 deploy/backup/kcord-backup.service deploy/backup/kcord-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now kcord-backup.timer
```

Run one now: `systemctl start kcord-backup.service`. Logs:
`journalctl -u kcord-backup`.

To restore, stop the container, replace `shared/data/kafcord.sqlite` with the
unpacked copy (removing its `-wal` and `-shm` files), unpack `uploads.tgz` into
`shared/` and `soundboard.tgz` into `shared/data/`, keep owner `1000:1000`, and
start the container.

## Server bandwidth metrics

The owner panel shows the server's total bandwidth in two parts:

- **App:** the app reads its container's `eth0` counters every minute. This covers
  the site, API, Socket.IO, uploads, downloads, installers, and outbound calls.
- **Voice/video relay:** coturn runs on the host, so `deploy/relay-traffic/` counts
  its ports (3478 and 49160-49200 on `eth0`) with an nftables table that only counts
  and never drops. A systemd timer writes the totals to
  `/opt/kafcord/shared/data/relay-traffic.json` every minute.

Direct (peer-to-peer) calls do not touch the server and are not counted. Install
the relay counter once on the host:

```bash
install -D -m 755 deploy/relay-traffic/kcord-relay-traffic.sh /opt/kafcord/bin/kcord-relay-traffic.sh
install -m 644 deploy/relay-traffic/kcord-relay-traffic.service deploy/relay-traffic/kcord-relay-traffic.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now kcord-relay-traffic.timer
```

## Docker network repair after upgrades

On 2026-10-31 an automatic Docker upgrade restarted the daemon, and two Compose
networks came back without their NAT/FORWARD rules. Their containers lost internet
access, so every new Discord login failed with `fetch failed` while open sessions
kept working.

`deploy/docker-network-repair/` runs a check about 60 s after every Docker daemon
start. It only recreates (`docker compose down` + `up -d`) the Compose projects
whose bridge network is missing its rules, so normal restarts cause no downtime.
Install it once on the host:

```bash
install -D -m 755 deploy/docker-network-repair/kcord-docker-network-repair.sh /opt/kafcord/bin/kcord-docker-network-repair.sh
install -m 644 deploy/docker-network-repair/kcord-docker-network-repair.service /etc/systemd/system/
install -D -m 644 deploy/docker-network-repair/docker-network-repair.conf /etc/systemd/system/docker.service.d/network-repair.conf
systemctl daemon-reload
```

Check without changing anything: `/opt/kafcord/bin/kcord-docker-network-repair.sh --dry-run`.
Logs: `journalctl -u kcord-docker-network-repair`.

Current public URL: `https://kafcord.kafly.com.br`. HTTPS is active through a
Let's Encrypt certificate, and HTTP redirects permanently to HTTPS.

DNS record:

```text
Type: A
Name: kafcord
Value: <SERVER_PUBLIC_IP>
TTL: 300 (or automatic)
```

Certificate renewal uses the configured ACME webroot:

```bash
certbot certonly --webroot -w /var/www/letsencrypt -d kafcord.kafly.com.br
```

The Discord Developer Portal redirect must be exactly:

```text
https://kafcord.kafly.com.br/auth/discord/callback
```
