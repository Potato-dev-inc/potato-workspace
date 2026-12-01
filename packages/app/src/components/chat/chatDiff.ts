// Line diffs for the tool detail: an edit's old and new text, a write's new text, or an agent's patch. Pure code.
// Red and green are not used: the view shows `+` and `-` in a gutter, and marks the lines by weight and fill.

export type DiffOp = 'same' | 'add' | 'del' | 'head';

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** The line's number in the file (a removed line's number before the change). Absent when it is not known. */
  no?: number;
}

/** Past this many table cells the diff is one block: all removed, then all added. */
const MAX_CELLS = 40_000;

const linesOf = (text: string): string[] => (text === '' ? [] : text.split('\n'));

/** Lines in `before` but not `after` are removed, lines in `after` but not `before` are added (longest common run). */
export function lineDiff(before: string, after: string, newStart?: number, oldStart?: number): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  const n = a.length;
  const m = b.length;
  if (n * m > MAX_CELLS) {
    const block: DiffLine[] = [...a.map((text) => ({ op: 'del' as const, text })), ...b.map((text) => ({ op: 'add' as const, text }))];
    return numbered(block, newStart, oldStart);
  }
  // table[i * width + j]: the longest common run of a[i..] and b[j..].
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] =
        a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ op: 'same', text: a[i]! });
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      out.push({ op: 'del', text: a[i]! });
      i++;
    } else {
      out.push({ op: 'add', text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ op: 'del', text: a[i++]! });
  while (j < m) out.push({ op: 'add', text: b[j++]! });
  return numbered(out, newStart, oldStart);
}

/** Counts each side from its start line. A side with no start gets no numbers. */
function numbered(lines: DiffLine[], newStart?: number, oldStart?: number): DiffLine[] {
  let o = oldStart;
  let n = newStart;
  lines.forEach((line, index) => {
    const no = line.op === 'del' ? o : n;
    // The empty piece after a final line break is not a line of the file.
    if (no !== undefined && !(line.text === '' && index === lines.length - 1)) line.no = no;
    if (line.op !== 'add' && o !== undefined) o++;
    if (line.op !== 'del' && n !== undefined) n++;
  });
  return lines;
}

export interface EditPair {
  before: string;
  after: string;
  /** The file line the pair starts at, when the call says so. */
  line?: number;
}

const BEFORE_KEYS = ['old_string', 'oldString', 'old_text', 'oldText'];
const AFTER_KEYS = ['new_string', 'newString', 'new_text', 'newText'];

function firstString(rec: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === 'string') return value;
  }
  return null;
}

function pairOf(value: unknown): EditPair | null {
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  const after = firstString(rec, AFTER_KEYS);
  if (after === null) return null;
  const pair: EditPair = { before: firstString(rec, BEFORE_KEYS) ?? '', after };
  if (typeof rec.line === 'number' && Number.isInteger(rec.line) && rec.line > 0) pair.line = rec.line;
  return pair;
}

/**
 * The old and new text of an edit call: one pair (`old_string`, `new_string`), a list (`edits`), or a write's
 * `content` (all added). Null when the input has none of these.
 */
export function editPairs(input: unknown): EditPair[] | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  if (Array.isArray(rec.edits)) {
    const pairs = rec.edits.map(pairOf).filter((pair): pair is EditPair => pair !== null);
    return pairs.length > 0 ? pairs : null;
  }
  const pair = pairOf(rec);
  if (pair) return [pair];
  if (typeof rec.content === 'string') return [{ before: '', after: rec.content }];
  return null;
}

/** The patch text of an edit call: the input itself, or its `patch` field. */
export function patchOf(input: unknown): string | null {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    const patch = (input as Record<string, unknown>).patch;
    if (typeof patch === 'string') return patch;
  }
  return null;
}

/**
 * An agent's patch text as diff lines: plus and minus lines, star and at headers, the rest as context. Lines are
 * numbered inside an `@@ -a,b +c,d @@` hunk and in an added file; a bare `@@` says nothing about where it is.
 */
export function patchLines(patch: string): DiffLine[] {
  // The next old and new number, and how many lines of each side the hunk still holds.
  let o = 0;
  let n = 0;
  let oldLeft = 0;
  let newLeft = 0;
  return patch.split('\n').map((line): DiffLine => {
    if (line.startsWith('*** ') || line.startsWith('@@')) {
      const at = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      [o, oldLeft, n, newLeft] = at
        ? [Number(at[1]), Number(at[2] ?? 1), Number(at[3]), Number(at[4] ?? 1)]
        : [0, 0, 1, line.startsWith('*** Add File: ') ? Infinity : 0];
      return { op: 'head', text: line };
    }
    const op: DiffOp = line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : 'same';
    const out: DiffLine = { op, text: op !== 'same' || line.startsWith(' ') ? line.slice(1) : line };
    // `\ No newline at end of file` is a note; an added file holds only added lines.
    if (line.startsWith('\\') || (newLeft === Infinity && op !== 'add')) return out;
    if ((op === 'add' || oldLeft > 0) && (op === 'del' || newLeft > 0)) out.no = op === 'del' ? o : n;
    if (op !== 'add') {
      o++;
      oldLeft--;
    }
    if (op !== 'del') {
      n++;
      newLeft--;
    }
    return out;
  });
}

/** How many lines a diff adds and removes. */
export function diffStats(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.op === 'add') added += 1;
    else if (line.op === 'del') removed += 1;
  }
  return { added, removed };
}

/** A diff split into hunks at each header line. The first hunk has no header when the diff does not start with one. */
export interface DiffHunk {
  head: string | null;
  lines: DiffLine[];
}

export function diffHunks(lines: readonly DiffLine[]): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  for (const line of lines) {
    if (line.op === 'head') {
      hunks.push({ head: line.text, lines: [] });
      continue;
    }
    let last = hunks[hunks.length - 1];
    if (!last) {
      last = { head: null, lines: [] };
      hunks.push(last);
    }
    last.lines.push(line);
  }
  return hunks;
}

const PATCH_PREFIX: Record<DiffOp, string> = { same: ' ', add: '+', del: '-', head: '' };

/** The diff as patch text (a `+`, `-` or space before each line), with `---` / `+++` lines when the path is known. */
export function patchText(lines: readonly DiffLine[], path?: string | null): string {
  const body = lines.map((line) => `${PATCH_PREFIX[line.op]}${line.text}`);
  return (path ? [`--- ${path}`, `+++ ${path}`, ...body] : body).join('\n');
}
