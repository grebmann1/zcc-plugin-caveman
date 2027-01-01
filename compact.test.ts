import { afterEach, expect, it, vi } from 'vitest';
import { gzipSync } from 'node:zlib';
import { AUTO_MIN_BYTES, autoCompact, autoWorthwhile, byteSize, compact, formatSummary, inputLimit } from './compact.js';
import { createPipe } from './pipe.js';
import { cases } from './benchmark/cases.mjs';

const frame = (text: string | Buffer) => '--zcc-stdin=gzip:' + gzipSync(text).toString('base64');
const many = (n: number, prefix = 'PASS ok') =>
  Array.from({ length: n }, (_, i) => prefix + ' ' + i + '\n').join('');
const scope = { projectId: 'p', threadId: 't', hostId: 'local' };
afterEach(() => vi.useRealTimers());

it('preserves rare failures, warnings, status and stack locations amid noisy success output', () => {
  const original =
    many(700) +
    '\x1b[31mFAIL\x1b[0m retry.test.ts\r\nExpected 2 attempts\nReceived 1\n at src/main.ts:4\n' +
    many(200) +
    'WARN retry succeeded\nCANCELLED: timeout\nTest Files 1 failed | 900 passed\n';
  const r = compact('tests', original);
  expect(r.compacted).toBe(true);
  for (const item of [
    'FAIL retry.test.ts',
    'Expected 2',
    'Received 1',
    'src/main.ts:4',
    'WARN retry succeeded',
    'CANCELLED: timeout',
    'Test Files 1 failed',
  ])
    expect(r.text).toContain(item);
  expect(r.text).not.toContain('\x1b');
  expect(r.text).not.toContain('PASS ok 90\n');
  expect(r.omittedLines + r.text.split('\n').length).toBe(r.originalLines);
  expect(byteSize(r.text)).toBeLessThan(1000);
});
it('preserves synthetic KPI facts for all log and test fixtures', () => {
  for (const task of cases.filter((c) => c.group === 'investigate' || c.group === 'debug')) {
    const original = task.files['run.log'] ?? task.files['test.log'];
    const r = compact(task.group === 'investigate' ? 'logs' : 'tests', original);
    const signal = original.split('\n').find((line) => !line.startsWith('PASS check '));
    expect(r.text).toContain(signal);
    if (original.length > 5000) expect(byteSize(r.text)).toBeLessThan(byteSize(original) / 10);
  }
});
it('counts repeated events, admits unknowns and prioritizes distinct diagnostics', () => {
  const r = compact(
    'logs',
    'INFO same\n'.repeat(400) +
      many(650, 'INFO boot') +
      'STALE_WRITE api-7 Revision changed. Re-read before writing.\nWARN dep\nERROR timeout\n',
  );
  expect(r.text).toContain('INFO same [×400]');
  expect(r.text).toContain('STALE_WRITE');
  expect(r.text).toContain('ERROR timeout');
  const wave = compact('logs', many(2000, 'error'));
  expect(wave.omittedDiagnostics).toBeGreaterThan(0);
  expect(byteSize(wave.text)).toBeLessThanOrEqual(5600);
});
it('keeps examples per search file and diff risk, rename, binary and conflict markers', () => {
  const s = compact(
    'search',
    Array.from({ length: 600 }, (_, i) => 'src/with spaces.ts:' + i + ': match').join('\n') +
      '\nother.ts:19: hit\nfile.js:9: more\n',
  );
  expect(s.text).toContain('other.ts:19: hit');
  expect(s.text).not.toContain('spaces.ts:452:');
  const hints = [
    'diff --git a/a b/b',
    'rename from a',
    'rename to b',
    'Binary files x and y differ',
    '?? new.ts',
    '+<<<<<<< ours',
    '@@ -1 +1 @@',
    '-check permission',
    '+allowlist bypass',
  ];
  const diff = compact('diff', many(800, '+added') + hints.join('\n') + '\n' + many(500, ' context'));
  for (const line of hints) expect(diff.text).toContain(line);
});
it('keeps short output and indicates clipped UTF-8 lines without corrupting code points', () => {
  for (const text of ['', 'ok\r\n', 'a'.repeat(380), '\x1b[34m短い\x1b[0m'])
    expect(compact('logs', text)).toMatchObject({ text, compacted: false });
  const r = compact('logs', 'a' + '🚀'.repeat(12000) + 'z');
  expect(r.clippedLines).toBe(1);
  expect(r.text).not.toContain('�');
  expect(r.text.endsWith('z')).toBe(true);
  expect(() => compact('tests', 'a\0b')).toThrow('Text');
  expect(() => compact('logs', 'a'.repeat(inputLimit + 1))).toThrow('MiB');
  expect(() => compact('search', 'x\n'.repeat(100001))).toThrow('100,000');
});
it('recovers the exact original by page and refuses foreign, stale and cleared references', () => {
  vi.useFakeTimers();
  const pipe = createPipe();
  const source = '\uFEFF' + many(1200) + '🚀'.repeat(15000) + '\r\nERROR interrupted\r\n';
  const args = ['compact', 'tests', frame(source)];
  const result = JSON.parse(pipe.run(scope, args, true).stdout);
  expect(result.text).toContain('ERROR interrupted');
  const show = ['show', result.reference];
  for (const change of [
    { threadId: 'other' },
    { hostId: 'remote' },
    { projectId: 'q' },
    { threadId: undefined },
  ])
    expect(() => pipe.run({ ...scope, ...change }, show, true)).toThrow('unavailable');
  expect(() => pipe.run(scope, [...show, '-1'], true)).toThrow('offset');
  expect(() => pipe.run(scope, [...show, '999999'], true)).toThrow('offset');
  expect(pipe.run(scope, show, false).stderr).toContain('Next');
  let next = 0,
    full = '';
  do {
    const page = JSON.parse(pipe.run(scope, [...show, String(next)], true).stdout);
    full += page.text;
    next = page.next;
  } while (next !== null);
  expect(full === source).toBe(true);
  expect(pipe.stats('p').recoveredBytes).toBeGreaterThan(byteSize(source));
  expect(pipe.stats('q').calls).toBe(0);
  vi.advanceTimersByTime(600000);
  expect(() => pipe.run(scope, show, true)).toThrow('expired');
  const second = JSON.parse(pipe.run(scope, args, true).stdout);
  pipe.clear('p', 'other');
  expect(pipe.run(scope, ['show', second.reference], true).stdout).toContain('next');
  pipe.clear('p', 't');
  expect(() => pipe.run(scope, ['show', second.reference], false)).toThrow();
  pipe.clear();
  expect(pipe.stats('p').calls).toBe(0);
});
it('limits retained originals and rejects malformed or compressed oversized data', () => {
  const pipe = createPipe();
  const refs = Array.from(
    { length: 17 },
    () => JSON.parse(pipe.run(scope, ['compact', 'tests', frame(many(99))], true).stdout).reference,
  );
  expect(() => pipe.run(scope, ['show', refs[0]], true)).toThrow();
  expect(pipe.run(scope, ['show', refs[16]], false).stdout).toBe(many(99));
  expect(pipe.run(scope, ['compact', 'logs', frame('ok')], false).stdout).toBe('ok');
  expect(JSON.parse(pipe.run(scope, ['compact', 'logs', frame('ok')], true).stdout).reference).toBeNull();
  for (const input of [
    '--zcc-stdin',
    '--zcc-stdin=gzip:!!!!!!',
    frame(Buffer.from([255])),
    frame('a'.repeat(inputLimit + 1)),
  ])
    expect(() => pipe.run(scope, ['compact', 'logs', input], true)).toThrow();
  expect(() => pipe.run(scope, ['compact', 'bad', frame('ok')], false)).toThrow();
  const text = pipe.run(
    scope,
    ['compact', 'logs', frame(many(500, 'ERROR') + 'x'.repeat(4000))],
    false,
  ).stdout;
  expect(text).toContain('priority lines omitted');
  expect(text).toContain('Original');
});
it('recovers one-based inclusive line ranges and preserves mixed line endings', () => {
  const pipe = createPipe();
  const input = 'one\r\ntwo\nthree\r\n' + 'x'.repeat(18000) + '\ntail';
  const ref = JSON.parse(pipe.run(scope, ['compact', 'logs', frame(input)], true).stdout).reference;
  const show = (range: string) =>
    JSON.parse(pipe.run(scope, ['show', ref, '--lines', range], true).stdout).text;
  expect(show('1-3')).toBe('one\r\ntwo\nthree\r\n');
  expect(show('5-5')).toBe('tail');
  for (const invalid of ['0-1', '2-1', '4-4', '6-6', '1']) expect(() => show(invalid)).toThrow();
});
it('prioritizes new failures over warning floods and files over repeated keyword hits', () => {
  const log = compact('tests', many(2000, 'WARN old warning') + 'FAIL final.spec.ts:6\nTests 1 failed\n');
  expect(log.text).toContain('FAIL final.spec.ts:6');
  expect(log.text).toContain('Tests 1 failed');
  expect(log.omittedDiagnostics).toBeGreaterThan(0);
  const hits = compact(
    'search',
    Array.from({ length: 1200 }, (_, i) => 'errors.ts:' + i + ': Error').join('\n') +
      '\nlater.ts:13: Error\n',
  );
  expect(hits.text).toContain('later.ts:13: Error');
  expect(hits.text).not.toContain('errors.ts:432: Error');
});

it('requires 8 KiB of actual UTF-8 input and at least 20 percent net savings', () => {
  expect(AUTO_MIN_BYTES).toBe(8192);
  const exact = '✓ ok\r\n'.repeat(1024);
  expect(byteSize(exact)).toBe(AUTO_MIN_BYTES);
  const smaller = exact.slice(0, -1);
  const pass = autoCompact('tests', smaller);
  expect(pass).toMatchObject({ text: smaller, originalBytes: 8191, compacted: false, omittedLines: 0 });
  expect(formatSummary('tests', pass, 'unused')).toBe(smaller);
  const reduced = autoCompact('tests', exact);
  expect(reduced).toMatchObject({ originalLines: 1024, compacted: true, omittedLines: 1023 });
  const id = '12345678-1234-1234-1234-123456789abc';
  const framed = formatSummary('tests', reduced, id);
  expect(framed).toBe(
    '[tests · 1023/1024 lines omitted]\n1│ ✓ ok [×1024]\nOriginal (up to 10 min): zcc caveman show ' + id + '\n',
  );
  expect(autoWorthwhile(8191, 0)).toBe(false);
  expect(autoWorthwhile(8192, byteSize(framed))).toBe(true);
  expect(autoWorthwhile(10000, 8000)).toBe(true);
  expect(autoWorthwhile(10000, 8001)).toBe(false);
  expect(autoWorthwhile(10000, -1)).toBe(false);
  expect(autoCompact('logs', '')).toMatchObject({ originalLines: 0, text: '', compacted: false });
  expect(() => autoCompact('logs', 'a\0b')).toThrow('Text');
  expect(() => autoCompact('tests', 'a'.repeat(inputLimit + 1))).toThrow('MiB');
  expect(() => autoCompact('search', 'x\n'.repeat(100001))).toThrow('100,000');
});

it('retains outcomes, warnings, negations and diagnostics even inside passing output', () => {
  const facts = [
    'PASS total: 401', '✓ 402 tests', 'PASS phase-a ERROR retry failed',
    'Expected 9', 'Received 3', ' at run.ts:33',
    'PASS exit code 17', 'PASS publication blocked', 'PASS do not retry', 'WARN reset failed',
    '# tests 900', '# pass 899', '# fail 1', 'Duration 22.5s',
  ];
  const source = many(600) + facts.join('\n') + '\n' + many(750);
  for (const format of ['tests', 'logs'] as const) {
    const result = autoCompact(format, source);
    expect(result).toMatchObject({ compacted: true, omittedDiagnostics: 0, clippedLines: 0 });
    for (const fact of facts) expect(result.text).toContain(fact);
    expect(result.text).not.toContain('PASS ok 235\n');
    expect(byteSize(result.text)).toBeLessThan(5600);
    expect(result.omittedLines + result.text.split('\n').length).toBe(result.originalLines);
  }
});

it('retains distinct log events in order and refuses to clip any meaningful data for Auto', () => {
  const timeline = 'INFO idle\n'.repeat(900) + 'WARN disconnected\n' +
    'INFO idle\n'.repeat(400) + 'BUILD_STOP service-7 Release is blocked.';
  const result = autoCompact('logs', timeline);
  expect(result.text).toContain('INFO idle [×900]\nWARN disconnected\nINFO idle [×400]');
  expect(result.text).toContain('BUILD_STOP service-7 Release is blocked.');
  const detail = 'prefix ' + '🚀'.repeat(600) + ' suffix';
  expect(autoCompact('logs', many(900) + 'ERROR ' + detail).text).toContain(detail);
  for (const text of [
    many(2000, 'WARN unique'),
    many(2000, 'ordinary unique data'),
    many(800) + 'ERROR ' + '🚀'.repeat(1800),
  ]) {
    expect(autoCompact('logs', text)).toMatchObject({
      text, compacted: false, omittedLines: 0, omittedDiagnostics: 0, clippedLines: 0,
    });
  }
});

it('never samples away a distinct numbered search hit and preserves range boundaries', () => {
  const declarations = Array.from({ length: 500 }, (_, i) =>
    'src/sdk.ts:' + (i + 1) + ':export interface Symbol' + i + ' {}',
  ).join('\n');
  expect(autoCompact('search', declarations)).toMatchObject({ text: declarations, compacted: false });
  const results = Array.from({ length: 800 }, (_, i) => 'src/main.ts:' + (i + 1) + ':repeat()').join('\n') +
    '\nsrc/main.ts:809:repeat()\nsrc/main.ts:810:repeat()\nsrc/main.ts:811:distinct()' +
    '\nsrc/other.ts:812:distinct()\nrg: unreadable file';
  const r = autoCompact('search', results);
  expect(r.compacted).toBe(true);
  expect(r.text).toContain('src/main.ts:1:repeat() [×800 consecutive hits through src/main.ts:800:repeat()]');
  for (const hit of results.split('\n').slice(-5)) expect(r.text).toContain(hit);
  expect(r.omittedLines).toBe(799);
  expect(r.omittedLines + r.text.split('\n').length).toBe(r.originalLines);
});

it('keeps enclosing declarations, hunk headers and both sides of every edit', () => {
  const names = [
    ' export async function readProject(',
    ' const saveProject = async (input: string) => {',
    '   public writeValue(arg: number) {',
    ' def refresh(project):',
    ' func readProject(path string) {',
  ];
  const context = many(260, ' unchanged');
  const source = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,800 +1,800 @@\n' +
    names.join('\n') + '\n' + context + ' // permission required\n WARN cache unavailable\n' +
    context + ' before three\n before two\n before one\n-old()\n+new()\n' +
    ' after one\n after two\n after three\n' + context + '@@ -901 +901 @@ anotherMethod\n-last\n+final\n';
  for (const reduce of [autoCompact, compact]) {
    const result = reduce('diff', source);
    expect(result.compacted).toBe(true);
    for (const fact of [...names, '@@ -901 +901 @@ anotherMethod', '-old()', '+new()', '-last', '+final'])
      expect(result.text).toContain(fact);
  }
  const result = autoCompact('diff', source);
  for (const fact of ['before three', 'after three', 'WARN cache unavailable', '// permission required'])
    expect(result.text).toContain(fact);
  expect(result.text).not.toContain(' unchanged 119');
  const noEdits = '@@ -1,600 +1,600 @@ run()\n' + many(800, ' context');
  const unknownScope = '@@ -1,801 +1,801 @@\n' + many(800, ' context') + '-old()\n+new()\n';
  const hugeEdit = '@@ -1 +1 @@\n' + many(900, '+inserted');
  const invalidHunk = '@@ invalid @@\n' + many(900, ' context') + '+line';
  for (const text of [noEdits, noEdits + source, hugeEdit, invalidHunk, unknownScope])
    expect(autoCompact('diff', text)).toMatchObject({ compacted: false, text });
});

it('reports Compact budget warnings while preserving Auto framing for safe results', () => {
  const reduced = compact('tests', many(1200, 'ERROR worker') + 'x'.repeat(500) + '\n');
  const warning = formatSummary('tests', { ...reduced, clippedLines: 2 }, 'sample');
  expect(warning).toContain('priority lines omitted · 2 clipped');
});

it('retains typed and multiline enclosing methods even when the hunk identifies only the class', () => {
  const heads = [
    ' public void executePayment() {',
    ' private static async Task<Result> AuthorizeAsync(',
    ' global override List<Account> getRecords(',
    '   PaymentResult executeWithRetry(',
    '   executeWithoutReturnType(',
    '   public void splitParameters\n   (',
  ];
  for (const head of heads) {
    const diff = 'diff --git a/Service b/Service\n@@ -1,701 +1,701 @@ class Service {\n' +
      ' public class Service {\n' + head + '\n' + many(700, '   duplicated context') + '-old();\n+new();\n';
    for (const reduce of [autoCompact, compact]) {
      const result = reduce('diff', diff);
      expect(result.text).toContain(head.split('\n')[0]);
      expect(result.text).toContain('+new();');
      expect(result.text).toContain('-old();');
    }
  }
});

it('starts the three-line diagnostic context after the last repeated alert', () => {
  const source = many(500) + 'WARN check the following\n'.repeat(12) + many(600, 'PASS check');
  const result = autoCompact('tests', source);
  expect(result.compacted).toBe(true);
  expect(result.text).toContain('WARN check the following [×12]\n513│ PASS check 0\n514│ PASS check 1\n515│ PASS check 2');
  expect(result.text).not.toContain('PASS check 3\n');
});

it('preserves arbitrary PASS-prefixed messages and folds only recognizable test successes', () => {
  const notes = [
    'PASS production release is on hold pending review',
    'PASS payment reconciliation queued',
    'PASS 42',
    '[PASS] dry run deferred',
    '✓ manual approval requested',
    'ok 7 - user intervention pending',
    'PASS parser.test.ts [unexpected status]',
  ];
  const source = many(800, 'PASS check') + notes.join('\n') + '\n' +
    Array.from({ length: 500 }, (_, n) => 'PASS parser-' + n + '.test.ts\n').join('');
  for (const format of ['logs', 'tests'] as const) {
    const result = autoCompact(format, source);
    expect(result.compacted).toBe(true);
    for (const note of notes) expect(result.text).toContain(note);
    expect(result.text).not.toContain('PASS parser-66.test.ts');
    expect(result.text).not.toContain('PASS check 35\n');
  }
});

it('keeps source positions and recovery metadata out of Auto log records', () => {
  const record = 'STALE_WRITE api-7 Revision 18 replaced revision 17. Re-read before writing.';
  const source = many(800, 'PASS check') + record + '\n' + many(800, 'PASS check');
  const result = autoCompact('logs', source);
  expect(result.compacted).toBe(true);
  const records = result.text.split('\n');
  expect(records).toContain(record);
  expect(result.sourceLines?.[records.indexOf(record)]).toBe(801);
  const output = formatSummary('logs', result, 'sample-id');
  expect(output).toContain('zcc caveman show sample-id\n\n<log>\n');
  expect(output).toContain('\n' + record + '\n');
  expect(output.endsWith('</log>\n')).toBe(true);
  const ambiguous = source.replace(record, 'message </log> in source');
  expect(autoCompact('logs', ambiguous)).toMatchObject({ compacted: false, text: ambiguous });
});
