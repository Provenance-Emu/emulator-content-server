export const themeChoices = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof themeChoices)[number];

const KEY = 'ecs.theme';

interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
interface ThemeRoot {
  dataset: Record<string, string | undefined>;
}

function available(storage?: ThemeStorage): ThemeStorage | null {
  if (storage) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Storage can be blocked; the page then follows the system appearance.
    return null;
  }
}

export function readTheme(storage?: ThemeStorage): ThemeChoice {
  try {
    const value = available(storage)?.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

interface BarColor {
  media: string;
  content: string;
}
// --color-canvas for each theme. A meta tag cannot read a stylesheet token; keep them equal.
const BAR = { dark: '#0f1012', light: '#f4f5f7' } as const;

/**
 * The browser toolbar and an installed window's title bar take their colour from the page's
 * two theme-color tags, one per system appearance. A saved choice sets both to that theme.
 */
export function applyBarColor(choice: ThemeChoice, tags: Iterable<BarColor>): void {
  for (const tag of tags) {
    const own = tag.media.includes('light') ? 'light' : 'dark';
    tag.content = BAR[choice === 'system' ? own : choice];
  }
}

/** "system" leaves the attribute off so the stylesheet follows prefers-color-scheme. */
export function applyTheme(choice: ThemeChoice, root: ThemeRoot = document.documentElement): void {
  if (choice === 'system') delete root.dataset.theme;
  else root.dataset.theme = choice;
  if (typeof document !== 'undefined' && root === document.documentElement)
    applyBarColor(choice, document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'));
}

export function saveTheme(choice: ThemeChoice, storage?: ThemeStorage, root?: ThemeRoot): void {
  try {
    const target = available(storage);
    if (choice === 'system') target?.removeItem(KEY);
    else target?.setItem(KEY, choice);
  } catch {
    // The choice still applies to this page.
  }
  applyTheme(choice, root);
}
