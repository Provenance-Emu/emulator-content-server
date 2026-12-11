# Durable source for the pinned libretro browser cores

Status: option 3 chosen by the owner on 2026-12-11, mirror first. Not yet
decided: the non-commercial cores and the GPLv2-only cores. Until the owner
says otherwise both groups are held back from the mirror, which is the choice
that can be reversed.

## The problem

The server offers 79 libretro browser cores from a pinned list (76 installable,
3 held back for missing game-data staging). Each is one loader (`.js`) and one
program (`.wasm`), pinned by size and SHA-256.

An install tries, in this order (`apps/server/src/player-cache.ts`):

1. the server's own package cache;
2. `https://web.libretro.com/<core>_libretro.{js,wasm}`;
3. the dated archive named in `upstreamArchiveSources`
   (`apps/server/src/player-upstream-archive.ts`): 785 MB downloaded, the pinned
   members extracted and checked.

Libretro replaces the files in step 2 every night, so they match a pin for about
a day. Libretro keeps a dated archive for about eight days. After that a server
with an empty cache cannot install any libretro core. That was already the case
from mid-November until the 2026-12-11 refresh, and it will be the case again
from about **2026-12-19**, when `2026-12-11_RetroArch.7z` is removed.

So every pin has a built-in expiry of roughly eight days, and no release of the
server can keep its promise for longer than that. The fix has to put the exact
pinned bytes somewhere that does not expire.

## What redistribution requires

This is an engineering reading of the licences, not legal advice. Two facts
decide almost everything.

**Every pair is a RetroArch binary.** The libretro web build links the RetroArch
frontend (GPL-3.0-or-later) and one core into a single `.wasm`. Whatever the
core's own licence is, publishing that file ourselves is conveying a GPLv3
binary. GPLv3 section 6(d) lets us do that over a network if the Corresponding
Source (the exact RetroArch revision, the exact core revision, and the build
scripts) is offered from the same place or from another server, and stays
available as long as the binary does. Libretro gives no written offer we could
pass along, so "the source is on libretro's GitHub somewhere" is not enough: we
have to name the exact revisions, and the safe form is to keep the source
archives next to the binaries.

**We do not yet know the exact source of the 2026-12-11 bytes.** The November
work (`docs/operations/upstream-binary-mapping-2026-11-06.md`) found that each
`.wasm` reports its own frontend revision, and 39 of the 50 then-pinned cores
also report their core revision; 11 did not, and complete build mappings stayed
unverified for all 50. Nothing has been checked for the 2026-12-11 bytes or for
the 29 cores added today. A core whose revisions cannot be read from its bytes
cannot be mirrored with a source offer we can stand behind.

### Findings by licence group (the 76 installable cores)

Licence strings are the ones recorded in the pins (from libretro's core-info).

| Group | Cores | Bytes | Can it be mirrored? |
| --- | ---: | ---: | --- |
| Copyleft (GPL, LGPL, AGPL, MPL) | 41 | 214.9 MB | Yes, with exact source for core and frontend, the licence texts, and the notices. One open point: the pins say `GPLv2` without saying "only" or "or later". A GPLv2-only core linked with GPLv3 RetroArch is a combination libretro itself publishes and we already publish in our source-built cores, but as a mirror we take on the same question. Each core's source needs a one-time check. |
| Permissive (MIT, Zlib, BSD, ISC, HPND, Artistic, public domain, Unlicense) | 17 | 79.8 MB | Yes. The RetroArch half still needs the source offer; the core half needs its copyright notice kept. |
| Non-commercial | 18 | 196.6 MB | **No, not in this proposal.** See below. |

Copyleft (41): pcsx-rearmed, gearboy, gambatte, tgbdual, mgba, nestopia,
quicknes, gearsystem, clownmdemu, geargrafx, beetle-pce-fast, beetle-lynx,
beetle-ngp, beetle-wswan, beetle-vb, tia, prboom, vba-next, vice-x64sc,
doublecherrygb, gearcoleco, gme, minivmac, neocd, vecx, vice-x64, vice-xscpu64,
arduous, vice-x128, freechaf, dice, gam4980, jumpnbump, m2000, vice-xpet,
retro8, vice-xplus4, tamalibretro, theodore, numero, vice-xvic.

Permissive (17): tic80, handy, o2em, ardens, bk, pocketcdg, chailove, jaxe,
galaksija, gw, lowresnx, lutro, uw8, uzem, vaporspec, wasm4, x1.

### Cores that could not be mirrored

Eighteen cores carry a non-commercial term, alone or beside another licence:

| Core | Recorded licence |
| --- | --- |
| snes9x, snes9x2002, snes9x2005, snes9x2010 | Non-commercial |
| genesis-plus-gx, genesis-plus-gx-wide | Non-commercial |
| fbneo, fbalpha2012, fbalpha2012-cps1, fbalpha2012-cps2, fbalpha2012-neogeo | Non-commercial |
| mame2000, mame2003 | MAME (the old non-commercial MAME licence) |
| mame2003-plus | MAME Noncommercial |
| picodrive | MAME (PicoDrive's MAME-style non-commercial terms) |
| opera | LGPL/Non-commercial |
| mu | CC BY-NC 3.0 US |
| quasi88 | BSD 3-Clause and MAME non-commercial |

Two separate reasons:

- A non-commercial restriction is an extra restriction that GPLv3 does not allow
  on a work it covers, and these files contain GPLv3 RetroArch. Nobody can meet
  both licences when handing out the combined file. Libretro publishes them
  anyway; that is libretro's risk to carry. Mirroring makes it ours.
- Each licence allows free, non-commercial redistribution on its own terms, so
  the answer also depends on whether this project and the apps around it count
  as non-commercial everywhere they are distributed. That is the owner's call,
  not something the code can establish.

These 18 include the only SNES cores, the main Genesis core, and all the arcade
cores, so leaving them out is a real gap, not a footnote. If the owner decides
the non-commercial terms are acceptable, the mechanism below mirrors them with
no further design work; the decision is recorded per core in the pin.

The three cores not offered today (ecwolf, tyrquake, vitaquake2) need no source
until they are offered.

## Options

### 1. Mirror

Publish each mirrorable pinned pair as two assets on a GitHub release of this
repository, tag `browser-core-mirror-<date>`, alongside:

- `SOURCES.json`: per core, the frontend and core revisions read from the bytes,
  and the SHA-256 of each source archive;
- the source archives themselves (RetroArch at each distinct frontend revision,
  each core at its revision, with submodules);
- the licence texts and notices, produced by the notice machinery the
  source-built cores already use (`scripts/browser-core/collect-build-notices.mjs`,
  entries in `apps/server/src/player-catalog-provenance.ts`).

Individual pairs, not the archive: the dated `.7z` is 785 MB, holds every core
libretro builds including the ones we may not mirror, and forces an owner to
download all of it to install one 5 MB core.

Server change: for a mirrored core, try the mirror before `web.libretro.com`
(the live file is almost never the pinned one), checking the same pinned size
and SHA-256. `github.com` and `release-assets.githubusercontent.com` are already
allowed download hosts for our own packages. The mirror address is derived from
the pin's build date and file name, so pin identities and existing retained
packages are unchanged. Each mirrored entry's details gain the source and notice
links, as the source-built cores have now; that is an additive field use, no
contract change.

A core is mirrored only when both revisions resolve from its bytes and its
licence group allows it. Anything else stays on libretro's addresses and is
listed in the release notes as not mirrored, with the reason.

Size:

- Hosting: 152 binary assets, 491.2 MB if everything were mirrored; 116 assets,
  294.6 MB without the non-commercial group. Source archives are not measured
  yet; expect a few hundred MB, dominated by a handful of large trees. GitHub
  allows 2 GB per asset and does not meter release storage.
- Work: one new script to read revisions, fetch and hash source, and assemble
  the release; a small change in `player-download.ts` / `player-cache.ts` for
  the extra source; tests with generated bytes; the per-core "only or later"
  check for the GPLv2 cores. Medium. The risk is in the revision step: if many
  of the 29 new cores do not report a revision, fewer cores get mirrored.
- Deadline: the bytes must be captured before about 2026-12-19. No local copy
  of the 2026-12-11 audit was found on this machine, so they need downloading
  again while libretro still has them.

### 2. Automatic refresh

Have `.github/workflows/core-updates.yml` open a pull request with refreshed
pins each week instead of only filing an issue.

What it needs beyond today's workflow:

- The pins must be hashed from the dated archive, not from `web.libretro.com`.
  The audit downloads the live site; on 2026-12-11 four cores differed between
  the two. The job has to download the day's archive (785 MB), extract the
  pinned members, run the start-up check on those bytes, and only then write
  pins.
- The pins live in files named for their date
  (`player-catalog-2026-12-11.ts`, `player-catalog-added-2026-12-11.ts`), and
  tests carry dated counts. A refresh today is a rename across the tree. This
  has to become one generated data file so a refresh is a one-file diff.
- Write permission for contents and pull requests. A pull request opened with
  the workflow's own token does not start CI; it needs an app token or an
  explicit dispatch of the verification.

Size: no hosting. Work is medium, mostly the pin-file reshaping and the
archive-based audit.

What it does not fix: a pin still expires in about eight days. A weekly job
leaves a gap whenever a pull request waits a day or two for review, and any
server that is not updated inside the window is broken again. It also makes
every installed emulator show **Update** every week, for builds that were only
checked to start, not to play a game. On its own this option does not meet the
goal.

### 3. Both

The refresh job from option 2 also publishes the mirror release from option 1,
from the same extracted bytes, before it opens the pull request. The pull
request then points at bytes that are already durable. With the mirror in
place there is no eight-day clock, so the refresh no longer has to be weekly; it
can run on request or monthly, when there is a reason to take new builds.

Size: the sum of 1 and 2, less the shared audit step.

## Recommendation

Option 3, in two steps, with the mirror first.

1. **Now, before 2026-12-19:** mirror the 2026-12-11 pins (option 1) for the
   cores that pass the revision and licence gates. This is the only part that
   fixes the problem, and it has a date on it.
2. **After:** reshape the pins into one generated file and have the workflow
   publish a mirror release and open a pull request (option 2), run on request
   rather than weekly. The weekly issue stays as the notice that newer builds
   exist.

The non-commercial group stays unmirrored unless the owner says otherwise. Those
18 keep working exactly as today: installable for about eight days after each
refresh, then only from a server's own cache.

## The dead archive entries

`upstreamArchiveSources` still names `2026-10-31_RetroArch.7z` (44 cores) and
`2026-11-04_RetroArch.7z` (1 core), with `historicalUpstreamPlayerCatalog`
behind them. Both addresses return 404 and will not come back.

Remove both as download sources. Reasons:

- They can never download again, so an install of an old pin ends in a ten-minute
  path to a generic "unavailable" message.
- They cost disk budget. The extracted-cache limit is 680 MiB across all listed
  archives. The 2026-10-31 set is 301.6 MB and the 2026-12-11 set is 491.2 MB,
  792.8 MB together. Reading `prune()`, a server that still holds the October
  cache cannot prepare the December one and fails with "exceeds its disk
  budget". This follows from the code and the sizes; it has not been reproduced.

As built: both entries are marked retired instead of deleted. A retired archive
is never requested, its files do not count against the disk budget, and its
extracted files are left where they are, because a server that extracted the
October archive may hold the only remaining copy. An old install can still be
repaired from those local files. Moving them into the package cache was the
first idea; it was dropped because that cache silently skips new files when it
is full, so a move could lose them.

`historicalUpstreamPlayerCatalog` stays: the retired entries and the provenance
tests use the old pins as data.

The same rule applies going forward: when pins are refreshed, the previous
libretro archive entry is marked retired, and the mirror release for the
previous pins stays published.

## What the server tells an owner

Today the owner sees "Emulator download is unavailable (HTTP 404)", or after a
long wait "The reviewed emulator archive is unavailable. Refresh emulators and
retry." Refreshing does nothing, because the list is compiled into the server.

Proposed, when every source has failed for a core:

> **This emulator can't be downloaded right now.** The copy this version of the
> server was checked against is no longer published. Updating the server usually
> fixes this. Emulators you already installed keep working.

Rules behind it:

- Fail fast. If the mirror and the live address fail and the dated archive
  answers 404, say so immediately; do not start a 785 MB download that cannot
  succeed, and do not suggest "retry".
- Tell a temporary failure from a permanent one. No network, or a timeout: "Couldn't reach
  the download. Check the connection and try again." Bytes gone: the message
  above.
- Be honest in the list. Once a core's download is known to be gone, the
  emulator list shows it as not available to install, with the same sentence,
  instead of offering an Install button that fails. The server re-checks on the
  next refresh. Installed emulators are never affected.
- The technical detail (which address, which status) goes behind the existing
  details disclosure and in the server log, not in the message.

Whether "not available to install" is reported through the emulator list needs
one look at the contract; if it needs a field, it is an additive one and goes
through the usual OpenAPI-first change.

## Not in this proposal

- Building the libretro cores from source ourselves. It removes the licence and
  source questions for good, and it is how the source-built cores already
  work, but it is a build farm for 76 cores.
- Raising the 512 MiB package-cache limit. The 76 pairs total 491.2 MB, so a
  server that installs most of them stops retaining new packages. Worth its own
  look.

## Decisions needed

1. Which option: mirror, automatic refresh, or both (recommended: both, mirror
   first).
2. Non-commercial cores: leave unmirrored (recommended), or mirror them on the
   owner's judgement that distribution here is non-commercial.
3. GPLv2 cores whose source says "version 2 only": mirror them as libretro
   publishes them, or hold them back with the non-commercial group.

## Mirror step: where it stands (2026-12-11)

Built, not published.

- `scripts/browser-core/mirror-upstream-pins.mjs` reads both revisions from each
  pinned program, applies the licence gates in `mirror-policy.mjs`, and fills a
  release folder: the pairs, one source archive per revision (with submodules),
  `SOURCES.json`, and notes listing what was left out and why.
- The pinned 2026-12-11 bytes were captured again and checked against the pins.
- Run against them, 37 of the 76 installable cores pass: 74 files, 193.5 MB,
  with 33 source archives, 358.0 MB.
- Held back, 39: 18 non-commercial; 15 whose program does not report a core
  revision (ardens, arduous, dice, galaksija, gam4980, gme, gw, jumpnbump,
  lowresnx, m2000, beetle-lynx, beetle-pce-fast, uw8, uzem, x1); 2 that are GPL
  version 2 only (gambatte, minivmac); 4 whose source does not settle the
  question (prboom, vba-next, doublecherrygb, numero).
- The server tries the mirror first for a mirrored file and falls back to the
  libretro address. `apps/server/src/player-catalog-mirror.ts` lists the
  mirrored files by SHA-256 and is empty until the release is public, so nothing
  changes for an installed server yet.
- The "can't be downloaded right now" message is in. Showing such a core as not
  available in the emulator list is not done; it needs the contract look
  described above.

Published 2026-12-11 as the pre-release
[`browser-core-mirror-2026.12.11.1`](https://github.com/Provenance-Emu/emulator-content-server/releases/tag/browser-core-mirror-2026.12.11.1):
110 files, 551.6 MB. The mirrored list is filled with its 74 files. All 37
cores were then downloaded through the server's install code with no local
cache: each verified against its pins, and no request went to libretro.

## Refresh step: where it stands (2026-12-11)

Built and run against the 2026-12-11 archive; the workflow itself has not run on
GitHub.

- One generated file, `apps/server/src/player-catalog-pins.ts`, holds the
  archive, the 79 pairs, and the mirror list. The two dated pin files and the
  separate mirror list are gone; tests read the date from the pin file.
- `scripts/browser-core/audit-libretro-archive.mjs` downloads a dated archive,
  extracts every offered core with the 7-Zip build the server ships, and starts
  each in the production sandbox.
- `scripts/browser-core/refresh-upstream-pins.mjs` writes the pin file from
  that audit, and records a published mirror release in it. It stops when a
  core did not start, moved between licence groups, is stated as "version 2
  only" against the source review, or changed its required files. It leaves the
  file alone when the archive is the one already pinned.
- `scripts/browser-core/verify-mirror.mjs` installs every mirrored core through
  the server's download code and fails on any request to libretro.
- `.github/workflows/core-refresh.yml`, run by hand: audit, pin, collect the
  mirror with source, publish it as a draft and then make it public, verify,
  run `pnpm verify`, and open a pull request for the one file. Checks do not
  start on a pull request a workflow opens, which is why it runs `pnpm verify`
  itself. It needs the repository setting that lets Actions create pull
  requests.
- Run locally against 2026-12-11: same archive hash, 79 of 79 started, the
  refresh reported no change, and the 37 mirrored cores installed from the
  release.
- After a refresh the previous dated archive is no longer listed, so a server
  clears the files it extracted from it. No offered core matches them any more.
- libretro's core information now uses SPDX licence names (for example
  `GPL-2.0-only` for gambatte, matching the source review). The catalog still
  shows the earlier names.
