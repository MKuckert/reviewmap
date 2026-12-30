import { describe, expect, it } from 'vitest';
import { analyze } from '../src/core/analyze.js';
import { loadConfig } from '../src/core/config.js';
import { parseDiff } from '../src/core/diff.js';
import { findMoves, movesText } from '../src/core/moved.js';
import { raise, verdict } from '../src/core/summary.js';
import { formatJson, formatMarkdown, formatText } from '../src/node/format.js';

const body = ['export function total(items: Item[]) {', '  const sum = items.reduce((n, i) => n + i.price, 0);', '  const tax = Math.round(sum * 0.18);', '  const shipping = sum > 5000 ? 0 : 499;', '  return sum + tax + shipping;', '}'];
const file = (path: string, hunks: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunks}`;
const out = (path: string, lines: string[], at = 1) => file(path, `@@ -${at},${lines.length} +${at},0 @@\n${lines.map((l) => `-${l}\n`).join('')}`);
const into = (path: string, lines: string[], at = 1) => file(path, `@@ -${at},0 +${at},${lines.length} @@\n${lines.map((l) => `+${l}\n`).join('')}`);
const moves = (d: string) => findMoves(parseDiff(d));

describe('moved code', () => {
  it('finds a block in another file, with both places', () => {
    expect(moves(out('src/a.ts', body, 10) + into('src/b.ts', body, 40))).toEqual([{ from: 'src/a.ts', to: 'src/b.ts', oldStart: 10, oldEnd: 14, start: 40, end: 44, same: 5, edited: 0 }]);
  });
  it('sees through new indentation and a missing export, and counts edited lines', () => {
    const changed = body.map((l) => '    ' + l.replace(/^export /, '').replace('0.18', '0.2'));
    expect(moves(out('a.ts', body) + into('b.ts', changed))).toMatchObject([{ same: 4, edited: 1 }]);
  });
  it('finds a block that moved inside one file, but not an edit in place', () => {
    const within = file('a.ts', `@@ -1,6 +1,0 @@\n${body.map((l) => `-${l}\n`).join('')}@@ -50,0 +44,6 @@\n${body.map((l) => `+${l}\n`).join('')}`);
    expect(moves(within)).toMatchObject([{ from: 'a.ts', to: 'a.ts', start: 44 }]);
    const place = file('a.ts', `@@ -1,6 +1,6 @@\n${body.map((l) => `-${l}\n`).join('')}${body.map((l) => `+  ${l}\n`).join('')}`);
    expect(moves(place)).toEqual([]);
  });
  it('uses each removed line once, so a copy is not a second move', () => {
    expect(moves(out('a.ts', body) + into('b.ts', body) + into('c.ts', body))).toHaveLength(1);
  });
  it('shows code that left a file which was renamed too', () => {
    const renamed = `diff --git a/old.ts b/new.ts\nsimilarity index 60%\nrename from old.ts\nrename to new.ts\n--- a/old.ts\n+++ b/new.ts\n@@ -1,6 +1,0 @@\n${body.map((l) => `-${l}\n`).join('')}`;
    expect(movesText(moves(renamed + into('b.ts', body)), 'new.ts')).toEqual(['Old lines 1–5 moved to b.ts']);
  });
  it('ignores imports, comments, short blocks and copies of code that stayed', () => {
    const imports = ['import a from "aaaaaaaaaaaa";', 'import b from "bbbbbbbbbbbb";', 'import c from "cccccccccccc";', 'import d from "dddddddddddd";', 'import e from "eeeeeeeeeeee";'];
    expect(moves(out('a.ts', imports) + into('b.ts', imports))).toEqual([]);
    expect(moves(out('a.ts', body.slice(0, 3)) + into('b.ts', body.slice(0, 3)))).toEqual([]);
    expect(moves(into('b.ts', body))).toEqual([]);
  });
  it('never changes a level, and is shown in every output', () => {
    const d = out('src/a.ts', body) + into('src/b.ts', body);
    const r = analyze(d);
    expect(r.files.map((f) => f.level)).toEqual(analyze(d, undefined, { spans: [], missing: [], moves: [] }).files.map((f) => f.level));
    expect(movesText(r.moves, 'src/b.ts')[0]).toBe('Lines 1–5 moved here from src/a.ts, unchanged');
    expect(movesText(r.moves, 'src/a.ts')[0]).toBe('Old lines 1–5 moved to src/b.ts');
    expect(formatText(r, { color: false, all: false })).toContain('moved here from src/a.ts');
    expect(formatMarkdown(r)).toContain('<details><summary>Moved code (5 lines)</summary>');
    expect(JSON.parse(formatJson(r)).moves).toHaveLength(1);
  });
});

describe('onlyMyRules', () => {
  const risky = into('src/auth/login.ts', ['export function login(id: string) {', '  return db.query("select * from users where id = " + id);', '}']);
  const cfg = (o: object) => loadConfig(JSON.stringify({ onlyMyRules: true, ...o }));

  it('drops the built-in checks', () => {
    expect(analyze(risky).level).not.toBe('low');
    const r = analyze(risky, cfg({ watch: { 'src/pay.ts': 'critical' } }));
    expect(r.files[0]!.findings).toEqual([]);
    expect(r.prFindings).toEqual([]);
    expect(r.level).toBe('low');
    expect(verdict(r)).toBe('Nothing here matches your team’s rules.');
    expect(formatMarkdown(r)).toContain('Rated only by the rules in .reviewmap.json');
  });
  it('keeps watched paths, own rules and the built-in checks that are listed', () => {
    expect(analyze(risky, cfg({ watch: { 'src/auth/**': 'high' } })).level).toBe('high');
    expect(analyze(risky, cfg({ custom: [{ id: 'no-query', pattern: 'db\\.query', title: 'Raw query', severity: 'medium' }] })).level).toBe('medium');
    const id = analyze(risky).files[0]!.findings[0]!.rule;
    expect(analyze(risky, cfg({ rules: { [id]: 'critical' } })).files[0]!.findings.map((f) => f.rule)).toEqual([id]);
  });
  it('is not raised by other checks', () => {
    const r = analyze(risky, cfg({ watch: { 'x.ts': 'high' } }));
    expect(raise(r, [{ path: 'src/auth/login.ts', title: 'x', severity: 'critical' }]).level).toBe('low');
  });
  it('says when it is wrong or would flag nothing', () => {
    expect(cfg({}).errors.join()).toContain('nothing will be flagged');
    expect(loadConfig('{"onlyMyRules":"yes"}').errors.join()).toContain('should be true or false');
    expect(loadConfig('{"onlyMyRules":false}').errors).toEqual([]);
  });
});
