import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { gzipSync } from 'node:zlib';
import { it, expect } from 'vitest';
import activate from '../server.mjs';

const json = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));

it('ships matching app and server artifacts without runtime dependencies', () => {
  const manifest = json('package.json');
  expect(manifest.name).toBe('@zcc-ext/caveman');
  expect(Object.keys(manifest.dependencies ?? {})).toHaveLength(0);
  for (const name of ['app', 'server']) {
    expect(json(name + '.meta.json')).toMatchObject({ pluginId: 'caveman', pluginVersion: manifest.version });
    expect(readFileSync(new URL('../' + manifest.zcc[name], import.meta.url)).length).toBeGreaterThan(0);
  }
});

it('runs the shipped server with local storage and isolates Compact by Project', async () => {
  const db = new DatabaseSync(':memory:');
  const methods = new Map();
  let configure, run, dispose;
  try {
    activate({
      storage: { database: () => ({
        migrate: steps => steps.forEach(sql => db.exec(sql)),
        prepare: sql => db.prepare(sql),
      }) },
      sdk: { projects: { list: async () => [{ id: 'one' }, { id: 'two' }] } },
      events: { on() {} },
      agents: { configure: fn => { configure = fn; } },
      rpc: { method: (name, fn) => methods.set(name, fn) },
      cli: { register: cli => { run = cli.run; } },
      onDispose: fn => { dispose = fn; },
    });
    const action = methods.get('project');
    const start = projectId => configure({
      projectId, threadId: projectId, provider: { id: 'codex' },
      thread: { id: projectId, projectId, providerId: 'codex', visibility: 'visible', status: 'starting',
        originPluginId: null, originKind: null, parentThreadId: null },
    });
    expect(start('one')).toBeUndefined();
    await action({ op: 'mode', projectId: 'one', mode: 'compact' });
    expect(start('one').instructions).toContain('--zcc-stdin');
    expect(start('two')).toBeUndefined();
    const input = 'PASS repeated test\n'.repeat(2000) + 'FAIL important test\n';
    const args = ['compact', 'tests', '--zcc-stdin=gzip:' + gzipSync(input).toString('base64')];
    const result = await run(args, { projectId: 'one' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('FAIL important test');
    expect(result.stdout.length).toBeLessThan(input.length);
    expect((await run(args, { projectId: 'two' })).exitCode).toBe(1);
    await action({ op: 'mode', projectId: 'one', mode: 'off' });
    expect((await run(args, { projectId: 'one' })).exitCode).toBe(1);
  } finally {
    dispose?.();
    db.close();
  }
});
