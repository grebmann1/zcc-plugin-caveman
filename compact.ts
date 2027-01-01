// Shared by the local preview and the plugin worker. No file or process access.
export const formats = ['tests', 'logs', 'search', 'diff'] as const;
export type Format = (typeof formats)[number];
export const inputLimit = 1024 * 1024;
export const AUTO_MIN_BYTES = 8192;
const bodyLimit = 5600;
const encoder = new TextEncoder();
export const byteSize = (s: string) => encoder.encode(s).length;
export function isFormat(s: unknown): s is Format {
  return formats.some((v) => v === s);
}
export type Reduction = {
  text: string;
  originalBytes: number;
  originalLines: number;
  omittedLines: number;
  clippedLines: number;
  omittedDiagnostics: number;
  compacted: boolean;
  /** Auto log rows retain their original positions out of band for JSON consumers. */
  sourceLines?: number[];
};

const critical =
  /\b(?:fail(?:ed|ures?)?|failing|errors?|fatal|panic|warn(?:ings?)?|flaky|exception|traceback|abort(?:ed)?|cancel(?:led|ed)?|timed? ?out|timeout|denied|conflict|unsafe|retry|retrying|skipped|exit code)\b|[×✗✖]|\b\w+Error\b/i;
const failure =
  /\b(?:fail(?:ed|ures?)?|errors?|fatal|panic|traceback|exception|cancelled|timeout|timed out|exit code)\b|[×✗✖]|\b\w+Error\b/i;
const success = /^\s*(?:PASS\b|[✓✔]|ok \d+\b|\[PASS\])/i;
const summary =
  /^\s*(?:Test (?:Files|Suites)|Tests?\s+\d|Duration\s+\d|\d+ (?:tests? |specs? )?(?:passed|failed|skipped)|Ran all test suites|Snapshots:)/i;
const diffHeader =
  /^(?:diff --git |@@|[+-]{3} |(?:new|deleted) file mode|(?:rename|copy) (?:from|to) |Binary files |GIT binary patch|[?]{2} |[A-Z?]{1,2}\s|[+ -]?(?:<{7}|={7}|>{7}))/;
const sensitive =
  /\b(?:auth(?:orize|entication)?|token|password|permissions?|secrets?|admin|security|allowlist|credential|bypass)\b/i;
const color = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;

// A diff may put the enclosing declaration in the hunk heading or an unchanged
// context line far from the edit. Preserve both, even for wide-context diffs.
const declaration = /\b(?:function|class|interface|enum|struct|impl|trait|def|fn|func|fun|sub|module|namespace|protocol)\b/;
const variableFunction = /^(?:(?:export|declare)\s+)*(?:const|let|var)\s+[^=]+=\s*(?:async\s*)?(?:function\b|\(|[\w$]+\s*=>)/;
// A typed return value can contain generics, arrays or namespaces. Keep plausible
// method heads even when the argument list or opening brace spans multiple lines.
const methodHead = /^[\w$@][\w$@. \t?,<>\[\]:]*\(/;
function isDeclaration(line: string, next?: string) {
  if (!line.startsWith(' ')) return false;
  const head = line.trimStart();
  return declaration.test(head) || variableFunction.test(head) ||
    (methodHead.test(head) && !head.endsWith(';')) || !!next?.trimStart().startsWith('(');
}
const isDiagnostic = (line: string) =>
  critical.test(line) || summary.test(line) || /^\s*[A-Z][A-Z0-9]{1,40}_[A-Z0-9_]+\b/.test(line);

export function formatSummary(format: Format, result: Reduction, reference: string): string {
  if (!result.compacted) return result.text;
  const warnings = [
    result.omittedDiagnostics ? result.omittedDiagnostics + ' priority lines omitted' : '',
    result.clippedLines ? result.clippedLines + ' clipped' : '',
  ].filter(Boolean);
  const header = '[' + format + ' · ' + result.omittedLines + '/' + result.originalLines + ' lines omitted';
  const title = header + (warnings.length ? ' · ' + warnings.join(' · ') : '') + ']';
  const recovery = 'Original (up to 10 min): zcc caveman show ' + reference;
  // Keep metadata away from the first field of each incident. A numeric
  // prefix can otherwise be confused with an error or service identifier.
  if (format === 'logs' && result.sourceLines) {
    return 'Caveman summary ' + title + '\n' + recovery + '\n\n<log>\n' + result.text + '\n</log>\n';
  }
  return title + '\n' + result.text + '\n' + recovery + '\n';
}

export function autoWorthwhile(inputBytes: number, outputBytes: number): boolean {
  return inputBytes >= AUTO_MIN_BYTES && outputBytes >= 0 && outputBytes * 5 <= inputBytes * 4;
}

function parse(original: string) {
  const originalBytes = byteSize(original);
  if (originalBytes > inputLimit) throw Error('Input exceeds 1 MiB.');
  if (original.includes('\0')) throw Error('Text input required.');
  const source = original.endsWith('\n') ? original.slice(0, -1) : original;
  const lines = original.length ? source.split('\n') : [];
  const originalLines = lines.length;
  const unchanged = {
    text: original,
    originalBytes,
    originalLines,
    omittedLines: 0,
    clippedLines: 0,
    omittedDiagnostics: 0,
    compacted: false,
  };
  if (lines.length > 100000) throw Error('More than 100,000 lines. Narrow the input.');
  return { lines, unchanged };
}

// Smaller rank wins. Selection is bounded before restoring the source order.
export function compact(format: Format, original: string): Reduction {
  const { lines, unchanged } = parse(original);
  const { originalBytes, originalLines } = unchanged;
  if (originalBytes < 360) return unchanged;
  const ranks: number[][] = [[], [], [], [], []];
  const important = new Set<number>();
  const seen = new Map<string, number>();
  const repeats = new Map<number, number>();
  const paths = new Map<string, number>();
  const clean = lines.map((line) => line.replace(color, '').replace(/\r$/, ''));
  let following = 0;
  for (const [i, line] of clean.entries()) {
    const key = line.trim();
    if (!key) continue;
    const alert = isDiagnostic(line);
    let rank = 4;
    if (format === 'search') {
      // Matching the word "error" in hundreds of hits should not crowd out a different file.
      const match = /^(.{1,1024}?):\d+[:-]/.exec(line);
      if (match) {
        const count = paths.get(match[1]) ?? 0;
        paths.set(match[1], count + 1);
        rank = count === 0 ? 1 : count === 1 ? 2 : 4;
      } else rank = alert ? 0 : 2;
    } else if (format === 'diff') {
      if (diffHeader.test(line) || isDeclaration(line, clean[i + 1])) rank = 1;
      else if (/^[+-]/.test(line)) rank = sensitive.test(line) || alert ? 0 : 2;
      else rank = alert ? 1 : 4;
    } else {
      const repeat = seen.get(key);
      if (repeat !== undefined && (!following || alert)) {
        repeats.set(repeat, (repeats.get(repeat) ?? 1) + 1);
        if (alert) following = 3;
        continue;
      }
      seen.set(key, i);
      if (alert) {
        rank = failure.test(line) || summary.test(line) ? 0 : 1;
        following = 3;
      } else if (following > 0) {
        rank = 1;
        following--;
      } else rank = success.test(line) ? 4 : 3;
    }
    if (rank <= 1) important.add(i);
    if (rank === 4 && i > 1 && i < lines.length - 2) continue;
    if (rank >= 2 && (i < 2 || i >= lines.length - 2)) rank = 2;
    ranks[rank].push(i);
  }
  const selected = new Map<number, string>();
  let used = 0,
    clippedLines = 0;
  for (const indices of ranks) {
    for (const i of indices) {
      if (used >= bodyLimit - 10) break;
      const line = clean[i];
      let snippet = line;
      if (line.length > 460) {
        snippet =
          line.slice(0, 320).replace(/[\uD800-\uDBFF]$/, '') +
          ' … ' +
          line.slice(-120).replace(/^[\uDC00-\uDFFF]/, '');
      }
      const rendered = i + 1 + '│ ' + snippet + (repeats.has(i) ? ' [×' + repeats.get(i) + ']' : '');
      const cost = byteSize(rendered) + 1;
      if (used + cost > bodyLimit) continue;
      if (snippet !== line) clippedLines++;
      used += cost;
      selected.set(i, rendered);
    }
  }
  const omittedLines = originalLines - selected.size;
  if (!omittedLines && !clippedLines) return unchanged;
  const omittedDiagnostics = [...important].filter((i) => !selected.has(i)).length;
  const text = [...selected.keys()]
    .sort((a, b) => a - b)
    .map((i) => selected.get(i))
    .join('\n');
  // Budget for the status, omission counts and recovery command as well.
  if (byteSize(text) + 280 >= originalBytes) return unchanged;
  return { ...unchanged, text, omittedLines, clippedLines, omittedDiagnostics, compacted: true };
}

// Only coalesce identical matches on consecutive numbered source lines.
// Sampling the first hits per file can hide the requested symbol or location.
const numberedHit = /^(.{1,1024}?):([1-9]\d{0,8}):(.*)$/;
function lastMatchingHit(lines: string[], start: number) {
  const first = numberedHit.exec(lines[start]);
  if (!first) return start;
  let last = start;
  while (last + 1 < lines.length) {
    const next = numberedHit.exec(lines[last + 1]);
    if (
      !next ||
      first[1] !== next[1] ||
      first[3] !== next[3] ||
      Number(next[2]) !== Number(first[2]) + (last + 1 - start)
    ) break;
    last++;
  }
  return last;
}

// A pass marker can itself be a count or carry a warning. Keep those lines.
const passingTest =
  /^\s*(?:PASS|\[PASS\]|[✓✔])\s+(?:(?:check|ok|test|case)[ #_-]+\d+|\S+\.(?:test|spec)\.[a-z\d]{1,10})\s*$/i;
const resultCount =
  /\b(?:\d+\s+(?:tests?|suites?|passed|failed|skipped|errors?|warnings?)|(?:total|passed|failed|skipped|tests?|suites?)\s*[:=]\s*\d+)\b/i;
const caution = /\b(?:blocked|critical|forbidden|never|not|lost|deprecated|incomplete)\b/i;
const hunk = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$/;

// Auto never clips lines or samples arbitrary distinct matches. If the facts
// do not fit in the summary, return the original rather than a partial answer.
export function autoCompact(format: Format, original: string): Reduction {
  const { lines, unchanged } = parse(original);
  if (unchanged.originalBytes < AUTO_MIN_BYTES) return unchanged;
  const clean = lines.map((line) => line.replace(color, '').replace(/\r$/, ''));
  const kept: string[] = [];
  const sourceLines = format === 'logs' ? [] as number[] : undefined;
  let used = 0;
  let inHunk = false;
  let hasScope = false;
  let sawChange = false;
  let omittedContext = false;
  let contextUntil = -1;
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i];
    const start = i;
    let suffix = '';
    if (format === 'diff') {
      if (line.startsWith('diff --git ') || line.startsWith('@@')) {
        if (omittedContext && !sawChange) return unchanged;
        const heading = hunk.exec(line);
        inHunk = !!heading;
        hasScope = !!heading?.[1].trim();
        sawChange = omittedContext = false;
      }
      // Only elide unchanged context once there is a hunk label or a known
      // declaration. Otherwise we can't tell which function owns the edit.
      if (inHunk && isDeclaration(line, clean[i + 1])) hasScope = true;
      else if (inHunk && /^[+-]/.test(line)) {
        contextUntil = i + 3;
        sawChange = true;
      } else if (
        hasScope && line.startsWith(' ') && i > contextUntil &&
        !isDiagnostic(line) && !sensitive.test(line) && !caution.test(line) &&
        !resultCount.test(line) && !diffHeader.test(line) &&
        !clean.slice(i + 1, i + 4).some((next) => /^[+-]/.test(next))
      ) {
        omittedContext = true;
        continue;
      }
    } else if (format === 'search') {
      const last = lastMatchingHit(clean, i);
      if (last > i + 1) {
        suffix = ' [×' + (last - i + 1) + ' consecutive hits through ' + clean[last] + ']';
        i = last;
      }
    } else {
      const alert = isDiagnostic(line) || resultCount.test(line) || caution.test(line);
      if (passingTest.test(line) && !alert && i > contextUntil && i > 1 && i < clean.length - 2) continue;
      while (i + 1 < clean.length && clean[i + 1] === line) i++;
      if (alert) contextUntil = i + 3;
      if (i > start) suffix = ' [×' + (i - start + 1) + ']';
    }
    if (sourceLines && /<\/?log>/i.test(line)) return unchanged;
    sourceLines?.push(start + 1);
    const rendered = (sourceLines ? '' : (start + 1) + '│ ') + line + suffix;
    used += byteSize(rendered) + 1;
    if (used > bodyLimit) return unchanged;
    kept.push(rendered);
  }
  const omittedLines = lines.length - kept.length;
  if (!omittedLines || (omittedContext && !sawChange)) return unchanged;
  const result = { ...unchanged, compacted: true, text: kept.join('\n'), omittedLines, sourceLines };
  // randomUUID() is always 36 ASCII bytes. Budget the actual recovery envelope.
  return autoWorthwhile(result.originalBytes, byteSize(formatSummary(format, result, '0'.repeat(36))))
    ? result : unchanged;
}
