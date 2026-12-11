import assert from 'node:assert/strict';
import test from 'node:test';
import { reportMarkdown, updateReport } from './upstream-update-report.mjs';

const a = 'a'.repeat(64);
const b = 'b'.repeat(64);

function entry(core, name, loader = a, wasm = a) {
  return {
    id: `org.libretro.${core}`,
    name,
    upstream: {
      manifest: {
        player: {
          web: {
            loader: { file: `${core}_libretro.js`, sha256: loader },
            wasm: { file: `${core}_libretro.wasm`, sha256: wasm },
          },
        },
      },
    },
  };
}
function record(core, loader = a, wasm = a, name) {
  return {
    core,
    artifacts: { js: { sha256: loader }, wasm: { sha256: wasm } },
    info: name ? { fields: { display_name: name } } : undefined,
  };
}
function smoke(core, ok = true) {
  return { core, ok, productionSandbox: true, pageErrors: [], unexpectedRequests: [] };
}

test('reports changed pins and upstream cores the list lacks, and nothing else', () => {
  const report = updateReport({
    catalog: [
      entry('same', 'Same'),
      entry('newer', 'Newer'),
      entry('gone', 'Gone'),
      { id: 'org.example.package', name: 'Package', url: 'https://example.test', sha256: a },
    ],
    records: [
      record('same'),
      record('newer', a, b),
      record('fresh', b, b, 'Fresh Core'),
      { core: 'broken', artifacts: { js: { sha256: a } } },
    ],
    smokes: [smoke('same'), smoke('newer'), smoke('fresh', false)],
  });
  assert.deepEqual(report.changed, [{ core: 'newer', name: 'Newer', starts: true }]);
  assert.deepEqual(report.added, [{ core: 'fresh', name: 'Fresh Core', starts: false }]);
  assert.equal(report.pinned, 3);
  const text = reportMarkdown(report, '2026-12-08');
  assert.match(text, /Newer builds of cores the server offers \(1\)/);
  assert.match(text, /\| Fresh Core \| `fresh` \| Does not start \|/);
});

test('says so when nothing changed', () => {
  const report = updateReport({
    catalog: [entry('same', 'Same')],
    records: [record('same')],
    smokes: [smoke('same')],
  });
  assert.match(reportMarkdown(report, '2026-12-08'), /Nothing has changed upstream\./);
});

test('a core the server builds itself is not reported as missing', () => {
  const report = updateReport({
    catalog: [entry('gambatte', 'Gambatte'), { id: 'org.libretro.fceumm', name: 'FCEUmm' }],
    records: [record('gambatte'), record('fceumm', a, a, 'FCEUmm'), record('gong', a, a, 'Gong')],
    smokes: [],
  });
  assert.deepEqual(
    report.added.map((item) => item.core),
    ['gong'],
  );
});
