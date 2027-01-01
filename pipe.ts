import type { CompressionStats } from './model.js';
import { randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { autoCompact, autoWorthwhile, byteSize, compact, formatSummary, inputLimit, isFormat } from './compact.js';

const prefix = '--zcc-stdin=gzip:';
const lifetime = 10 * 60_000;
const pageSize = 16000;
// The CLI adds a final LF to nonempty unterminated streams. Include it in
// the byte ledger and reject oversize output before any state is committed.
const streamBytes = (text: string) => byteSize(text) + Number(text.length > 0 && !text.endsWith('\n'));
function outputBytes(stdout: string, stderr = '') {
  const size = streamBytes(stdout) + streamBytes(stderr);
  if (size > 1024 * 1024) throw Error('Plugin output exceeds 1 MiB. Narrow the input or use plain text.');
  return size;
}

type Scope = { projectId: string; threadId?: string; hostId?: string };
type Entry = Scope & { source: string; expires: number };

function decode(value: string | undefined) {
  if (!value?.startsWith(prefix))
    throw Error('Pipe UTF-8 output with --zcc-stdin last. Use a current Zana CLI.');
  const encoded = value.slice(prefix.length);
  if (encoded.length > 196608 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
    throw Error('Invalid or oversized input.');
  try {
    const bytes = gunzipSync(Buffer.from(encoded, 'base64'), { maxOutputLength: inputLimit });
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw Error('Expected complete UTF-8 text up to 1 MiB.');
  }
}

function page(source: string, offset: number) {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset >= source.length ||
    /[\uDC00-\uDFFF]/.test(source[offset])
  )
    throw Error('Invalid offset. Use the next offset from the previous page.');
  let end = Math.min(source.length, offset + pageSize);
  if (end < source.length && /[\uDC00-\uDFFF]/.test(source[end])) end--;
  return { text: source.slice(offset, end), next: end === source.length ? null : end };
}

// Preserve line endings. A range never falls through to an unrelated page.
function lineRange(source: string, range: string) {
  const match = /^([1-9]\d{0,5})-([1-9]\d{0,5})$/.exec(range);
  if (!match) throw Error('Use --lines FIRST-LAST with one-based line numbers.');
  const first = Number(match[1]),
    last = Number(match[2]);
  const lines = source.split('\n');
  const count = lines.length - Number(source.endsWith('\n'));
  if (first > last || last > count) throw Error('Line range outside the original.');
  const text = lines.slice(first - 1, last).join('\n') + (last < lines.length ? '\n' : '');
  if (text.length > pageSize) throw Error('Range too large. Use a smaller range or show ID [offset].');
  return { text, next: null };
}

export function createPipe() {
  const usage = new Map<string, Omit<CompressionStats, 'netBytesSaved'>>();
  const counts = (id: string) =>
    usage.get(id) ?? { calls: 0, compacted: 0, inputBytes: 0, outputBytes: 0, recoveredBytes: 0 };
  function stats(id: string): CompressionStats {
    const current = counts(id);
    return {
      ...current,
      netBytesSaved: current.inputBytes - current.outputBytes - current.recoveredBytes,
    };
  }
  function record(id: string, inputBytes: number, outputBytes: number, compacted: boolean) {
    const current = counts(id);
    // A recovery must always have the matching input in its accounting window.
    if (!usage.has(id) && usage.size >= 512) clear(usage.keys().next().value!);
    usage.set(id, {
      ...current,
      calls: current.calls + 1,
      compacted: current.compacted + Number(compacted),
      inputBytes: current.inputBytes + inputBytes,
      outputBytes: current.outputBytes + outputBytes,
    });
  }
  const originals = new Map<string, Entry>();
  function clear(projectId?: string, threadId?: string) {
    if (!threadId) {
      if (projectId) usage.delete(projectId);
      else usage.clear();
    }
    for (const [id, row] of originals)
      if ((!projectId || projectId === row.projectId) && (!threadId || threadId === row.threadId))
        originals.delete(id);
  }
  function expire() {
    const now = Date.now();
    for (const [id, row] of originals) if (row.expires <= now) originals.delete(id);
  }
  function run(scope: Scope, argv: string[], json: boolean) {
    expire();
    const [verb, value, arg] = argv;
    if (verb === 'show') {
      if (
        arg === '--lines'
          ? argv.length !== 4
          : argv.length > 3 || (arg !== undefined && !/^\d{1,7}$/.test(arg))
      )
        throw Error('Use show ID [offset] or show ID --lines FIRST-LAST.');
      const row = originals.get(value);
      if (
        !row ||
        row.projectId !== scope.projectId ||
        row.threadId !== scope.threadId ||
        row.hostId !== scope.hostId
      )
        throw Error('Original unavailable in this scope or expired.');
      const result = arg === '--lines' ? lineRange(row.source, argv[3]) : page(row.source, Number(arg ?? 0));
      const stdout = json ? JSON.stringify(result) + '\n' : result.text;
      const stderr = result.next !== null && !json
        ? 'Next: zcc caveman show ' + value + ' ' + result.next + '\n'
        : '';
      const size = outputBytes(stdout, stderr);
      const totals = usage.get(scope.projectId);
      if (totals) totals.recoveredBytes += size;
      return { exitCode: 0, stdout, ...(stderr ? { stderr } : {}) };
    }
    if ((verb !== 'auto' && verb !== 'compact') || argv.length !== 3 || !isFormat(value))
      throw Error('Use auto or compact with tests|logs|search|diff --zcc-stdin.');
    const source = decode(arg);
    const result = verb === 'auto' ? autoCompact(value, source) : compact(value, source);
    const passthrough = () => {
      const stdout = json
        ? JSON.stringify({
            text: source,
            originalBytes: result.originalBytes,
            originalLines: result.originalLines,
            omittedLines: 0,
            clippedLines: 0,
            omittedDiagnostics: 0,
            compacted: false,
            reference: null,
          }) + '\n'
        : source;
      record(scope.projectId, result.originalBytes, outputBytes(stdout), false);
      return { exitCode: 0, stdout };
    };
    if (!result.compacted) return passthrough();
    const reference = randomUUID();
    const expires = Date.now() + lifetime;
    const stdout = json
      ? JSON.stringify({ ...result, reference, expires }) + '\n'
      : formatSummary(value, result, reference);
    // JSON escaping can erase savings even when the plain-text preview fits.
    const size = outputBytes(stdout);
    if (verb === 'auto' && !autoWorthwhile(result.originalBytes, size)) return passthrough();
    record(scope.projectId, result.originalBytes, size, true);
    if (originals.size >= 16) originals.delete(originals.keys().next().value!);
    originals.set(reference, { ...scope, source, expires });
    return { exitCode: 0, stdout };
  }
  return { run, expire, clear, stats };
}
