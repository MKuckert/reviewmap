/**
 * Code that moved: runs of removed lines that turn up again, in order, among the added lines. Indentation,
 * `export` and a few edited lines on the way don't matter. Imports, comments and brackets alone never count.
 */
import type { DiffLine, FileDiff, Hunk } from './types.js';

/** Same line, whatever its indentation and whether it's exported. */
const plain = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/^export (?:default )?/, '');
/** Long enough to recognise, and not an import or a comment. */
const telling = (s: string) => s.length >= 8 && /[a-z]/i.test(s) && !/^(?:import|from|use|using|package|#include|require)\b/.test(s) && !/^(?:\/\/|\/\*|\*|#|<!--)/.test(s);

export interface Telling {
  line: DiffLine;
  text: string;
}
/** The lines that say something, ready to compare. */
export const tellingLines = (lines: DiffLine[]): Telling[] => lines.map((line) => ({ line, text: plain(line.text) })).filter((x) => telling(x.text));

/** Removed lines that belong together, from one place. */
export interface Source<T> {
  from: T;
  lines: DiffLine[];
}

export interface Block<T> {
  from: T;
  /** Where it is now (new line numbers), and where it was (old ones). */
  start: number;
  end: number;
  oldStart: number;
  oldEnd: number;
  /** Lines that are the same as before, and lines inside it that aren't. */
  same: number;
  edited: number;
}

interface Spot {
  source: number;
  at: number;
}
/** A line that shows up more often than this says nothing about where it came from. */
const MAX_SPOTS = 24;
/** Skip at most this many removed lines, or unknown added lines, inside one block. */
const GAP_OLD = 8;
const GAP_NEW = 3;

/** Remembers where every removed line was, to look added lines up quickly. */
export class MoveFinder<T> {
  private readonly sources: { from: T; lines: Telling[] }[];
  private readonly where = new Map<string, Spot[]>();
  private readonly taken = new Set<string>();

  constructor(sources: Source<T>[]) {
    this.sources = sources.map((s) => ({ from: s.from, lines: tellingLines(s.lines) }));
    this.sources.forEach((s, source) =>
      s.lines.forEach((x, at) => {
        const spots = this.where.get(x.text);
        if (spots) spots.push({ source, at });
        else this.where.set(x.text, [{ source, at }]);
      }),
    );
  }

  /** The best place for `lines[i]` to have come from: the one where the lines after it fit too. */
  private origin(lines: Telling[], i: number, allowed: (from: T) => boolean): Spot | undefined {
    let best: Spot | undefined;
    let most = 0;
    const spots = this.where.get(lines[i]!.text) ?? [];
    if (spots.length > MAX_SPOTS) return undefined;
    for (const p of spots) {
      const s = this.sources[p.source]!;
      if (this.taken.has(`${p.source}:${p.at}`) || !allowed(s.from)) continue;
      let n = 1;
      while (n < 12 && lines[i + n] && s.lines[p.at + n]?.text === lines[i + n]!.text) n++;
      if (n > most) [best, most] = [p, n];
    }
    return best;
  }

  /** Blocks among these added lines that were somewhere else before. Each removed line is used once. */
  find(added: DiffLine[], o: { min: number; chars: number; allowed?: (from: T) => boolean }): Block<T>[] {
    const allowed = o.allowed ?? (() => true);
    const lines = tellingLines(added);
    const out: Block<T>[] = [];
    let i = 0;
    while (i < lines.length) {
      const start = this.origin(lines, i, allowed);
      if (!start) {
        i++;
        continue;
      }
      const source = this.sources[start.source]!;
      const used = [start.at];
      let last = i;
      let chars = lines[i]!.text.length;
      for (let j = i + 1; j < lines.length && j - last <= GAP_NEW; j++) {
        const from = used[used.length - 1]! + 1;
        for (let at = from; at < from + GAP_OLD && at < source.lines.length; at++) {
          if (source.lines[at]!.text !== lines[j]!.text || this.taken.has(`${start.source}:${at}`)) continue;
          used.push(at);
          chars += lines[j]!.text.length;
          last = j;
          break;
        }
      }
      const edited = last - i + 1 - used.length;
      if (used.length < o.min || chars < o.chars || edited > used.length) {
        i++;
        continue;
      }
      for (const at of used) this.taken.add(`${start.source}:${at}`);
      const old = used.map((at) => source.lines[at]!.line.oldNo!);
      out.push({ from: source.from, start: lines[i]!.line.newNo!, end: lines[last]!.line.newNo!, oldStart: old[0]!, oldEnd: old[old.length - 1]!, same: used.length, edited });
      i = last + 1;
    }
    return out;
  }
}

/** A block of code that this change moved, from one file (or one place in it) to another. */
export interface Move {
  /** Both as the files are called after the change. */
  from: string;
  to: string;
  oldStart: number;
  oldEnd: number;
  start: number;
  end: number;
  same: number;
  edited: number;
}

/** Every block that moved in this change. Smaller blocks than this are too likely to be chance. */
const MIN_LINES = 4;
const MIN_CHARS = 90;

export function findMoves(files: FileDiff[]): Move[] {
  const sources = files.flatMap((f) => f.hunks.map((h) => ({ from: { f, h }, lines: h.lines.filter((l) => l.type === 'del') }))).filter((s) => s.lines.length);
  if (!sources.length) return [];
  const finder = new MoveFinder<{ f: FileDiff; h: Hunk }>(sources);
  const out: Move[] = [];
  for (const f of files)
    for (const h of f.hunks) {
      const added = h.lines.filter((l) => l.type === 'add');
      // In the same hunk it's an edit in place (or new indentation), not a move.
      if (added.length) for (const b of finder.find(added, { min: MIN_LINES, chars: MIN_CHARS, allowed: (s) => s.h !== h })) out.push({ from: b.from.f.path, to: f.path, oldStart: b.oldStart, oldEnd: b.oldEnd, start: b.start, end: b.end, same: b.same, edited: b.edited });
    }
  return out;
}

const lineRange = (a: number, b: number) => (a === b ? `line ${a}` : `lines ${a}–${b}`);
const editedText = (n: number) => (n ? `${n} line${n === 1 ? '' : 's'} changed on the way` : 'unchanged');

/** What moved into a file and out of it, in words. */
export function movesText(moves: Move[], path: string): string[] {
  return [
    ...moves.filter((m) => m.to === path).map((m) => `${cap(lineRange(m.start, m.end))} moved here from ${m.from === m.to ? `${lineRange(m.oldStart, m.oldEnd)} of this file` : m.from}, ${editedText(m.edited)}`),
    ...moves.filter((m) => m.from === path && m.to !== path).map((m) => `Old ${lineRange(m.oldStart, m.oldEnd)} moved to ${m.to}`),
  ];
}
const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);
