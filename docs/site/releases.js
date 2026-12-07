// Fills the download section from GitHub's release list: the newest nightly and
// the newest tagged release up front, earlier builds listed under each. The page
// works without it: the nightly links in the HTML never change.
const repository = 'Provenance-Emu/emulator-content-server';
const endpoint = `https://api.github.com/repos/${repository}/releases?per_page=100`;

const fileKinds = [
  ['macDesktop', /^Emulation-Server-.+-macos-arm64\.dmg$/],
  ['macServer', /^Emulation-Server-.+-macos-arm64\.tar\.gz$/],
  ['windowsDesktop', /^Emulation-Server-.+-windows-x64\.msi$/],
  ['windowsServer', /^Emulation-Server-.+-windows-x64\.zip$/],
  ['linuxDesktop', /^Emulation-Server-.+-linux-x64\.deb$/],
  ['linuxAppImage', /^Emulation-Server-.+-linux-x64\.AppImage$/],
  ['linuxServer', /^Emulation-Server-.+-linux-x64\.tar\.gz$/],
  ['portableServer', /^Emulation-Server-.+-portable\.tar\.gz$/],
];

const platforms = [
  {
    name: 'macOS',
    detail: 'Apple Silicon',
    files: [
      ['macDesktop', 'Desktop app (.dmg)'],
      ['macServer', 'Standalone server (.tar.gz)'],
    ],
  },
  {
    name: 'Windows',
    detail: 'x64',
    files: [
      ['windowsDesktop', 'Desktop app (.msi)'],
      ['windowsServer', 'Standalone server (.zip)'],
    ],
  },
  {
    name: 'Linux',
    detail: 'x64',
    files: [
      ['linuxDesktop', 'Desktop app (.deb)'],
      ['linuxAppImage', 'AppImage'],
      ['linuxServer', 'Standalone server (.tar.gz)'],
    ],
  },
];

export function describeBuild(release) {
  const files = {};
  let newest = '';
  for (const asset of release.assets ?? []) {
    const kind = fileKinds.find(([, pattern]) => pattern.test(asset.name));
    if (!kind) continue;
    files[kind[0]] = { url: asset.browser_download_url, size: asset.size };
    if ((asset.updated_at ?? '') > newest) newest = asset.updated_at;
  }
  // The rolling nightly keeps its first publication date and tag target, so read
  // the build from its files and notes.
  const noted = /\/commit\/([0-9a-f]{40})/.exec(release.body ?? '');
  const target = /^[0-9a-f]{40}$/.test(release.target_commitish ?? '')
    ? release.target_commitish
    : undefined;
  return {
    tag: release.tag_name,
    date: newest || release.published_at,
    commit: (noted?.[1] ?? target)?.slice(0, 7),
    url: release.html_url,
    prerelease: release.prerelease === true,
    files,
  };
}

function versionParts(tag) {
  return tag.split('.').map(Number);
}

export function groupReleases(releases) {
  const published = releases.filter((release) => !release.draft);
  const rolling = published.find((release) => release.tag_name === 'nightly');
  const nightly = rolling ? describeBuild(rolling) : undefined;
  const nightlies = published
    .filter((release) => /^nightly-\d{4}\.\d{2}\.\d{2}$/.test(release.tag_name))
    .map(describeBuild)
    .filter((build) => build.commit === undefined || build.commit !== nightly?.commit)
    .sort((a, b) => (a.tag < b.tag ? 1 : -1));
  // Browser cores and catalogs share the v prefix but carry no server or app.
  const tagged = published
    .filter((release) => /^v\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(release.tag_name))
    .map(describeBuild)
    .filter((build) => Object.keys(build.files).length > 0)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  const sdk = published
    .filter((release) => /^\d+\.\d+\.\d+$/.test(release.tag_name))
    .sort((a, b) => {
      const [x, y] = [versionParts(a.tag_name), versionParts(b.tag_name)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    })[0];
  return {
    nightly,
    nightlies,
    release: tagged[0],
    releases: tagged.slice(1),
    sdk: sdk ? { version: sdk.tag_name, url: sdk.html_url } : undefined,
  };
}

export function formatDate(value) {
  if (!value) return '';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(value),
  );
}

export function formatSize(bytes) {
  return bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;
}

function element(tag, properties = {}, children = []) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

function summary(build) {
  const parts = [formatDate(build.date)];
  if (build.commit) parts.push(build.commit);
  if (build.prerelease && !build.tag.startsWith('nightly')) parts.push('Pre-release');
  return parts.filter(Boolean).join(' · ');
}

function downloadLink(file, label, primary) {
  const link = element('a', { href: file.url }, [
    label,
    ' ',
    element('span', { className: 'size', textContent: formatSize(file.size) }),
  ]);
  if (primary) link.className = 'text-link';
  return link;
}

function downloadGrid(build) {
  const grid = element('div', { className: 'download-grid' });
  for (const platform of platforms) {
    const links = platform.files
      .filter(([kind]) => build.files[kind])
      .map(([kind, label], index) => downloadLink(build.files[kind], label, index === 0));
    if (links.length === 0) continue;
    grid.append(
      element('article', {}, [
        element('h3', { textContent: platform.name }),
        element('p', { textContent: platform.detail }),
        ...links,
      ]),
    );
  }
  return grid;
}

function historyRow(build, name) {
  const links = [
    ['macDesktop', 'macOS'],
    ['windowsDesktop', 'Windows'],
    ['linuxDesktop', 'Linux (.deb)'],
    ['linuxAppImage', 'AppImage'],
  ]
    .filter(([kind]) => build.files[kind])
    .map(([kind, label]) => element('a', { href: build.files[kind].url, textContent: label }));
  links.push(element('a', { href: build.url, textContent: 'All files and notes ↗' }));
  return element('li', {}, [
    element('span', { className: 'build-name' }, [
      element('strong', { textContent: name }),
      element('span', { textContent: summary(build) }),
    ]),
    element('span', { className: 'build-links' }, links),
  ]);
}

function history(builds, label, name) {
  if (builds.length === 0) return '';
  return element('details', { className: 'build-history' }, [
    element('summary', { textContent: `${label} (${builds.length})` }),
    element(
      'ul',
      { className: 'build-list' },
      builds.map((build) => historyRow(build, name(build))),
    ),
  ]);
}

function show(groups) {
  const { nightly, nightlies, release, releases, sdk } = groups;
  const nightlyPanel = document.querySelector('#builds-nightly');
  if (nightly) {
    document.querySelector('#nightly-meta').textContent =
      `${summary(nightly)}. These links always fetch the newest build.`;
    for (const link of nightlyPanel.querySelectorAll('.download-grid a')) {
      const file = Object.values(nightly.files).find((entry) => entry.url === link.href);
      if (file)
        link.append(
          ' ',
          element('span', { className: 'size', textContent: formatSize(file.size) }),
        );
    }
    nightlyPanel.append(history(nightlies, 'Earlier nightlies', () => 'Nightly'));
  }

  if (release) {
    const panel = document.querySelector('#builds-release');
    const extras = [
      element('a', { href: release.url, textContent: 'Release notes and checksums' }),
    ];
    if (release.files.portableServer)
      extras.push(' · ', downloadLink(release.files.portableServer, 'Portable server (.tar.gz)'));
    panel.append(
      element('div', { className: 'build-head' }, [
        element('h3', { textContent: `Latest release ${release.tag}` }),
        element('p', { className: 'build-meta', textContent: `${summary(release)}.` }),
      ]),
      downloadGrid(release),
      element('p', { className: 'download-notes' }, extras),
      history(releases, 'Earlier releases', (build) => build.tag),
    );
    const tabs = document.querySelector('#build-tabs');
    const panels = { nightly: nightlyPanel, release: panel };
    for (const button of tabs.querySelectorAll('button')) {
      button.addEventListener('click', () => {
        for (const other of tabs.querySelectorAll('button')) {
          const selected = other === button;
          other.setAttribute('aria-pressed', String(selected));
          panels[other.dataset.channel].hidden = !selected;
        }
      });
    }
    tabs.hidden = false;
  }

  if (sdk) {
    const link = document.querySelector('#sdk-link');
    link.href = sdk.url;
    link.textContent = `Swift client SDK ${sdk.version}`;
  }
}

async function load() {
  const cached = sessionStorage.getItem('ecs-releases');
  if (cached) return JSON.parse(cached);
  const response = await fetch(endpoint, { headers: { Accept: 'application/vnd.github+json' } });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
  const groups = groupReleases(await response.json());
  try {
    sessionStorage.setItem('ecs-releases', JSON.stringify(groups));
  } catch {
    // Private browsing can refuse storage. The page still has its answer.
  }
  return groups;
}

if (typeof document !== 'undefined') {
  // Without an answer the page keeps its fixed nightly links.
  load().then(show, () => {});
}
