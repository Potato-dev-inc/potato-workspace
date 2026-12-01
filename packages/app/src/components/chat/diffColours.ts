// Syntax colours for a diff: the file editor's language packs, loaded only when a diff of that kind is shown. Agent
// text stays data: the result is pieces of text with a class name, drawn by React.
import { useEffect, useState } from 'react';
import { classHighlighter, highlightTree } from '@lezer/highlight';
import { hasLanguage, languageFor } from '../files/languages';
import { diffHunks, type DiffLine } from './chatDiff';

export interface Piece {
  text: string;
  className?: string;
}

type Colours = Map<DiffLine, Piece[]>;

/** Past either size a diff stays plain: parsing it would hold up the chat. */
const MAX_LINES = 600;
const MAX_CHARS = 40_000;

interface Parser {
  parse: (code: string) => Parameters<typeof highlightTree>[0];
}

const slashed = (path: string): string => path.replace(/\\/g, '/');

/** Colours one side of a hunk, parsed as one text (a comment or a string may span lines). */
function paint(parser: Parser, side: DiffLine[], out: Colours) {
  const code = side.map((line) => line.text).join('\n');
  const spans: { from: number; to: number; className: string }[] = [];
  highlightTree(parser.parse(code), classHighlighter, (from, to, className) => spans.push({ from, to, className }));
  let start = 0;
  let first = 0;
  for (const line of side) {
    const end = start + line.text.length;
    const pieces: Piece[] = [];
    let at = start;
    while (first < spans.length && spans[first]!.to <= start) first++;
    for (let i = first; i < spans.length && spans[i]!.from < end; i++) {
      const from = Math.max(spans[i]!.from, start);
      const to = Math.min(spans[i]!.to, end);
      if (from > at) pieces.push({ text: code.slice(at, from) });
      pieces.push({ text: code.slice(from, to), className: spans[i]!.className });
      at = to;
    }
    if (at < end) pieces.push({ text: code.slice(at, end) });
    if (pieces.length > 0) out.set(line, pieces);
    start = end + 1;
  }
}

/** The coloured pieces of each line, or null when the diff stays plain (unknown kind of file, or too large). */
export async function colourDiff(lines: readonly DiffLine[], path: string): Promise<Colours | null> {
  if (lines.length > MAX_LINES || lines.reduce((sum, line) => sum + line.text.length, 0) > MAX_CHARS) return null;
  const out: Colours = new Map();
  // A patch may change several files: its `*** … File:` headers say which one the hunks below belong to.
  let file = slashed(path);
  for (const hunk of diffHunks(lines)) {
    file = /^\*\*\* \w+ File: (.+)$/.exec(hunk.head?.trim() ?? '')?.[1] ?? file;
    const language = await languageFor(file);
    const parser = (language as { language?: { parser: Parser } } | null)?.language?.parser;
    if (!parser) continue;
    // The old side first: a context line is on both, and the new side's colours win.
    paint(parser, hunk.lines.filter((line) => line.op !== 'add'), out);
    paint(parser, hunk.lines.filter((line) => line.op !== 'del'), out);
  }
  return out.size > 0 ? out : null;
}

/** The colours of a diff once its language has loaded; null until then (and for a plain diff). */
export function useDiffColours(lines: readonly DiffLine[], path?: string | null): Colours | null {
  const wanted = lines.some((line) => line.op === 'head') || (path != null && hasLanguage(slashed(path)));
  // The caller builds new line objects on every draw, so the result is kept by what the lines say.
  const key = wanted ? JSON.stringify([path ?? '', lines.map((line) => [line.op, line.text])]) : '';
  const [done, setDone] = useState<{ key: string; pieces: (Piece[] | undefined)[] } | null>(null);
  useEffect(() => {
    if (key === '') return;
    let live = true;
    colourDiff(lines, path ?? '').then(
      (colours) => {
        if (live && colours) setDone({ key, pieces: lines.map((line) => colours.get(line)) });
      },
      () => {}, // A language pack that does not load leaves the diff plain.
    );
    return () => {
      live = false;
    };
    // `key` stands for `lines` and `path`.
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!done || done.key !== key) return null;
  const out: Colours = new Map();
  lines.forEach((line, i) => {
    const pieces = done.pieces[i];
    if (pieces) out.set(line, pieces);
  });
  return out;
}
