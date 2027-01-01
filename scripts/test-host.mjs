// Exercise real Zana integrations without keeping a second copy in the app repository.
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const source = fileURLToPath(new URL('../', import.meta.url));
const electron = process.argv.includes('--electron');
if (!process.env.ZANA_CHECKOUT) throw Error('Set ZANA_CHECKOUT to a disposable, prepared Zana checkout.');
const host = resolve(process.env.ZANA_CHECKOUT);
if (!existsSync(join(host, 'e2e/fixtures/app.ts')) || !existsSync(join(host, 'apps/server/src/plugins/plugin-service.ts')))
  throw Error('Expected a Zana source checkout.');
const stage = mkdtempSync(join(host, electron ? 'e2e' : 'plugins', 'caveman-check-'));
try {
  for (const name of readdirSync(source)) {
    if (/^(?:package\.json|(?:app|server)\.meta\.json|app\.js|server\.mjs|(?:app|CompressionPreview|model|pipe|server|compact)\.tsx?)$/.test(name))
      cpSync(join(source, name), join(stage, name));
  }
  const files = readdirSync(join(source, 'host-tests')).filter(name =>
    electron ? name.endsWith('.spec.ts') || name === 'install.ts' : /\.test\.tsx?$/.test(name));
  for (const name of files) cpSync(join(source, 'host-tests', name), join(stage, name));
  // The staged manifest is under plugins/* and could be discovered as a
  // workspace package by pnpm. Run the already installed Vitest directly.
  const args = electron
    ? ['test:e2e', '--', ...files.filter(f => f.endsWith('.spec.ts')).map(f => relative(host, join(stage, f)))]
    : [join(host, 'node_modules/vitest/vitest.mjs'), 'run', relative(host, stage)];
  const result = spawnSync(electron ? 'pnpm' : process.execPath, args, { cwd: host, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(stage, { recursive: true, force: true });
}
