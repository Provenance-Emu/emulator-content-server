import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { artworkLinkTarget } from '../src/artwork-links.js';
import { createLibretroProvider } from '../src/libretro-matching.js';
import * as matching from '../src/matching.js';
import { executeMatchingJob } from '../src/matching-worker.js';

const repo = 'https://raw.githubusercontent.com/libretro-thumbnails/Atari_-_2600/master';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

test('a libretro symlink body resolves to its target inside the same catalog', () => {
  const link = `${repo}/Named_Boxarts/Enduro%20(1983)(Activision)(PAL).png`;
  assert.equal(
    artworkLinkTarget(link, Buffer.from('Enduro (USA).png\n')),
    `${repo}/Named_Boxarts/Enduro%20(USA).png`,
  );
  assert.equal(
    artworkLinkTarget(link, Buffer.from('../Named_Titles/Enduro #1.png')),
    `${repo}/Named_Titles/Enduro%20%231.png`,
  );
  assert.equal(artworkLinkTarget(link, png), undefined);
  assert.equal(artworkLinkTarget(link, Buffer.from('../../../../etc/passwd.png')), undefined);
  assert.equal(artworkLinkTarget(link, Buffer.from('/abs.png')), undefined);
  assert.equal(artworkLinkTarget(link, Buffer.from('<html>not found</html>')), undefined);
});

test('the artwork download follows a symlink to the real image', async () => {
  const original = globalThis.fetch;
  const seen: string[] = [];
  globalThis.fetch = (async (url: URL | string) => {
    seen.push(String(url));
    return new Response(
      String(url).endsWith('(PAL).png')
        ? 'Escape from the Mindmaster (1982)(Starpath)(PAL)(Part 3 of 4).png'
        : png,
    );
  }) as typeof fetch;
  try {
    const reply = await executeMatchingJob({
      operation: 'artwork',
      artworkUrl: `${repo}/Named_Boxarts/Escape%20from%20the%20Mindmaster%20(PAL).png`,
    } as Parameters<typeof executeMatchingJob>[0]);
    assert.deepEqual(Buffer.from(reply.artwork ?? '', 'base64'), png);
    assert.equal(
      seen[1],
      `${repo}/Named_Boxarts/Escape%20from%20the%20Mindmaster%20(1982)(Starpath)(PAL)(Part%203%20of%204).png`,
    );
  } finally {
    globalThis.fetch = original;
  }
});

test('short symlinked names still become artwork candidates', async () => {
  const provider = createLibretroProvider(
    async (url) =>
      new Response(
        String(url).includes('/git/trees/')
          ? JSON.stringify({
              sha: 'a'.repeat(40),
              truncated: false,
              tree: [
                { path: 'Named_Boxarts/Game (USA).png', type: 'blob', mode: '120000', size: 18 },
              ],
            })
          : 'game ( name "Game (USA)" rom ( name "Game.rom" size 4 crc 12345678 ) )',
      ),
  );
  const result = await matching.runMatching(
    {
      name: 'Game (USA).rom',
      systemId: 'com.provenance.jaguar',
      size: 4,
      crc32: '12345678',
      companions: [],
      online: true,
    },
    [provider],
  );
  const art = result.candidates.find((c) => c.kind === 'artwork');
  assert.ok(art?.url?.endsWith('Game%20(USA).png'));
  assert.equal(art?.metadata.artworkBlobSha1, undefined);
});

test('a short link and the cover it points to count as one checksum-verified cover', async () => {
  const gitLink = (path: string, target: string) => ({
    path,
    type: 'blob',
    mode: '120000',
    size: Buffer.byteLength(target),
    sha: createHash('sha1')
      .update(`blob ${Buffer.byteLength(target)}\0${target}`)
      .digest('hex'),
  });
  const cover = {
    path: 'Named_Boxarts/Orbit Rally (World).png',
    type: 'blob',
    mode: '100644',
    size: 1000,
    sha: 'b'.repeat(40),
  };
  const search = (tree: object[]) =>
    createLibretroProvider(
      async (url) =>
        new Response(
          String(url).includes('/git/trees/')
            ? JSON.stringify({ sha: 'a'.repeat(40), truncated: false, tree })
            : [
                'game ( name "Orbit Rally (World)" rom ( name "a.rom" size 4 crc 12345678 ) )',
                'game ( name "Orbit Rally" rom ( name "b.rom" size 4 crc 12345678 ) )',
              ].join('\n'),
        ),
    ).search({
      name: 'renamed.rom',
      systemId: 'com.provenance.nes',
      companions: [],
      online: true,
      size: 4,
      crc32: '12345678',
    });
  for (const tree of [
    [cover, gitLink('Named_Boxarts/Orbit Rally.png', 'Orbit Rally (World).png')],
    // Two hops, the last one through a sibling folder's relative path.
    [
      { ...cover, path: 'Named_Titles/Orbit Rally (World).png' },
      gitLink('Named_Boxarts/Orbit Rally (World).png', '../Named_Titles/Orbit Rally (World).png'),
      gitLink('Named_Boxarts/Orbit Rally.png', 'Orbit Rally (World).png'),
    ],
  ]) {
    const covers = (await search(tree)).filter((c) => c.metadata.artworkType === 'boxarts');
    assert.equal(covers.length, 2);
    const verified = covers.filter((c) => c.confidence === 'checksum');
    assert.equal(verified.length, 1, JSON.stringify(tree));
  }
  // The plain file wins over the link that points at it.
  const [direct] = (
    await search([cover, gitLink('Named_Boxarts/Orbit Rally.png', 'Orbit Rally (World).png')])
  ).filter((c) => c.kind === 'artwork' && c.confidence === 'checksum');
  assert.ok(direct?.url?.endsWith('Orbit%20Rally%20(World).png'));
  assert.equal(direct?.metadata.artworkBlobSha1, 'b'.repeat(40));
  // A link to an image that is not this cover stays a separate, ambiguous cover.
  for (const target of ['Orbit Rally (Europe).png', '../Named_Snaps/Orbit Rally (World).png'])
    assert.ok(
      (await search([cover, gitLink('Named_Boxarts/Orbit Rally.png', target)]))
        .filter((c) => c.kind === 'artwork')
        .every((c) => c.confidence === 'name'),
      target,
    );
});
