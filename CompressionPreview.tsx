import { useMemo, useState } from 'react';
import { PopoverPicklist } from '@zana-ai/zcc-ui/popover-picklist';
import { autoCompact, AUTO_MIN_BYTES, compact, formats, formatSummary, byteSize, inputLimit, type Format } from './compact.js';
import type { CompressionStats } from './model.js';

const examples = {
  tests:
    Array.from({ length: 80 }, (_, i) => 'PASS parser-' + i + '.test.ts').join('\n') +
    '\nFAIL session.test.ts:42\nExpected 3 attempts, received 2\nTests 1 failed | 80 passed',
  logs: 'INFO Polling worker\n'.repeat(120) + 'WARN Retry delayed\nERROR job failed at worker.ts:78',
  search:
    Array.from({ length: 80 }, (_, i) => 'src/router.ts:' + (i + 1) + ': route()').join('\n') +
    '\nsrc/app.ts:38: route()',
  diff:
    'diff --git a/router.ts b/router.ts\n--- a/router.ts\n+++ b/router.ts\n@@ -1,40 +1,40 @@\n' +
    ' unchanged\n'.repeat(39) +
    '-return false\n+return true',
};
const largeExamples = {
  tests:
    Array.from({ length: 600 }, (_, i) => 'PASS parser-' + i + '.test.ts').join('\n') +
    '\nFAIL session.test.ts:42\nExpected 3 attempts, received 2\nTests 1 failed | 600 passed',
  logs: 'INFO Polling worker\n'.repeat(600) + 'WARN Retry delayed\nERROR job failed at worker.ts:78',
  search:
    Array.from({ length: 600 }, (_, i) => 'src/router.ts:' + (i + 1) + ': route()').join('\n') +
    '\nsrc/app.ts:38: route()',
  diff:
    'diff --git a/router.ts b/router.ts\n--- a/router.ts\n+++ b/router.ts\n@@ -1,603 +1,603 @@\n' +
    ' export function route() {\n' + '   // unchanged context\n'.repeat(600) +
    '-  return false\n+  return true\n }\n',
};
const commands = {
  tests: 'pnpm test 2>&1',
  logs: 'cat build.log',
  search: 'rg -n route src',
  diff: 'git diff',
};
const row = { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 } as const;
const output = {
  background: 'var(--bg-base)',
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
  overflow: 'auto',
  fontSize: 12,
  borderRadius: 8,
  padding: 12,
  maxHeight: 220,
} as const;
const muted = { color: 'var(--text-muted)', lineHeight: 1.5 };
export function CompressionPreview({ stats, mode }: { stats: CompressionStats; mode: 'compact' | 'auto' }) {
  const auto = mode === 'auto';
  const [large, setLarge] = useState(auto);
  const net = stats.netBytesSaved ?? (stats.inputBytes - stats.outputBytes - stats.recoveredBytes);
  const [format, setFormat] = useState<Format>('tests');
  const [paste, setPaste] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const source = paste ?? (large ? largeExamples : examples)[format];
  const result = useMemo(() => {
    try {
      const reduced = auto ? autoCompact(format, source) : compact(format, source);
      // A real recovery ID is always 36 ASCII bytes. Previews never retain text.
      const rendered = formatSummary(format, reduced, '0'.repeat(36));
      const returnedBytes = byteSize(rendered) + Number(!!rendered && !rendered.endsWith('\n'));
      return { ...reduced, returnedBytes };
    } catch {
      return null;
    }
  }, [auto, format, source]);
  return (
    <section aria-label="Compression">
      <h2 style={{ fontSize: 15, margin: 0 }}>Input compression</h2>
      {stats.calls > 0 ? (
        <div aria-live="polite" style={{ margin: '12px 0' }}>
          <strong style={{ fontSize: 19, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
            {Math.abs(net).toLocaleString()} {net < 0 ? 'extra bytes' : 'bytes saved'} after recovery
          </strong>
          <p style={muted}>
            {stats.compacted} of {stats.calls} piped results shortened · {stats.inputBytes.toLocaleString()}{' '}
            bytes in · {stats.outputBytes.toLocaleString()} bytes out · {stats.recoveredBytes.toLocaleString()}{' '}
            bytes retrieved
          </p>
          <small style={muted}>Counts every retrieval since the last mode change or reload. Byte counts do not measure token costs.</small>
        </div>
      ) : (
        <p style={muted}>
          {auto
            ? 'Use this pipe in a test or build script. Existing Caveman compact pipes also follow Auto in this Project.'
            : 'Pipe noisy output through Caveman before the agent reads it. Other commands are unchanged.'}
        </p>
      )}
      <div style={row}>
        <PopoverPicklist
          ariaLabel="Output format"
          value={format}
          searchable={false}
          options={formats.map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))}
          onChange={(v) => {
            setFormat(v);
            setFull(false);
          }}
        />
        {paste === null && (
          <button onClick={() => { setLarge(!large); setFull(false); }}>
            {large ? 'Try short sample' : 'Try long sample'}
          </button>
        )}
        <button
          onClick={() => {
            setPaste(paste === null ? '' : null);
            setFull(false);
          }}
        >
          {paste === null ? 'Paste text' : 'Use sample'}
        </button>
      </div>
      <pre style={output}>
        {'set -o pipefail\n' + commands[format] + ' | zcc caveman ' + mode + ' ' + format + ' --zcc-stdin'}
      </pre>
      {paste !== null && (
        <textarea
          aria-label="Text to preview"
          placeholder="Paste output here. Preview stays in this panel."
          value={paste}
          maxLength={inputLimit}
          onChange={(e) => setPaste(e.currentTarget.value)}
          style={{ width: '100%', minHeight: 88, resize: 'vertical' }}
        />
      )}
      <div style={row}>
        <button aria-pressed={!full} onClick={() => setFull(false)}>
          Summary
        </button>
        <button aria-pressed={full} onClick={() => setFull(true)}>
          Original
        </button>
        <small aria-live="polite" style={muted}>
          {paste === null ? 'Sample' : 'Local preview'}
          {result
            ? ' · ' +
              result.originalBytes.toLocaleString() +
              ' → ' +
              result.returnedBytes.toLocaleString() +
              ' bytes with CLI formatting'
            : ''}
        </small>
      </div>
      {result ? (
        <>
          <pre tabIndex={0} aria-label="Output preview" style={output}>
            {full ? source : result.text}
          </pre>
          <small style={muted}>
            {result.compacted
              ? result.omittedLines +
                ' lines omitted · ' +
                result.clippedLines +
                ' clipped · ' +
                result.omittedDiagnostics +
                ' priority lines omitted.'
              : auto && result.originalBytes < AUTO_MIN_BYTES
                ? 'Kept in full · below 8 KiB.'
                : auto
                  ? 'Kept in full · the summary would lose context or save less than 20%.'
                  : 'Kept in full.'}
          </small>
        </>
      ) : (
        <p role="alert">Use plain text up to 1 MiB and 100,000 lines.</p>
      )}
      <p style={muted}>
        Preview stays local and never changes your counters. Keep secrets out of the pipe. Shortened originals stay in plugin memory for up to 10 minutes. Use the
        returned <code>show</code> command to inspect them.
      </p>
    </section>
  );
}
