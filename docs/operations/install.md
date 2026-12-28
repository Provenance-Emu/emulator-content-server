# Install

## Local

Install Node.js 22.22.2 and pnpm 10.30.1, then build the server and interface:

```sh
pnpm install --frozen-lockfile
pnpm bundle
node dist/server/dist/src/main.js serve --data ./content-data --name "Living Room"
```

Open [http://127.0.0.1:8473/ui/](http://127.0.0.1:8473/ui/) to finish setup and add a collection. `serve` initializes a new data directory automatically. `init` is available separately for scripted setup; it creates the SQLite database, blob directories, and `bootstrap.token` with mode `0600` where the platform supports it.

`pnpm bundle` creates `dist/server` with production dependencies and the built interface. Copy that entire directory to another location on a compatible Node.js host and run `node /path/to/server/dist/src/main.js serve --data /path/to/content-data`; the source checkout and pnpm are not needed there. Use a fresh output directory, or select one with `pnpm bundle /path/to/output`. Keep the data directory outside the bundle so replacing the application preserves your collection.

For development in a checkout, run `pnpm build && pnpm ui` followed by `pnpm ecs serve --data ./content-data`, or use `pnpm dev`. The CLI finds bundled assets first, then the checkout's web build. `--ui <directory>` selects another interface build; `--ui none` disables it. `pnpm test:bundle` builds and checks the deployed CLI, `/health`, `/ui/`, and its referenced JavaScript and CSS assets from an isolated temporary directory.

Additional blob directories are registered with `ecs locations`. See [Storage locations](storage-locations.md). To start the process at login, see [Service](service.md).

Advertise on the LAN after setup:

```sh
ecs serve --data ./content-data --host 0.0.0.0 --advertise
```

Before bootstrap, a non-loopback bind also needs `--allow-lan` or `ECS_ALLOW_LAN=1`.

## Docker

```sh
docker compose up --build
```

The image uses the same portable bundle and includes the interface. Open [http://127.0.0.1:8473/ui/](http://127.0.0.1:8473/ui/). The published sample binds host port 8473 to loopback and persists `/data` in a named volume. When setup asks for the bootstrap token, read it privately with `docker compose exec content-server cat /data/bootstrap.token`; daemon logs omit it. Mount a collection beside `/data` and register that path; the image does not copy it.

Docker presents a published connection as a private bridge address. The sample therefore publishes loopback only. A cloud VM that publishes the port on every interface must set access mode `token` and start with `--public --tls-terminated` behind a TLS proxy. See [Container install](../workstreams/container-install.md).

## Quotas

`ECS_MAX_UPLOAD_BYTES` and `ECS_MAX_LIBRARY_BYTES` override the defaults of 32 GiB per upload and 512 GiB per library.

## Remote access and public TLS

For access away from home, use the [VPN and reverse-proxy guide](remote-access.md).
Select `token` access mode before remote deployment and bind to the server's VPN
address, or keep a same-host reverse-proxy backend on loopback:

```sh
pnpm ecs serve --data ./content-data --host 127.0.0.1 --public --tls-terminated
```

Put an HTTPS reverse proxy with a certificate in front of that private backend.
`--public` disables socket trust even on loopback, so a proxy cannot inherit owner
access. `--tls-terminated` records the operator's assertion; ECS still speaks HTTP
and does not mint a certificate. Forwarded address headers do not grant trust.

See [Secure address](secure-address.md) for HTTPS on the home network, so browsers can install the interface as an app.

## mDNS

`--advertise` publishes `_pvcontent._tcp`. The TXT record contains `id`, `v`, `tls`, `pair`, and `name`.

## Content roots

Record the folders that already hold a collection. Nothing is copied and nothing inside a root is ever written. The web interface can browse the server's folders to find one, which is the only way to pick a path when the browser is on a different machine.

```sh
ecs roots add --data ./content-data --path /Volumes/Games --label Games
ecs roots list --data ./content-data
ecs roots remove --data ./content-data --id <rootId>
```

On a Mac signed in to iCloud, the folder chooser lists **iCloud Drive** and **Provenance in iCloud**, **iCube in iCloud** and **iFly in iCloud** when those apps have put files there. They are ordinary folders under `~/Library/Mobile Documents`, which is hidden and hard to reach by browsing. A game that iCloud has not downloaded to that Mac is listed but is only a placeholder: the server will not read it, so it cannot be played, checked or matched to saves until macOS has the file. In Finder, choose **Download Now** or **Keep Downloaded** on the folder, or turn off **Optimise Mac Storage**.

### Games on a NAS or another computer

On a Mac, the server can connect a shared folder itself. During setup, or under **Settings → Libraries**, open **My games are on a NAS or another computer**, enter the share as `smb://nas.local/games` with the name and password it needs, and choose **Connect and add**. The share is connected, added as a games folder, and reconnected each time the server starts and whenever it drops, so nothing has to be opened in Finder after a restart.

The sign-in is kept in `network-shares.json` in the data folder, readable only by the account that runs the server. It is never returned by the API, logged or written to the catalog, and a name or password typed into the address itself is refused. **Forget sign-in** removes it and leaves the folder and its games in the library. A share that cannot be reached is shown as not connected with the reason, and nothing is saved when the first connection fails.

The server asks macOS to connect the share for the signed-in user, so the Mac must be logged in. On Windows and Linux, and in a container, connect the share with the operating system and add its folder; `features.networkShares` in `GET /api/v1/capabilities` is absent there and the interface does not offer the form. The operations are owner-only at `/api/v1/network-shares`.

A root must be an absolute path to an existing directory, must sit outside the data directory, and may not overlap a root already saved. The real path is recorded, so the listed path can differ from what you typed when the folder is reached through a symlink. Local changes appear in the audit log as the `cli` actor; the same operations over HTTP are owner-only at `/api/v1/roots`.

## Upgrades

The catalog records every applied schema version in `schema_migrations`. Opening the database runs the migrations this build knows and has not applied yet, each in its own transaction, so an upgrade needs no separate command. Rows already in the catalog are preserved.

A database written by a newer build is refused with a schema error rather than opened, because this build cannot know which statements it is missing. Downgrade by restoring a backup, not by pointing an older build at a newer data directory.
