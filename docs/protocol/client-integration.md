# Connect an emulator to Emulation Server

Browse the [public Swagger reference](https://provenance-emu.com/emulator-content-server/api/) for current examples. To make requests, open `/docs/` on the server, for example [the local API reference](http://127.0.0.1:8473/docs/). Swagger UI reads `/openapi.yaml` from that same server, so the reference tracks the installed build. The [contract on main](https://raw.githubusercontent.com/Provenance-Emu/emulator-content-server/main/packages/protocol/openapi/openapi.yaml) tracks development. Pin a commit or use the installed server's contract when generating a client for a specific build.

The contract uses OpenAPI 3.1.2. OpenAPI 3.2.1 is the newer specification, but the pinned generator cannot validate this contract as 3.2.1. The wire API is still `/api/v1`. See the [OpenAPI specification versions](https://spec.openapis.org/oas/) and [protocol versioning](versioning.md).

## Discover a server on the LAN

When the server runs with `--advertise`, browse `_pvcontent._tcp` and resolve the Bonjour service's host and port. TXT provides the server UUID (`id`), protocol major (`v=1`), display name (`name`), operator-declared TLS termination (`tls=0|1`), and bootstrap state at startup (`pair=0|1`). When the separate LAN HTTPS listener is active, optional TXT fields `https` (port) and `httpsHost` (certificate-covered address or name) identify it. Prefer that HTTPS origin after normal certificate validation, and confirm its protocol and identity before pairing or sending credentials. Bonjour records and plain HTTP capability responses are discovery hints and cannot establish certificate trust. For an already configured remote HTTPS proxy, continue using the proxy origin; its LAN address may be unreachable. Allow a manual origin when the proxy listens at a different address. Device PIN pairing is available after bootstrap on servers with the web UI. Use the HTTP response to determine whether pairing is needed or available.

For a new Bonjour selection, try the resolved host on the advertised HTTPS port first, then the optional certificate name. Fetch `/api/v1/capabilities` without credentials, cookies or redirects. Require normal platform TLS validation, protocol major 1 and a matching `serverId` UUID. For an existing HTTP origin, use the same host and the port from its public `secureAccess` record. Never transfer a stored credential to another hostname based on a discovery hint. Older servers without UUIDs can upgrade on the same hostname when both listeners report matching ports and authority fingerprints. The fingerprint is a consistency check only. Preserve HTTP consent rules if the probe fails and never replay a failed HTTPS operation over HTTP.

The Swift client exposes `ContentServerHTTPS.preferred(_:id:https:httpsHost:)` for discovery and a per-connection `ContentServerHTTPS().endpoint(for:)` for saved origins. Keep the saved origin as the key for credentials and local history when the transport changes.

## Browse and download a game

1. An operator sets up the server and adds games by scanning a folder into a library or uploading them. The client can call `GET /api/v1/capabilities` before signing in and check `protocol.major` and feature flags.
2. Use an authorized read-scoped device token or sign in with `POST /api/v1/auth/login`, sending JSON with `username` and `password`. Send the returned `token` as `Authorization: Bearer <token>` on subsequent requests. Store it in the platform credential store and use HTTPS for remote connections. In Swagger UI, enter the token in **Authorize**. The page keeps it in memory for that session.
3. Call `GET /api/v1/browse-libraries`. Use an ID from `items` to call `GET /api/v1/browse` with `libraryId` and `category=games`. Add `systemId` to narrow the list. Send `nextCursor` verbatim with the same filters until it is `null`.
4. For an `entityType` of `item`, call `GET /api/v1/items/{itemId}/manifest` and download the required files from their `contentPath` values. Keep the manifest's relative layout in a contained local staging directory and verify each file's SHA-256 before launching. For `source`, use `source.contentPath` for the original file. For an `asset`, use `/api/v1/files/{assetId}/content`. Resolve every content path against the configured server origin before attaching the token.

Password sessions default to 12 hours. On a trusted device, a user can opt in to a longer session by sending `rememberMe: true` with an HTTPS login. The server issues up to 30 days, subject to configured limits. Plain HTTP keeps the ordinary lifetime. Use the returned `expiresAt` even on older servers. A restart preserves the session in the same catalog. Browser sign-ins stay scoped to the original scheme, host and port. Signing out revokes the session.

`POST /api/v1/auth/local` is for the desktop app on the computer that runs the server. It needs a key from the server's data folder and a loopback connection; an app on a phone, a TV, or another computer cannot use it and should not offer it, whatever `features.localOwnerSignIn` says.

For example, with `ECS_TOKEN` already set, use `curl` to list libraries and find Atari Jaguar cartridges. Replace `LIBRARY_ID` and `SOURCE_ID` with values from the responses.

```sh
base=http://127.0.0.1:8473
printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- "$base/api/v1/browse-libraries"

printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- --get "$base/api/v1/browse" \
    --data-urlencode 'libraryId=LIBRARY_ID' --data-urlencode 'category=games' \
    --data-urlencode 'systemId=com.provenance.jaguar'

printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- --output cartridge.part \
    "$base/api/v1/sources/SOURCE_ID/content"
```

Send `Accept-Encoding: br, gzip` (URLSession and browsers do this on their own). JSON listings over 1 KiB come back compressed; file content never does, so byte ranges always refer to the stored bytes. When a request fails with a `5xx`, wait for the `Retry-After` the server sent, or a short doubling pause, before trying again.

Stream large downloads to disk. To resume, send `Range: bytes=<local size>-` and `If-Range` with the saved ETag. Append only on `206` with a matching `Content-Range` start. A game file that has not changed for a couple of seconds has a strong ETag, so a dropped download continues where it stopped, and a `URLSession` download task produces resume data for it. A file written in the last moment has a weak ETag and always comes back whole. On `200`, replace the partial file. On `416`, inspect `Content-Range` or request `HEAD` before deciding whether to restart. HTTP problems use `application/problem+json`. Report the request ID when available and keep credentials out of logs.

For NAOMI and NAOMI 2 GD-ROM games, browse `com.provenance.naomi` or `com.provenance.naomi2`, then read `/api/v1/sources/{sourceId}/group`. A scanned `cart.zip` with a `cart/gdrom.chd` companion returns both files in that layout, with the ZIP first. Check `error`, require local availability for every member, and stage both downloads before registering the ZIP. Each member downloads through `/api/v1/sources/{id}/content`. Flycast clients should validate the expected GD-ROM name against their game metadata. Uploaded items use the existing v1 manifest with two required ROM assets, whose `relativePath` values are `cart.zip` and `cart/gdrom.chd`. The server preserves paths supplied on upload and does not infer a missing asset in a newly created item.

## Find a BIOS file

A player that needs a BIOS it does not have asks the file list for it by name: `GET /api/v1/sources?kind=bios&name=naomi.zip`. `name` is the exact file name, compared without case. `kind` takes any asset kind. Both filters apply before a file is checked on disk, so the request does not stat the whole collection the way an unfiltered list does. Download the match through its `contentPath`, with the same Range rules as a game.

The scanner files a BIOS as `bios` when its name starts with `[BIOS]`, when it sits under a `bios`, `bioses` or `firmware` folder, or when it is one of the names in `firmwareNames` (`packages/storage/src/scan.ts`). That list includes the arcade sets Flycast loads by name (`naomi.zip`, `naomi2.zip`, `awbios.zip`, `segasp.zip`, `hod2bios.zip`, `f355bios.zip`, `f355dlx.zip`, `airlbios.zip`) and `dc_flash.bin`, so they are firmware wherever they sit and no longer appear among the games. A file indexed before a name was added keeps its old kind until the folder is scanned again. `bios` is a restricted kind: a guest sees it only with `share_restricted`.

## Show a library with covers

A game grid needs one request per page and no ROM downloads. Each `source` row in a `GET /api/v1/browse` page carries what a card shows:

- `title`: the matched game name. Fall back to `name`, the file name.
- `systemId`, `size`, `availability`: for the subtitle and for greying out a game whose drive is offline.
- `artworkPath`: present when a front cover is saved (`artworkAvailable` is also `true`). It is a server-relative path; `GET` it with the same Authorization header. The response has an `ETag` and `Cache-Control: private, no-cache`, so keep the image on disk and send `If-None-Match` next time; an unchanged cover answers `304` with no body.
- `artworkVersion`: the SHA-256 of that cover. Add it to the path as `?v=<artworkVersion>` and the answer carries `Cache-Control: private, max-age=31536000, immutable`, so the platform's HTTP cache (a browser, or a `URLSession` with a `URLCache`) keeps the cover and a return visit reads nothing. When the cover is replaced the listing carries a new value, which is a new URL. A value that no longer matches still returns the current cover, marked `private, no-cache`. The same `v` works on `/api/v1/files/{assetId}/content` with the asset's `sha256`, which is how an uploaded game's cover (`previewAsset`) is kept. Only pictures are kept this way; a game, save or system file is checked with the server every time whatever the request says. In an app that can switch accounts, empty the cache on sign-out (`URLSessionTransport.forgetKeptAnswers()` in the Swift client). The answer varies by `Authorization`, so a cache never hands one account's bytes to another. `v` is not a credential: access is decided first, exactly as without it.
- For a grid or a list, add `width=240`, `480` or `960` to that path (`?v=<artworkVersion>&width=480`). The answer is a copy no wider than that: a JPEG, or a WebP when the cover has transparency. It is never enlarged, and a cover the server cannot redraw comes back as saved, so read the `Content-Type` of the answer. Ask for about twice the width of a card in points. Use the path without `width` only where the full picture is shown.
- `details`: optional `publisher`, `developer`, `year`, `genre`, `region`, `language`, `description`. Fields are absent until a match is saved, so lay the card out without them.

`systemCounts` on the page gives the per-system totals for a sidebar. `GET /api/v1/systems` names each system and, where it helps, gives a `maker` (Nintendo, Sega, Sony, Arcade, Computers and so on) to group a long list by; a system without one belongs in a last "Other" group. Poll `GET /api/v1/changes` to learn that the library changed instead of re-reading every page. For a fresh library view, call `GET /api/v1/changes?cursor=now` before loading the data, then poll from the returned `nextCursor`. Use a saved cursor when resuming a sync that needs historical changes.

Covers are returned at their stored size (up to 8 MB, usually far smaller). Downscale on the device and cache the result. The Authorization header is required, so configure the image loader with a request modifier; a bare URL loader such as `AsyncImage` cannot fetch a cover.

### Load the whole library at once

When `capabilities.features.librarySnapshot` is true, a client that keeps the library on the device can skip paging. `GET /api/v1/browse/snapshot?libraryId=…` (or `unassigned=true`) returns every game in one answer:

```json
{"version": "4b0d2c1e9a7f3b5d6c8e0a1f2b3c4d5e", "libraryId": "library-demo", "category": "games", "itemCount": 2, "systemCounts": [{"systemId": "com.provenance.gamecube", "count": 2}], "items": [ … ]}
```

- `items` are the same rows as a `GET /api/v1/browse` page, sorted by name by default. Game rows this account has played also carry `lastPlayedAt`, and `playCount` and `secondsPlayed` where an app reported them. Covers and files still load on demand from each row's `artworkPath` and `contentPath`.
- `systemCounts` gives the filter pills; filter, search and sort on the device. The snapshot takes `category` (default `games`), `rootId` and `includeRomDownload`. With `features.indexedBrowse`, pass `search`, `sort`, `systemId` or comma-separated `systemIds` to narrow the response on the server. Snapshots reject `cursor`, `limit` and `played` with `400`.
- Send `Accept-Encoding: br, gzip` (URLSession does). A library of tens of thousands of games is a few MB compressed.
- The `ETag` header is the weak tag `W/"<version>"`: it names the JSON, whichever compression carried it. Keep the snapshot and its version, and send `If-None-Match: W/"<version>"` (or the header exactly as received) next time: an unchanged library answers `304` with no body. The comparison is weak, so `"<version>"` matches too. Any change to any row, including this account's favorites and play history, gives a new version.
- `availability` comes from the last scan and a live check of each folder: a folder that does not answer marks all its games offline, and once it answers again the files last seen offline are checked and shown local. A single file that disappeared since the last scan still shows as local until the download fails or the next scan, which `GET /api/v1/browse` would have caught by checking each file on its page.
- With `features.indexedBrowse`, add `indexed=true` to the page or snapshot for fast browsing. This skips disk probes and uses the last recorded file and folder state. Opening a file still checks access and availability. Cache each response by server, account and exact query. Drop it when access changes or the account signs out.
- Request source artwork with `?width=240&v=<artworkVersion>` for cards. Request 480, 960 or the original on demand. Keep the version in each request and reuse matching covers across metadata edits.

### Follow edits while a library is open

With `features.changeStream`, open `GET /api/v1/changes/stream?cursor=now` with the same authentication as browse. Wait for the initial empty page and save its cursor before reading the snapshot. Queue changes during that read. Each newline is one JSON `ChangeList` with up to 100 changes. Each change identifies an upsert or deletion by entity and scope. Fetch the affected metadata or conditionally refresh the matching query when membership or order could change. Coalesce bursts and keep periodic access checks for permission changes outside the feed.

Persist `nextCursor` only after applying a page. Empty heartbeats arrive about every 15 seconds. Reconnect on EOF from the last applied cursor, including after the five-minute connection limit. Back off on errors and fall back to `GET /api/v1/changes` for older servers or buffering proxies. Both SDKs expose `streamChanges` and `browseSnapshot`. The web app reconnects on its regular polling cycle and groups notifications.

Use the existing authenticated write routes for edits. For example, `renameItem` sends a PATCH with the item's base revision in `If-Match`. On conflict, reload before retrying. Device clients can set `excludeOwnDevice=1` when they already apply their own writes locally.

## Show what was played last

When `capabilities.features.playHistory` is true, tell the server when someone starts a game: `POST /api/v1/plays` with `{"sourceId": "…"}` for a scanned file or `{"itemId": "…"}` for an uploaded game. It answers `204`. Do it once the game is running, not when its page opens, and do not make playing wait on it or fail because of it.

`GET /api/v1/browse?libraryId=…&category=games&played=recent&limit=12` then returns the games that account has played in that library, most recent first, each with `lastPlayedAt`. The entries are the same as on any browse page, so a row of covers needs nothing else. It is one page: `sort` and `cursor` do not apply.

The history belongs to the signed-in account and follows it to every device. A guest link keeps none: recording answers `403` and the list is empty. Only the latest time for each game is kept, for the 200 most recent games. A game the account can no longer see is not listed, and recording one it cannot see answers `404`.

## Edit a game's details from a device

An app that lets the user rename a game or change its cover can save the change back with two routes. Check `features.sourceDetailsWrite` in `GET /api/v1/capabilities` first; an older server does not have them.

1. Read the revision: `GET /api/v1/sources/{sourceId}/matches/selections` returns `revision`.
2. Send it back as `If-Match: "rev-N"` on every write. A missing header is `428`. A stale revision is `409` and nothing changes: reload the selections, show the user the current values and retry.
3. `PUT /api/v1/sources/{sourceId}/details` with a JSON body `{"title": "...", "details": {...}}` (`operationId` `saveSourceDetails`). `title` is required, 1 to 200 characters after trimming, and always replaces the saved title. `details` is optional and takes `publisher`, `developer`, `year`, `genre`, `region`, `language` and `description` (up to 2000 characters). Partial edits keep data: when `details` is omitted, the details already saved for the game are kept, whichever provider wrote them. When it is present, each key that is present replaces that field, an empty string clears it, and keys that are absent keep their current value. A client that only edits the title sends just `{"title": "..."}`.
4. `PUT /api/v1/sources/{sourceId}/details/cover` with the raw image as the body (`operationId` `saveSourceCover`). `Content-Type` must be `image/png`, `image/jpeg` or `image/webp` and the bytes must really be that format, otherwise `415`. The limit is 2 MiB; a larger image is `413`. The new cover is served from the `artworkPath` the browse row already carries. Add `?artworkRole=back|disc|manual|title|screenshot|banner|other` to save one of the game's other pictures the same way (the default is `front`); each kind is replaced on its own, `manual` may be up to 8 MiB, and an unknown kind is `400`. Read one back from the selected-content route with the same `artworkRole`.
5. Both answer `200` with the same body as the selections route, including the new `revision`. Use it for the next write. The game's change-feed event fires, so other devices refresh.

Who may write: a user session or device token with the `write` scope, for a user who is an owner or editor of the game's library. A reader gets `403`. A game the caller cannot read is `404`. A game that is not in any library is owner-only. Pairing issues read-only tokens, so an app that edits needs a device token the owner created with the `write` scope. Hand-entered details are never replaced by automatic matching; the owner can still pick a lookup match or clear the selection.

```sh
base=http://127.0.0.1:8473
printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- "$base/api/v1/sources/SOURCE_ID/matches/selections"
# take "revision" from the reply, for example 3

printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- --request PUT \
    --header 'If-Match: "rev-3"' --header 'Content-Type: application/json' \
    --data '{"title":"My Game","details":{"year":"1991"}}' \
    "$base/api/v1/sources/SOURCE_ID/details"

printf 'Authorization: Bearer %s\n' "$ECS_TOKEN" |
  curl --fail --silent --show-error --header @- --request PUT \
    --header 'If-Match: "rev-4"' --header 'Content-Type: image/png' \
    --data-binary @cover.png "$base/api/v1/sources/SOURCE_ID/details/cover"
```

## Delete with an undo

`DELETE /api/v1/items/{itemId}` and `DELETE /api/v1/files/{assetId}` move an uploaded game or file to the trash. Nothing is removed from disk yet. `GET /api/v1/capabilities` reports `trash.retentionDays`; when the field is absent the server keeps no trash and a delete cannot be undone.

- Offer an undo right after a delete: `POST /api/v1/items/{itemId}/restore` or `POST /api/v1/files/{assetId}/restore`. Both need a signed-in account with write access to the game; a guest grant cannot restore. Restoring something that is already live returns it unchanged, so a retry is safe.
- `GET /api/v1/trash` pages through what the account may restore, newest first, with `purgeAfter` on each entry. A game deleted with its files is one entry. A file entry with `itemDeleted: true` answers `409` until its game is restored.
- A restored file whose path was taken by a newer upload comes back as a conflict copy (`conflictOf` set), the same shape as a save conflict.
- A restore appears in `GET /api/v1/changes` as ordinary `upsert` entries for the game and each file. After `purgeAfter` the row is gone and restore answers `404`.

Games in a watched server folder are not deleted through the API and never appear in the trash.

## Pair a device with a TV interface

Try the catalog without an Authorization header first if the user has not supplied a token. The server's network policy determines whether that request can browse. Existing bearer tokens still work.

Start with `POST /api/v1/device-pairing/requests` and the device name. Keep the returned challenge secret on the requesting device. Poll `/api/v1/device-pairing/requests/status` with the request ID and secret every three seconds. Under **Settings → Devices**, the owner can approve the request and display its six-digit PIN and QR code. The device validates that a scanned `ecs-pair:<id>:<pin>` payload matches its active request before using the PIN. Submit the ID, secret and PIN to `POST /api/v1/device-pairing/requests/complete`.

A successful completion returns a revocable read-only device token once, valid for 90 days. Save it using the same credential store as a manually supplied token. Requests expire after five minutes and are cleared on server restart. Cancel a request with `POST /api/v1/device-pairing/requests/cancel` and the request ID and secret.

On servers that return `404` when starting a request, use the original `POST /api/v1/device-pairing` flow. Show the device PIN and link to `/ui/?settings=devices#pair=<PIN>` for owner approval, then poll `/api/v1/device-pairing/redeem` with the ID and secret. Existing apps can keep using those endpoints.

An owner can start pairing from **Pair a device** on the library home page. The owner creates a five-minute invitation with `POST /api/v1/device-pairing/invitations`. The QR uses `ecs-pair://invite` with URL-encoded `server`, `id`, and `pin` query parameters. Show the server origin to the user for confirmation and ask before using local HTTP. Redeem once with the invitation ID, PIN, and device name at `POST /api/v1/device-pairing/invitations/redeem`. A successful claim returns the same read-only device token as request-first pairing. The owner can withdraw the unused code with `DELETE /api/v1/device-pairing/invitations/{id}`.

## iOS and other Apple apps

Pin the Emulation Server Swift SDK by adding the repository as a SwiftPM dependency:

```swift
.package(url: "https://github.com/Provenance-Emu/emulator-content-server.git", exact: "0.1.7-swift.1")
```

Add `.product(name: "EmulatorContentClient", package: "emulator-content-server")` to the app target's dependencies. Xcode can use the same URL with the **Exact Version** rule. The tag pins the Swift package and the matching OpenAPI contract together. Existing clients that vendor `clients/swift` can continue to use that package path.

The package provides Codable models and `ContentSync` for the change feed, save adoption and resume requests. In revisions with request-first pairing, `DevicePairingClient` handles approval polling, PIN or QR redemption and fallback for older servers. `DevicePairingView` provides the shared pairing sheet, with camera scanning on supported iOS devices. Apps that offer scanning provide a camera usage description. The package declares iOS 17, tvOS 17, macOS 14 and visionOS 1 minimums. Use `URLSession` for catalog requests and file downloads. For example, after selecting a server and retrieving its token from Keychain:

```swift
import EmulatorContentClient
import Foundation

func libraries(server: URL, token: String) async throws -> LibraryList {
    let url = server.appending(path: "api/v1/browse-libraries")
    var request = URLRequest(url: url)
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (data, response) = try await URLSessionTransport().data(for: request)
    guard response.statusCode == 200 else {
        throw SyncFailure(status: response.statusCode, message: "Could not list libraries")
    }
    return try JSONDecoder().decode(LibraryList.self, from: data)
}
```

## Virtual Jaguar on Windows, Linux and macOS

Put the server picker, authentication, catalog and download cache in the standalone app's `app/` front end. Its existing HTTP layer uses WinHTTP on Windows and libcurl on Linux and macOS. Use the read flow above to stage the chosen game, then pass its local path to the existing loader. Use the app's HTTP and JSON handling for catalog calls. The generated C client builds, but its parser rejects required nullable fields such as `nextCursor: null` on the last page. Stream file transfers to disk through the app's HTTP layer.

Browse `com.provenance.jaguar` for cartridges and `com.provenance.jaguarcd` for discs. For an indexed CUE/BIN source, call `GET /api/v1/sources/{sourceId}/group`, check `error`, and download each member by ID into its `relativePath` under one staging directory. Open the staged CUE after all members are present. `/bundle` can download a complete disc group as a ZIP when the client supports safe extraction. CHD content requires support in the local emulator or a compatible server-provided virtual entry.

## Generate client source

Install Java 21 and download the pinned [OpenAPI Generator CLI 7.27.0](https://repo.maven.apache.org/maven2/org/openapitools/openapi-generator-cli/7.27.0/openapi-generator-cli-7.27.0.jar) as `openapi-generator.jar`. From the checkout, copy `packages/protocol/openapi/openapi.yaml` into your working directory, or download it from the target server. Validate it and generate into a fresh output directory.

```sh
curl --fail --silent --show-error http://127.0.0.1:8473/openapi.yaml -o openapi.yaml
java -jar openapi-generator.jar validate -i openapi.yaml
java -jar openapi-generator.jar generate -i openapi.yaml -g swift6 -o sdk/swift --additional-properties "hideGenerationTimestamp=true,disallowAdditionalPropertiesIfNotPresent=false"
```

Replace `-g swift6 -o sdk/swift` with any of these arguments. The same Java commands work from PowerShell.

| Target | Arguments | Generated client |
| --- | --- | --- |
| Node.js | `-g typescript-fetch -o sdk/node` | TypeScript using Fetch |
| Python | `-g python -o sdk/python` | Python package |
| Swift | `-g swift6 -o sdk/swift` | Swift 6 package |
| Objective-C | `-g objc -o sdk/objc` | Objective-C client |
| C# | `-g csharp -o sdk/csharp` | .NET client |
| C | `-g c -o sdk/c --model-name-mappings Item=ecs_item` | C client using libcurl |
| C++ | `-g cpp-qt-client -o sdk/cpp` | C++ client using Qt |
| Kotlin | `-g kotlin -o sdk/kotlin` | Kotlin client |
| Java | `-g java -o sdk/java` | Java client |

With the platform's libcurl development files installed, build the generated C client with CMake.

```sh
cmake -S sdk/c -B sdk/c-build -DCMAKE_POLICY_VERSION_MINIMUM=3.10
cmake --build sdk/c-build --config Release
```

For any target, `java -jar openapi-generator.jar config-help -g <target>` lists package and transport options. Set the generated client's base URL to the server origin, such as `https://content.example.org`. The generated paths include `/api/v1`. See the [generator catalog](https://openapi-generator.tech/docs/generators/).

The [Client SDK sources workflow](https://github.com/Provenance-Emu/emulator-content-server/actions/workflows/client-sdks.yml) regenerates these nine targets and bundles them with the exact contract when the contract changes on `main`. Download `ecs-client-sources-<commit>` from a successful run. These are source snapshots. Generated transport and nullability behavior vary by language, and some server administration operations currently document only their status codes. Build and test the operations your app uses before distributing a client. Registry publication would need a separate package and release workflow for each ecosystem.
