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

it.each(['auto', 'compact'])('isolates the shipped %s worker by Project and reports recovery overhead', async mode => {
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
    const selected = JSON.parse((await run(['mode', mode], { projectId: 'one' })).stdout);
    expect(selected.mode).toBe(mode);
    if (mode === 'auto') expect(start('one')).toBeUndefined();
    else expect(start('one').instructions).toContain('--zcc-stdin');
    expect(start('two')).toBeUndefined();
    const input = 'PASS repeated test\n'.repeat(2000) + 'FAIL important test\n';
    const args = [mode, 'tests', '--zcc-stdin=gzip:' + gzipSync(input).toString('base64')];
    const result = await run(args, { projectId: 'one' });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('FAIL important test');
    expect(result.stdout.length).toBeLessThan(input.length);
    const ref = result.stdout.match(/show ([a-f0-9-]+)/)[1];
    const stats = async () => (await action({ op: 'stats', projectId: 'one' })).compression;
    const before = await stats();
    expect(before.netBytesSaved).toBe(Buffer.byteLength(input) - Buffer.byteLength(result.stdout));
    const line = await run(['show', ref, '--lines', '2001-2001'], { projectId: 'one' });
    expect(line.stdout).toBe('FAIL important test\n');
    expect((await stats()).netBytesSaved).toBe(before.netBytesSaved - Buffer.byteLength(line.stdout));
    expect((await run(args, { projectId: 'two' })).exitCode).toBe(1);
    await action({ op: 'mode', projectId: 'one', mode: 'off' });
    expect((await run(args, { projectId: 'one' })).exitCode).toBe(1);
  } finally {
    dispose?.();
    db.close();
  }
});
