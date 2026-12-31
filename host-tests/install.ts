import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect } from '../fixtures/app.js';
import { startGitDaemon } from '../fixtures/git-daemon.js';
import { MarketplacePage } from '../fixtures/marketplace.js';

export async function withCatalog(home: string, use: (env: Record<string, string>) => Promise<void>, internal = false) {
  const files = Object.fromEntries(['package.json', 'server.mjs', 'app.js', 'server.meta.json', 'app.meta.json']
    .map(file => [file, readFileSync(join(import.meta.dirname, file), 'utf8')]));
  const daemon = await startGitDaemon(join(home, 'caveman-source'), [{ repoName: 'caveman', files }]);
  try {
    const catalog = join(home, 'catalog');
    mkdirSync(catalog);
    const ref = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: daemon.sourceDir('caveman'), encoding: 'utf8', windowsHide: true,
    }).trim();
    writeFileSync(join(catalog, 'marketplace.json'), JSON.stringify({
      schemaVersion: 1, name: 'fixture-catalog', displayName: 'Caveman Catalog',
      plugins: [{ id: 'caveman', displayName: 'Caveman', description: 'Filter noisy output',
        author: { name: 'Fixture' }, source: { git: { url: daemon.urlFor('caveman'), ref } } }],
    }));
    if (internal) writeFileSync(join(catalog, 'packs.json'), JSON.stringify({
      schemaVersion: 1, packs: [{ id: 'essentials', displayName: 'Essentials', description: 'Optional plugins.',
        members: [{ pluginId: 'caveman', required: false }] }],
    }));
    const empty = join(home, 'empty-bundled');
    mkdirSync(empty);
    await use({ ZCC_OFFICIAL_MARKETPLACE_URL: 'off',
      ZCC_BUNDLED_PLUGINS_DIR: empty, ZCC_BUNDLED_EXTENSIONS_DIR: empty,
      ZCC_INTERNAL_MARKETPLACE_SOURCE: internal ? 'path:' + catalog : 'off',
      ZCC_COMMUNITY_MARKETPLACE_SOURCE: internal ? 'off' : 'path:' + catalog });
  } finally {
    await daemon.close();
  }
}

export async function installCaveman(win: Page) {
  // Browse reads a snapshot on mount. Wait until the startup catalog is ready.
  await expect.poll(() => win.evaluate(async () => {
    const { catalogs } = await (await fetch('/api/v1/marketplaces')).json();
    return catalogs.some((row: { name: string }) => row.name === 'fixture-catalog');
  }), { timeout: 45_000 }).toBe(true);
  const market = new MarketplacePage(win);
  await market.open();
  await market.openCatalogSources();
  await expect(market.catalogNames()).toHaveText(['Caveman Catalog']);
  await win.getByRole('dialog', { name: 'Manage marketplaces', exact: true })
    .getByRole('button', { name: 'Close', exact: true }).click();
  await market.rowButton('Caveman').click();
  await market.confirmInstall();
  await expect.poll(async () => {
    const errors = await market.row('Caveman').getByRole('alert').allTextContents();
    return errors.length ? errors.join(' ') : win.url();
  }, { timeout: 45_000 }).toMatch(/view=installed/);
}
