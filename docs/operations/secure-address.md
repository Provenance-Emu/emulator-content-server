# Secure address (HTTPS on the home network)

Browsers only let a page install as an app (Safari's Add to Dock and Add to Home Screen with offline support), keep an offline copy, or use several device features when the page is at an `https` address, or at `http://localhost` on the server's own computer. A server opened from another device at `http://studio.local:8473` gets none of that.

## What the server does

When `serve` listens on a non-loopback address (for example `--host 0.0.0.0`) and is not `--public`, it also opens **HTTPS on port 8443** beside the plain port (8444 if `--port 8443` already took 8443).

- **The plain port does not change.** `8473` keeps serving plain HTTP. Provenance, iCube, iFly, the Swift and TypeScript clients, WebDAV, and third-party clients keep working without any change. Discovery TXT records are unchanged.
- **Own local authority.** On first start the server makes a certificate authority in `<data dir>/tls/` (keys `0600`) and issues a server certificate for `localhost`, the computer's `.local` names, and its home-network addresses. The authority carries name constraints for `.local`, `localhost`, and private or link-local addresses. The extension is non-critical so every client accepts the chain, which means enforcement is up to the client: one that enforces name constraints accepts this authority for nothing else. If the stored authority files cannot be used (including a key without its certificate or the other way round) or the authority has expired, the server sets them aside as `.bak` files beside the new ones and logs a warning; a file it cannot read (for example a permission error) stops the secure address instead of replacing the authority. The server certificate lasts 397 days (Apple's limit is 825), is renewed automatically 30 days before expiry, and is reissued when the computer's names or addresses change. The authority itself is kept, so devices only trust it once until it expires after ten years.
- **Setup downloads, no sign-in needed:** `/setup/secure-access.mobileconfig` (iOS, iPadOS, macOS profile) and `/setup/secure-access.cer` (DER, everything else). Both return 404 when there is no secure address.
- **Capabilities:** `GET /api/v1/capabilities` gains an optional `secureAccess` object (`port`, `profilePath`, `certificatePath`, `fingerprint`, and `names`, the host names and addresses the certificate covers). The web interface uses it to show setup steps under Settings › This browser, and opens the secure address at a covered name when the page was reached by another one: a home-network address the server holds first, with its `.local` name offered beside it, since a device that reached the server by a DNS alias may not resolve `.local`. `serve` prints the same choice at start-up, with the other covered names as alternatives. Both downloads are in the OpenAPI document.
- **Redirect, browser pages only.** The plain port answers a browser page request for `/ui/` with a 307 to the secure address only when the browser has already opened the secure address under the current authority (it holds the `ecs-secure` cookie that address sets, which names the authority), is not on the server's own computer, and used a host name the certificate covers. Open `/ui/?plain=1` to stay on the plain address and clear that cookie, for example after removing the profile from a device. API routes, WebDAV, assets and every non-browser client are never redirected, and a browser that does not trust the certificate yet is never sent to a warning page.

Moving from `http` to `https` is a new origin to the browser, so you sign in once more there.

Dolphin's isolated player still runs only in a browser on the server's own computer. Opened at `https://localhost:8443`, its companion listener uses `https://127.0.0.1:<random port>` with the same certificate (which covers `127.0.0.1`), because an `https` page cannot frame an `http` one.

## Share only HTTPS with Safari

For a server that listens on loopback, add `--https-host 192.168.1.20` to the existing `ecs serve` or `ecs service install` arguments. Substitute the server computer’s private IPv4 address. Finish owner setup first and review the network access policy. The HTTPS port serves the entire server under that policy, including any password-free LAN browsing. HTTP stays on loopback. A DHCP address change requires updating the flag.

1. On the server computer, open `http://127.0.0.1:8473/setup/secure-access.mobileconfig` and AirDrop the downloaded profile to the iPhone or iPad. Adjust the port for a custom installation.
2. Check the fingerprint against the server computer before trusting the profile. Follow the iPhone trust steps below.
3. Open `https://192.168.1.20:8443/ui/` with the substituted address and choose **Share › Add to Home Screen**. The desktop library shows the address under **Settings › Safari web app**.
4. In the installed web app, open **Settings › This browser › Emulation on this device**. The feature check opens `/play/?features` with the player’s isolation headers, without loading a game. The switches permit threaded cores and Flycast discs above 512 MiB (up to 2 GiB) on this origin. Both default to on. Browser support and core requirements still apply. SIMD and Memory64 detection does not change the compiled emulator or grant extra device memory.

## Options

| Flag | Environment | Effect |
| --- | --- | --- |
| `--https-host IP` | `ECS_HTTPS_HOST=IP` | Bind HTTPS to one private IPv4 address alongside loopback HTTP. Incompatible with public mode and disabled HTTPS. |
| `--https-port N` | `ECS_HTTPS_PORT=N` | Use port N for the secure address. N must differ from `--port`. |
| `--no-https` | `ECS_HTTPS=0` | Do not open a secure address. |

`ecs service install` records these flags when given.

There is no option to add names to the certificate. It covers only what the server finds on the computer it runs on: `localhost`, that computer's host name as a `.local` name, and the home-network addresses of its own network interfaces.

## Docker

On the sample's default bridge network the container has its own host name and its own `172.x` address, so those are what the certificate covers. The host computer's LAN address and `.local` name are not in it, and a phone or another computer that opens `https://<host address>:8443` fails the browser's name check even after trusting the authority. Publishing `8443` from a bridge-networked container does not fix that.

To use the secure address from other devices, run the container with host networking (Linux only; Docker Desktop on macOS and Windows runs containers inside a VM, so the container still sees the VM's interfaces). The container then shares the host's interfaces and host name, and the certificate covers the host's addresses and `<host>.local`:

```yaml
services:
  content-server:
    network_mode: host # replaces the ports: list, which host networking ignores
```

With host networking the server listens on the host's LAN directly, on `8473` as well as `8443`, the same as running `serve --host 0.0.0.0` without Docker, and sees each device's real address instead of the bridge's. Keep the bridge network and loopback-only publishing if the server should stay on the host computer; there `http://localhost:8473` already counts as secure to the browser, so the secure address adds nothing.

## Trust it on a device

**iPhone or iPad**

1. In Safari, open `http://<server>.local:8473/setup/secure-access.mobileconfig` and tap **Allow**.
2. Open **Settings › Profile Downloaded** and tap **Install**.
3. Open **Settings › General › About › Certificate Trust Settings** and turn on the switch for the server.
4. Open `https://<server>.local:8443/ui/`, sign in, then **Share › Add to Home Screen**.

**Mac**

1. Open the same profile address in Safari, then double-click the downloaded profile.
2. Open **System Settings › General › Device Management** (Privacy & Security › Profiles on older macOS) and install it.
3. Open `https://<server>.local:8443/ui/`, sign in, then **File › Add to Dock**.

Compare the fingerprint the server prints at start-up (and shows in Settings › This browser) with the one the device shows before trusting it.

Removing the profile, or deleting `<data dir>/tls/`, revokes the trust; deleting the folder makes a new authority that devices must trust again.
