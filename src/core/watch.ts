/**
 * What the "watch" list in .reviewmap.json covers in a diff: whole paths, single functions, and code that was
 * moved out of either. Uses the changed files' text when it has it, and only the diff when it doesn't.
 */
import { language } from './classify.js';
import type { LoadedConfig, WatchRule } from './config.js';
import { parseDiff } from './diff.js';
import { findDefinitions } from './functions.js';
import type { DiffLine, FileDiff, Finding, Severity } from './types.js';

/** Lines of one file that a watch rule covers. Plain data, so a report can carry it along. */
export interface WatchSpan {
  /** The rule, as written in .reviewmap.json. */
  rule: string;
  path: string;
  /** Line numbers in the file before the change, or after it. */
  side: 'old' | 'new';
  start: number;
  end: number;
  /** The function isn't in this file any more. */
  gone?: boolean;
  /** Where this code was before, or where it went. */
  from?: string;
  to?: string;
  /** How many of its lines are the same as before the move. */
  same?: number;
}

export interface Watched {
  spans: WatchSpan[];
  /** Rules that name a function their file doesn't have. */
  missing: { rule: string; path: string }[];
}

const SEVERITY = { low: 1, medium: 2, high: 3, critical: 4 } as const;
/** Don't download or read more changed files than this to look for functions. */
const MAX_READ = 60;

const matches = (w: WatchRule, f: FileDiff) => w.where(f.path) || (f.status === 'renamed' && w.where(f.oldPath));
const functionRules = (f: FileDiff, config: LoadedConfig) => (config.ignored(f.path) || f.binary ? [] : config.watches.filter((w) => w.name && matches(w, f)));

/** The changed files whose full text (as it is after the change) helps to find watched functions. */
export function filesToRead(files: FileDiff[], config: LoadedConfig): string[] {
  if (!config.watches.some((w) => w.name)) return [];
  return files.filter((f) => f.status !== 'deleted' && f.status !== 'added' && functionRules(f, config).length).map((f) => f.path).slice(0, MAX_READ);
}

/** The file before the change, worked out from the file after it. undefined when the text doesn't belong to this diff. */
export function undo(f: FileDiff, after: string): string | undefined {
  const lines = after.replace(/\r\n?/g, '\n').split('\n');
  for (const h of [...f.hunks].reverse()) {
    const now = h.lines.filter((l) => l.type !== 'del');
    const at = now.length ? h.newStart - 1 : h.newStart;
    if (now.some((l, i) => lines[at + i] !== l.text.replace(/\r$/, ''))) return undefined;
    lines.splice(at, now.length, ...h.lines.filter((l) => l.type !== 'add').map((l) => l.text));
  }
  return lines.join('\n');
}

type Side = 'old' | 'new';
interface Found {
  start: number;
  end: number;
  def?: number;
}
const numberOn = (l: DiffLine, side: Side) => (side === 'new' ? l.newNo : l.oldNo);
const indentOf = (s: string) => /^\s*/.exec(s)![0].length;

/** Find a function using only the diff: inside each hunk, or by the function name git prints after the @@. */
function findInHunks(f: FileDiff, name: string, side: Side): Found[] {
  const out: Found[] = [];
  for (const h of f.hunks) {
    const lines = h.lines.filter((l) => l.type === 'ctx' || l.type === (side === 'new' ? 'add' : 'del'));
    if (!lines.length) continue;
    const first = numberOn(lines[0]!, side)!;
    const spans = findDefinitions(lines.map((l) => l.text).join('\n'), name, f.path);
    for (const s of spans) out.push({ start: first + s.start - 1, end: first + s.end - 1, def: first + s.def - 1 });
    // The hunk starts in the middle of the function: it goes on until something else starts at the left edge.
    if (h.section && !name.includes('.') && findDefinitions(`${h.section}\n`, name, f.path).length) {
      let end = lines.findIndex((l) => l.text.trim() && indentOf(l.text) === 0);
      if (end < 0) end = lines.length - 1;
      else if (!/^[)\]}]|^end\b/.test(lines[end]!.text)) end--;
      if (end >= 0) out.push({ start: first, end: first + end });
    }
  }
  return out;
}

const changedOn = (f: FileDiff, side: Side) => f.hunks.flatMap((h) => h.lines.filter((l) => l.type === (side === 'new' ? 'add' : 'del')));
const within = (l: DiffLine, side: Side, s: { start: number; end: number }) => numberOn(l, side)! >= s.start && numberOn(l, side)! <= s.end;

// ----------------------------------------------------------------------------- moved code

/** Same line, whatever its indentation and whether it's exported. */
const plain = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/^export (?:default )?/, '');
/** Long enough to recognise, and not an import. */
const telling = (s: string) => s.length >= 8 && /[a-z]/i.test(s) && !/^(?:import|from|use|using|package|#include|require)\b/.test(s) && !/^(?:\/\/|\/\*|\*|#)/.test(s);
const tellingLines = (lines: DiffLine[]) => lines.map((line) => ({ line, text: plain(line.text) })).filter((x) => telling(x.text));

interface Block {
  start: number;
  end: number;
  same: number;
}

/** Runs of removed lines that turn up again, in order, among another file's added lines. Small edits are fine. */
function movedBlocks(removed: DiffLine[], added: DiffLine[]): Block[] {
  const old = tellingLines(removed);
  const where = new Map<string, number[]>();
  old.forEach((x, i) => where.set(x.text, [...(where.get(x.text) ?? []), i]));
  const out: Block[] = [];
  let run: { first: DiffLine; last: DiffLine; at: number; same: number; edits: number; pending: number; chars: number } | undefined;
  const close = () => {
    if (run && run.same >= 3 && run.chars >= 40 && run.same >= run.edits) out.push({ start: run.first.newNo!, end: run.last.newNo!, same: run.same });
    run = undefined;
  };
  for (const { line, text } of tellingLines(added)) {
    const spots = where.get(text) ?? [];
    const next = run && spots.find((p) => p > run!.at && p <= run!.at + 8);
    if (run && next !== undefined) {
      run.at = next;
      run.last = line;
      run.same++;
      run.chars += text.length;
      run.edits += run.pending;
      run.pending = 0;
      continue;
    }
    if (run && run.pending < 3 && !(spots.length && run.same < 3)) {
      run.pending++;
      continue;
    }
    close();
    if (spots.length) run = { first: line, last: line, at: spots[0]!, same: 1, edits: 0, pending: 0, chars: text.length };
  }
  close();
  return out;
}

// ----------------------------------------------------------------------------- locate

/**
 * Everything the watch list covers in a diff. `read` gives the text of a changed file after the change; without it
 * (a pasted diff) functions are found from the diff alone, which can miss a change far from the function's first line.
 */
export function locateWatched(files: FileDiff[], config: LoadedConfig, read: (path: string) => string | undefined = () => undefined): Watched {
  const spans: WatchSpan[] = [];
  const missing: Watched['missing'] = [];
  if (!config.watches.length) return { spans, missing };
  const usable = files.filter((f) => !f.binary && !config.ignored(f.path));
  /** Lines that left a watched place, to look for elsewhere. */
  const left: { rule: WatchRule; file: FileDiff; lines: DiffLine[]; span?: WatchSpan }[] = [];

  for (const f of usable) {
    for (const w of config.watches) {
      if (!w.name && matches(w, f)) left.push({ rule: w, file: f, lines: changedOn(f, 'old') });
    }
    const rules = functionRules(f, config);
    if (!rules.length) continue;
    const after = f.status === 'added' || f.status === 'deleted' ? undefined : read(f.path)?.replace(/\r\n?/g, '\n');
    const before = after === undefined ? undefined : undo(f, after);
    // The diff holds all of a new or deleted file, so nothing is missing there either.
    const whole = before !== undefined || f.status === 'added' || f.status === 'deleted';
    for (const w of rules) {
      const find = (side: Side): Found[] => {
        const text = side === 'new' ? after : before;
        return before !== undefined && text !== undefined ? findDefinitions(text, w.name!, f.path) : findInHunks(f, w.name!, side);
      };
      const now = find('new');
      const then = find('old');
      for (const s of now) spans.push({ rule: w.key, path: f.path, side: 'new', start: s.start, end: s.end });
      const removed = changedOn(f, 'old');
      for (const s of then) {
        const span: WatchSpan = { rule: w.key, path: f.path, side: 'old', start: s.start, end: s.end };
        if (!now.length && s.def !== undefined && removed.some((l) => l.oldNo === s.def)) span.gone = true;
        spans.push(span);
        const lines = removed.filter((l) => within(l, 'old', s));
        if (lines.length) left.push({ rule: w, file: f, lines, span });
      }
      if (whole && !now.length && !then.length && w.exact) missing.push({ rule: w.key, path: f.path });
    }
  }

  for (const l of left) {
    const removed = tellingLines(l.lines).length;
    for (const f of usable) {
      if (f === l.file || f.status === 'deleted') continue;
      const added = changedOn(f, 'new');
      if (!added.length) continue;
      const blocks: Block[] = l.lines.length ? movedBlocks(l.lines, added) : [];
      if (l.span?.gone) {
        // The whole function by its name, which also finds short ones and covers lines edited on the way.
        const name = l.rule.name!.split(/\.|::/).pop()!;
        for (const s of findInHunks(f, name, 'new')) {
          if (!added.some((x) => x.newNo === s.def)) continue;
          const own = new Set(tellingLines(l.lines).map((x) => x.text));
          const same = tellingLines(added.filter((x) => within(x, 'new', s))).filter((x) => own.has(x.text)).length;
          if (!same || same * 3 < removed) continue;
          for (let i = blocks.length; i--; ) if (blocks[i]!.start <= s.end && blocks[i]!.end >= s.start) blocks.splice(i, 1);
          blocks.push({ start: s.start, end: s.end, same });
        }
      }
      for (const b of blocks) {
        const was = l.span ? `${l.rule.name} in ${l.file.oldPath}` : l.file.oldPath;
        spans.push({ rule: l.rule.key, path: f.path, side: 'new', start: b.start, end: b.end, from: was, same: b.same });
        if (l.span?.gone) l.span.to ??= f.path;
      }
    }
  }
  return { spans, missing };
}

/** The same, reading the files it needs first. Files that can't be read are looked up in the diff alone. */
export async function findWatched(diff: string, config: LoadedConfig, read?: (path: string) => string | undefined | Promise<string | undefined>): Promise<Watched> {
  const files = parseDiff(diff);
  const texts = new Map<string, string | undefined>();
  const paths = read ? filesToRead(files, config) : [];
  for (let i = 0; i < paths.length; i += 6) await Promise.all(paths.slice(i, i + 6).map(async (p) => texts.set(p, await read!(p))));
  return locateWatched(files, config, (p) => texts.get(p));
}

// ----------------------------------------------------------------------------- findings

const ASK = 'Ask someone who owns this area to review it.';

/** Findings for one file of a diff. `watched` may come from a larger diff of the same change. */
export function watchFindings(f: FileDiff, config: LoadedConfig, watched: Watched): Finding[] {
  if (!config.watches.length) return [];
  const out: Finding[] = [];
  const add = (w: WatchRule, x: { title: string; why: string; line?: DiffLine; severity?: Severity; rule?: string; check?: string }) =>
    out.push({
      rule: x.rule ?? (w.name ? 'watched-function' : 'watched-path'), category: 'config', severity: x.severity ?? SEVERITY[w.level], title: x.title, why: x.why, check: x.check ?? w.note ?? ASK, path: f.path,
      ...(w.note && !x.check ? { note: w.note } : {}),
      ...(x.line ? { line: x.line.type === 'del' ? x.line.oldNo : x.line.newNo, lineType: x.line.type, excerpt: x.line.text.trim().slice(0, 160) } : {}),
    });

  // Whole paths: the strictest rule sets the level, and every note is shown.
  const paths = config.watches.filter((w) => !w.name && matches(w, f)).sort((a, b) => SEVERITY[b.level] - SEVERITY[a.level]);
  for (const w of paths.filter((w, i) => i === 0 || w.note)) {
    const movedOut = !w.where(f.path);
    add(w, {
      title: movedOut ? 'Moved out of a path your team watches' : 'Your team marked this path as sensitive',
      why: movedOut ? `This file was ${f.oldPath}, which .reviewmap.json watches as ${w.level}. Add its new path there to keep watching it.` : `.reviewmap.json lists this path under "watch" as ${w.level}.`,
    });
  }

  const own = watched.spans.filter((s) => s.path === f.path);
  for (const w of config.watches) {
    const spans = own.filter((s) => s.rule === w.key);
    const hit = (s: WatchSpan) => changedOn(f, s.side).find((l) => within(l, s.side, s));

    if (w.name) {
      const here = spans.filter((s) => !s.from).map((s) => ({ s, line: hit(s) })).filter((x) => x.line);
      const gone = here.find((x) => x.s.gone);
      const first = gone ?? here.find((x) => x.s.side === 'new') ?? here[0];
      if (first) {
        const to = first.s.to;
        add(w, {
          line: first.line,
          title: gone ? (to ? `\`${w.name}\` moved to ${to}` : `\`${w.name}\` was removed or renamed`) : `\`${w.name}\` changed, and your team watches it`,
          why: `.reviewmap.json watches this function as ${w.level}.${gone ? (to ? ' It’s still watched there in this change.' : ' Update the "watch" list if that’s intended.') : ''}`,
        });
      }
    }

    const moved = spans.filter((s) => s.from).map((s) => ({ s, line: hit(s) })).filter((x) => x.line);
    // Already covered here, at the same level or a stricter one.
    if (!moved.length || (!w.name && paths.some((p) => SEVERITY[p.level] >= SEVERITY[w.level]))) continue;
    for (const from of new Set(moved.map((x) => x.s.from!))) {
      const parts = moved.filter((x) => x.s.from === from);
      const added = changedOn(f, 'new').filter((l) => telling(plain(l.text)) && parts.some((x) => within(l, 'new', x.s))).length;
      const same = parts.reduce((n, x) => n + x.s.same!, 0);
      const edited = Math.max(0, added - same);
      add(w, {
        line: parts[0]!.line,
        title: `Watched code moved here from ${from}`,
        why: `.reviewmap.json watches it as ${w.level}. ${edited ? `${edited} of its ${added} lines changed on the way` : 'Its lines are the same as before'}. Add the new place to the "watch" list to keep watching it.`,
      });
    }
  }

  for (const m of watched.missing.filter((x) => x.path === f.path)) {
    const w = config.watches.find((x) => x.key === m.rule);
    if (w)
      add(w, {
        rule: 'watch-not-found', severity: 1,
        title: `Can’t find \`${w.name}\` in this file`,
        why: `.reviewmap.json watches "${w.key}", but ${language(f.path) ? 'nothing with that name is defined here' : 'it isn’t here'}. It may have been renamed or moved earlier.`,
        check: `Fix or remove "${w.key}" in .reviewmap.json.`,
      });
  }
  return out;
}
