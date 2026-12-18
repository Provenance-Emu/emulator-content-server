import assert from 'node:assert/strict';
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
