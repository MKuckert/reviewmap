import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { analyze } from '../src/core/analyze.js';
import { loadConfig } from '../src/core/config.js';
import { parseDiff } from '../src/core/diff.js';
import { findDefinitions } from '../src/core/functions.js';
import { sinceReview } from '../src/core/interdiff.js';
import { filesToRead, locateWatched, undo } from '../src/core/watch.js';
import { formatMarkdown, formatText } from '../src/node/format.js';
import { changes } from '../src/node/git.js';

const cfg = (watch: object, more: object = {}) => loadConfig(JSON.stringify({ watch, ...more }));

/** A real `git diff` between two sets of files. */
function gitDiff(before: Record<string, string>, after: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rm-watch-'));
  try {
    for (const [side, files] of [['a', before], ['b', after]] as const)
      for (const [p, text] of Object.entries(files)) {
        mkdirSync(join(dir, side, dirname(p)), { recursive: true });
        writeFileSync(join(dir, side, p), text);
      }
    // Exits with 1 when there are differences. The folders are called a and b, so the paths come out as usual.
    return spawnSync('git', ['-c', 'core.autocrlf=false', 'diff', '--no-index', '--no-color', '--no-prefix', '-M', 'a', 'b'], { cwd: dir, encoding: 'utf8' }).stdout.replace(/^(rename (?:from|to)) [ab]\//gm, '$1 ');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Review a change the way every entry point does, with or without the files' text. */
function review(before: Record<string, string>, after: Record<string, string>, watch: object, o: { diffOnly?: boolean; more?: object } = {}) {
  const config = cfg(watch, o.more);
  expect(config.errors).toEqual([]);
  const diff = gitDiff(before, after);
  const files = parseDiff(diff);
  const wanted = new Set(filesToRead(files, config));
  const r = analyze(diff, config, o.diffOnly ? undefined : locateWatched(files, config, (p) => (wanted.has(p) ? after[p] : undefined)));
  const of = (path: string) => r.files.find((f) => f.file.path === path)!;
  const watched = (path: string) => of(path).findings.filter((f) => f.rule.startsWith('watch'));
  return { r, diff, of, watched };
}

const filler = (n: number, tag = 'x') => Array.from({ length: n }, (_, i) => `  const ${tag}${i} = step(${i});`).join('\n');
const refund = `export async function refund(order: Order, amount: number) {
  const paid = await ledger.totalPaid(order.id);
  if (amount > paid) throw new Error('Too much');
${filler(12)}
  await gateway.sendBack(order.charge, amount);
  return ledger.record(order.id, -amount);
}
`;
const receipt = `export function receipt(order: Order) {
  const title = 'Receipt';
  return title + order.id;
}
`;
const FILE = 'src/billing/pay.ts';
const RULE = { [`${FILE}#refund`]: { level: 'critical', note: 'Nobody can be refunded twice' } };

describe('finding a function', () => {
  const cases: [string, string, string, string, [number, number][]][] = [
    ['Python, with a decorator and a docstring', 'a.py', 'refund', 'import x\n\n@login_required\ndef refund(\n    order,\n):\n    """Text\nat the left edge\n    """\n    return 1\n\ndef other():\n    refund(1)\n', [[3, 10]]],
    ['a Python method', 'a.py', 'Orders.refund', 'def refund():\n    pass\n\nclass Orders:\n    def list(self):\n        pass\n\n    async def refund(self):\n        # don\'t\n        return 1\n\n    def z(self): pass\n', [[8, 10]]],
    ['a Go method', 'a.go', 'Orders.Refund', 'func Refund() {}\n\nfunc (o *Orders) Refund(ctx context.Context) (int, error) {\n\tif x { return 1, nil }\n\treturn 0, nil\n}\n', [[3, 6]]],
    ['a Go struct', 'a.go', 'Orders', 'type Orders struct {\n\tid int\n}\n\nvar o Orders\n', [[1, 3]]],
    ['Java, with an annotation', 'A.java', 'refund', 'class A {\n  @Transactional\n  public Map<String, List<Order>> refund(Order o) throws PayException {\n    char c = \'}\';\n    return refund(o);\n  }\n  void b() { refund(null); }\n}\n', [[2, 6]]],
    ['C#', 'A.cs', 'Refund', 'class A\n{\n    [Authorize]\n    public async Task<int> Refund(int id)\n    {\n        return await Refund(id);\n    }\n}\n', [[3, 7]]],
    ['C++', 'a.cpp', 'Orders::refund', 'int refund(int x);\n\nint Orders::refund(int x) const {\n  return x;\n}\n', [[3, 5]]],
    ['Rust, with lifetimes', 'a.rs', 'Orders::refund', "struct Orders;\n\nimpl<'a> Orders {\n    #[must_use]\n    pub fn refund<'b>(&'b self, c: char) -> Option<&'b str> {\n        if c == '}' { return None }\n        None\n    }\n}\n", [[4, 8]]],
    ['Ruby', 'a.rb', 'refund', "class A\n  def refund(order)\n    if order\n      1\n    end\n  end\n\n  def b; refund(1); end\nend\n", [[2, 6]]],
    ['PHP', 'a.php', 'refund', '<?php\nclass A {\n  #[Route("/refund")]\n  public function refund(array $o): ?int {\n    return $this->refund($o); // }\n  }\n}\n', [[3, 6]]],
    ['Kotlin, one line', 'a.kt', 'refund', 'fun refund(x: Int) = x + 1\nfun other() = refund(2)\n', [[1, 1]]],
    ['Swift', 'a.swift', 'refund', 'struct A {\n  func refund(_ x: Int) -> Int {\n    return x\n  }\n}\n', [[2, 4]]],
    ['SQL', 'a.sql', 'refund', 'create or replace function public.refund(id int) returns int as $$\nbegin\n  return 1;\nend;\n$$ language plpgsql;\n', [[1, 3]]],
    ['an arrow function', 'a.ts', 'refund', 'export const refund = async (o: Order): Promise<{ ok: boolean }> => {\n  const re = /[}"]/;\n  return { ok: re.test(`${o.id} } ${"`"}`) };\n};\nrefund(x);\n', [[1, 4]]],
    ['a typed method', 'a.ts', 'A.refund', 'class A {\n  private async refund<T>(x: T): Promise<{ a: string }> {\n    return go({ x });\n  }\n  z() { return this.refund(1); }\n}\n', [[2, 4]]],
    ['only calls and imports', 'a.ts', 'refund', "import { refund } from './pay';\nif (refund(1)) {\n  refund(2);\n}\nconst x = { refund };\nawait refund(\n  3,\n);\n// function refund() {}\nconst s = 'function refund() {}';\n", []],
  ];
  it.each(cases)('%s', (_, path, name, text, want) => {
    expect(findDefinitions(text, name, path).map((s) => [s.start, s.end])).toEqual(want);
  });

  it('prefers the function to a variable with its name', () => {
    expect(findDefinitions('function total() {\n  return 1;\n}\nfunction b() {\n  const total = 2;\n}\n', 'total', 'a.ts')).toEqual([{ start: 1, end: 3, def: 1 }]);
  });
});

describe('the watch list', () => {
  it('reads levels, notes and function names, and says what’s wrong', () => {
    const c = cfg({ 'db/**': 'high', 'a.ts#Orders.refund': { level: 'low', note: '  Check\n this ' }, 'odd#1/x.ts': 'low', '#pay': 'high' });
    expect(c.errors).toEqual([]);
    expect(c.watches.map((w) => [w.name, w.level, w.note, w.exact])).toEqual([[undefined, 'high', undefined, false], ['Orders.refund', 'low', 'Check this', true], [undefined, 'low', undefined, true], ['pay', 'high', undefined, false]]);
    expect(c.watches[3]!.where('any/where.go')).toBe(true);
    const bad = cfg({ 'a.ts': { note: 'x' }, 'b.ts': 'huge', 'c.ts': null, 'd.ts': { level: 'high', note: 4 } });
    expect(bad.errors).toHaveLength(4);
    expect(bad.errors[0]).toMatch(/watch\."a\.ts"/);
    expect(bad.watches).toHaveLength(1);
  });

  const before: Record<string, string> = { [FILE]: `${receipt}\n${refund}\nexport const last = 1;\n` };
  const deep: Record<string, string> = { [FILE]: before[FILE]!.replace('step(8)', 'step(80)') };
  it.each([false, true])('flags a change deep inside the function, with its note (diff only: %s)', (diffOnly) => {
    const { of, watched, r } = review(before, deep, RULE, { diffOnly });
    expect(of(FILE).level).toBe('critical');
    expect(watched(FILE)).toEqual([expect.objectContaining({ rule: 'watched-function', severity: 4, title: '`refund` changed, and your team watches it', check: 'Nobody can be refunded twice', note: 'Nobody can be refunded twice', lineType: 'add', excerpt: 'const x8 = step(80);' })]);
    expect(r.checklist.map((c) => c.check)).toContain('Nobody can be refunded twice');
    expect(formatMarkdown(r)).toContain('Nobody can be refunded twice');
    expect(formatText(r, { color: false })).toContain('Nobody can be refunded twice');
  });

  it.each([false, true])('leaves the rest of the file alone (diff only: %s)', (diffOnly) => {
    for (const [from, to] of [['Receipt', 'Your receipt'], ['last = 1', 'last = 2']] as const) {
      const { watched, of } = review(before, { [FILE]: before[FILE]!.replace(from, to) }, RULE, { diffOnly });
      expect(watched(FILE)).toEqual([]);
      expect(of(FILE).level).not.toBe('critical');
    }
  });

  it('flags lines that were only removed, and a removed decorator', () => {
    const gone = review(before, { [FILE]: before[FILE]!.replace("  if (amount > paid) throw new Error('Too much');\n", '') }, RULE);
    expect(gone.watched(FILE)[0]).toMatchObject({ lineType: 'del', title: '`refund` changed, and your team watches it' });
    const py = 'import a\n\n@login_required\ndef refund(x):\n    return x\n';
    expect(review({ 'v.py': py }, { 'v.py': py.replace('@login_required\n', '') }, { 'v.py#refund': 'high' }).watched('v.py')).toHaveLength(1);
  });

  it('keeps separate notes for two functions in one file', () => {
    const { r } = review(before, { [FILE]: before[FILE]!.replace('step(8)', 'step(80)').replace('Receipt', 'Your receipt') }, { ...RULE, [`${FILE}#receipt`]: { level: 'high', note: 'Shows the tax' } });
    expect(r.checklist.map((c) => c.check)).toEqual(expect.arrayContaining(['Nobody can be refunded twice', 'Shows the tax']));
  });

  it('follows a function that moves to another file, even when it’s edited on the way', () => {
    const { watched, of } = review(
      { ...before, 'src/util/money.ts': 'export const EUR = 1;\n' },
      { [FILE]: `${receipt}\nexport const last = 1;\n`, 'src/util/money.ts': `export const EUR = 1;\n\n${refund.replace('amount > paid', 'amount > paid + 1')}` },
      RULE,
    );
    expect(watched(FILE)[0]!.title).toBe('`refund` moved to src/util/money.ts');
    expect(watched('src/util/money.ts')).toEqual([expect.objectContaining({ severity: 4, title: `Watched code moved here from refund in ${FILE}`, check: 'Nobody can be refunded twice', why: expect.stringMatching(/1 of its \d+ lines changed/) })]);
    expect(of('src/util/money.ts').level).toBe('critical');
  });

  it('follows a short function too', () => {
    const one = 'export function isAdmin(u: User) {\n  return u.role === "admin";\n}\n';
    const { watched } = review({ 'a.ts': `${receipt}\n${one}`, 'b.ts': 'export const b = 1;\n' }, { 'a.ts': receipt, 'b.ts': `export const b = 1;\n${one}` }, { 'a.ts#isAdmin': 'critical' });
    expect(watched('b.ts')).toHaveLength(1);
  });

  it('follows code out of a watched path, and out of one by renaming the file', () => {
    const moved = review({ ...before, 'src/util/money.ts': 'export const EUR = 1;\n' }, { [FILE]: `${receipt}\nexport const last = 1;\n`, 'src/util/money.ts': `export const EUR = 1;\n\n${refund}` }, { 'src/billing/**': { level: 'high', note: 'Ask Sam' } });
    expect(moved.watched('src/util/money.ts')).toEqual([expect.objectContaining({ title: `Watched code moved here from ${FILE}`, severity: 3, note: 'Ask Sam', why: expect.stringContaining('the same as before') })]);
    const renamed = review(before, { 'src/util/pay.ts': before[FILE]! }, { 'src/billing/**': 'high' });
    expect(renamed.of('src/util/pay.ts').level).toBe('high');
    expect(renamed.watched('src/util/pay.ts')[0]!.title).toBe('Moved out of a path your team watches');
  });

  it('doesn’t call unrelated or common lines moved', () => {
    const { watched } = review(
      { [FILE]: before[FILE]!, 'other.ts': 'export const o = 1;\n' },
      { [FILE]: `${receipt}\nexport const last = 1;\n`, 'other.ts': 'export const o = 1;\nexport function go(order: Order) {\n  const paid = 1;\n  if (!order) return undefined;\n  return order.id;\n}\n' },
      { 'src/billing/**': 'critical', ...RULE },
    );
    expect(watched('other.ts')).toEqual([]);
    expect(watched(FILE).map((f) => f.title)).toContain('`refund` was removed or renamed');
  });

  it('says when a watched function isn’t there, without raising the level', () => {
    const bill = { [FILE]: before[FILE]!.replace('Receipt', 'Bill') };
    const { watched, of } = review(before, bill, { [`${FILE}#refnd`]: 'critical', 'src/**#nope': 'high' });
    expect(watched(FILE)).toEqual([expect.objectContaining({ rule: 'watch-not-found', severity: 1, check: `Fix or remove "${FILE}#refnd" in .reviewmap.json.` })]);
    expect(of(FILE).level).toBe(review(before, bill, {}).of(FILE).level);
  });

  it('respects ignored paths', () => {
    const { of } = review(before, deep, RULE, { more: { ignore: ['src/billing/**'] } });
    expect(of(FILE).level).toBe('skip');
  });

  it('works on only what changed since a review', () => {
    const config = cfg(RULE);
    const first: Record<string, string> = { [FILE]: before[FILE]!.replace('Receipt', 'Bill') };
    const second: Record<string, string> = { [FILE]: first[FILE]!.replace('step(8)', 'step(80)') };
    const full = gitDiff(before, second);
    const s = sinceReview(gitDiff(before, first), full);
    const r = analyze(s.diff, config, locateWatched(parseDiff(full), config, (p) => second[p]));
    expect(r.files[0]!.findings.map((f) => f.rule)).toContain('watched-function');
  });

  it('works out the old file from the new one, and notices when they don’t belong together', () => {
    const after = `// top\n${deep[FILE]!.replace('export const last = 1;\n', '')}`;
    const [f] = parseDiff(gitDiff(before, { [FILE]: after }));
    expect(undo(f!, after)).toBe(before[FILE]);
    expect(undo(f!, after.replace(/\n/g, '\r\n'))).toBe(before[FILE]);
    expect(undo(f!, 'something else')).toBeUndefined();
  });

  it('reads the working tree, or what’s staged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rm-watch-repo-'));
    const git = (...args: string[]) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd: dir, encoding: 'utf8' });
    try {
      const file = (n: number) => `export class Orders {\n  refund() {\n${filler(9).replace('step(5)', `step(${n})`)}\n  }\n}\n`;
      git('init', '-q', '-b', 'main');
      writeFileSync(join(dir, 'o.ts'), file(5));
      git('add', '.');
      git('commit', '-q', '-m', 'one');
      writeFileSync(join(dir, 'o.ts'), file(50));
      git('add', '.');
      // Not staged, and it shifts every line.
      writeFileSync(join(dir, 'o.ts'), `// top\n// more\n${file(51)}`);
      const config = cfg({ 'o.ts#Orders.refund': 'high' });
      for (const [staged, line] of [[true, 'const x5 = step(50);'], [false, 'const x5 = step(51);']] as const) {
        const c = changes({ cwd: dir, staged });
        expect(analyze(c.diff, config, locateWatched(parseDiff(c.diff), config, c.read)).files[0]!.findings[0]).toMatchObject({ rule: 'watched-function', excerpt: line });
      }
      expect(changes({ cwd: dir }).read('../../outside.txt')).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
