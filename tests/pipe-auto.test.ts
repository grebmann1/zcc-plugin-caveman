import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { autoCompact, byteSize, formatSummary, inputLimit } from '../compact.js';
import { createPipe } from '../pipe.js';

const scope = { projectId: 'p', hostId: 'local', threadId: 't' };
const frame = (data: string) => '--zcc-stdin=gzip:' + gzipSync(data).toString('base64');
const auto = (data: string) => ['auto', 'tests', frame(data)];
const noisy = 'PASS case\n'.repeat(2_000) + 'FAIL café ⚠\n';

it('passes short text through and accounts for the CLI newline or JSON envelope', () => {
  const pipe = createPipe();
  expect(pipe.stats('p').netBytesSaved).toBe(0);
  for (const text of ['', 'ok\n', 'ok\r\n', '☕']) {
    expect(pipe.run(scope, auto(text), false).stdout).toBe(text);
  }
  expect(pipe.stats('p')).toEqual({
    calls: 4, compacted: 0, inputBytes: 10, outputBytes: 11, recoveredBytes: 0, netBytesSaved: -1,
  });
  const text = 'PASS ok\n'.repeat(200);
  const raw = pipe.run(scope, auto(text), true).stdout;
  expect(JSON.parse(raw)).toMatchObject({ text, compacted: false, reference: null, omittedLines: 0 });
  expect(pipe.stats('p').netBytesSaved).toBe(-1 + byteSize(text) - byteSize(raw));
  expect(JSON.parse(pipe.run(scope, ['compact', 'tests', frame(text)], true).stdout).compacted).toBe(true);
});

it('includes the recovery footer and charges every scoped read, including paging hints and JSON', () => {
  const pipe = createPipe();
  const summary = pipe.run(scope, auto(noisy), false).stdout;
  const reference = summary.match(/show ([a-f0-9-]{36})/)![1];
  expect(summary).toBe(formatSummary('tests', autoCompact('tests', noisy), reference));
  const saved = byteSize(noisy) - byteSize(summary);
  expect(pipe.stats('p')).toMatchObject({ calls: 1, compacted: 1, netBytesSaved: saved });
  const show = ['show', reference];
  for (const other of [{ projectId: 'q' }, { threadId: 'u' }, { hostId: 'remote' }])
    expect(() => pipe.run({ ...scope, ...other }, show, false)).toThrow('unavailable');
  expect(() => pipe.run(scope, [...show, '--lines', '0-1'], true)).toThrow();
  expect(pipe.stats('p').recoveredBytes).toBe(0);
  const first = pipe.run(scope, show, false);
  expect(first.stderr).toContain('Next:');
  const bytes = byteSize(first.stdout + first.stderr);
  const line = ['show', reference, '--lines', '2001-2001'];
  const recovered = pipe.run(scope, line, true).stdout;
  expect(JSON.parse(recovered).text).toBe('FAIL café ⚠\n');
  const again = pipe.run(scope, show, false);
  expect(again.stdout).toBe(first.stdout);
  const total = 2 * bytes + byteSize(recovered);
  expect(pipe.stats('p')).toMatchObject({ recoveredBytes: total, netBytesSaved: saved - total });
  expect(pipe.stats('p').netBytesSaved).toBeLessThan(0);
  expect(pipe.stats('q').netBytesSaved).toBe(0);
  pipe.clear('p');
  expect(pipe.stats('p').netBytesSaved).toBe(0);
  expect(() => pipe.run(scope, show, false)).toThrow('unavailable');
});

it('counts a missing final newline in a recovered text range', () => {
  const pipe = createPipe();
  const result = pipe.run(scope, auto(noisy.trimEnd()), true);
  const { reference } = JSON.parse(result.stdout);
  const last = pipe.run(scope, ['show', reference, '--lines', '2001-2001'], false);
  expect(last.stdout).toBe('FAIL café ⚠');
  expect(pipe.stats('p')).toMatchObject({
    outputBytes: byteSize(result.stdout),
    recoveredBytes: byteSize(last.stdout) + 1,
    netBytesSaved: byteSize(noisy.trimEnd()) - byteSize(result.stdout) - byteSize(last.stdout) - 1,
  });
});

it('declines marginal reductions after JSON escaping without retaining or evicting originals', () => {
  const pipe = createPipe();
  const old = JSON.parse(pipe.run(scope, auto(noisy), true).stdout).reference;
  const source = 'FAIL ' + '"'.repeat(3800) + '\n' + 'PASS a\n'.repeat(750);
  expect(autoCompact('tests', source).compacted).toBe(true);
  for (let i = 0; i < 17; i++) {
    const result = JSON.parse(pipe.run(scope, auto(source), true).stdout);
    expect(result).toMatchObject({ text: source, reference: null, compacted: false, omittedLines: 0 });
  }
  expect(pipe.stats('p')).toMatchObject({ calls: 18, compacted: 1 });
  expect(pipe.run(scope, ['show', old, '--lines', '1-1'], false).stdout).toBe('PASS case\n');
});

it('rejects excessive CLI output without charging a failed operation or returning partial data', () => {
  const pipe = createPipe();
  const atLimit = 'X'.repeat(inputLimit - 1) + '\n';
  expect(pipe.run(scope, auto(atLimit), false).stdout === atLimit).toBe(true);
  const before = pipe.stats('p');
  expect(() => pipe.run(scope, auto('X'.repeat(inputLimit)), false)).toThrow('output exceeds 1 MiB');
  expect(() => pipe.run(scope, auto('"'.repeat(600000)), true)).toThrow('output exceeds 1 MiB');
  expect(() => pipe.run(scope, ['something', 'tests', frame('ok')], true)).toThrow('auto or compact');
  expect(pipe.stats('p')).toEqual(before);
});

it('evicts original data with its accounting window', () => {
  const pipe = createPipe();
  const { reference } = JSON.parse(pipe.run(scope, auto(noisy), true).stdout);
  const input = auto('simple\n');
  for (let i = 0; i < 512; i++) pipe.run({ projectId: 'extra-' + i }, input, false);
  expect(pipe.stats('p')).toMatchObject({ calls: 0, netBytesSaved: 0 });
  expect(() => pipe.run(scope, ['show', reference], true)).toThrow('unavailable');
});
