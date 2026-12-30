import type { FileReport, Level, Report } from './types.js';
import { LEVEL_RANK } from './analyze.js';

export const LEVEL_LABEL: Record<Level, string> = { critical: 'Critical', high: 'Careful', medium: 'Look', low: 'Glance', skip: 'Skip' };

export const SITE = 'https://yuvraj-ships.github.io/reviewmap/';

export function noiseText(f: FileReport): string {
  switch (f.noise) {
    case 'formatting':
      return 'only whitespace and formatting changed';
    case 'rename':
      return 'renamed, content unchanged';
    case undefined:
      return 'nothing to review';
    case 'lockfile':
      return 'lockfile';
    case 'ignored':
      return 'ignored in .reviewmap.json';
    default:
      return `${f.noise} file`;
  }
}

/** Files that need review, riskiest first. */
export function reviewOrder(r: Report): FileReport[] {
  return r.files.filter((f) => f.level !== 'skip');
}

export function carefulCount(r: Report): number {
  return r.files.filter((f) => LEVEL_RANK[f.level] >= LEVEL_RANK.high).length;
}

export const OWN_RULES_TEXT = 'Rated only by the rules in .reviewmap.json. The built-in checks are off unless listed there.';

/** One sentence that says how worried to be. */
export function verdict(r: Report): string {
  const careful = carefulCount(r);
  if (careful > 0) return `${careful} file${careful === 1 ? '' : 's'} need${careful === 1 ? 's' : ''} a careful look.`;
  if (r.ownRules && reviewOrder(r).length) return r.files.some((f) => f.findings.length) ? 'Your team’s rules flag something small.' : 'Nothing here matches your team’s rules.';
  if (reviewOrder(r).length) return 'Nothing alarming. A normal read-through is enough.';
  return 'Only generated files and formatting. Nothing to review.';
}

export function minutesText(m: number): string {
  if (m < 2) return 'a minute or two';
  if (m < 60) return `about ${Math.round(m)} min`;
  const hours = Math.round(m / 30) / 2;
  return `about ${hours} hour${hours === 1 ? '' : 's'}`;
}

/** Whether the pull request as a whole reaches a level, so CI can fail on "high or worse". */
export function atLeast(r: Report, level: Level): boolean {
  return LEVEL_RANK[r.level] >= LEVEL_RANK[level];
}

/** A problem another check found (launch check, "will it break?") in a changed file. */
export interface FileProblem {
  path?: string;
  line?: number;
  title: string;
  severity: Exclude<Level, 'skip'>;
}

/** For display only: a file with a high problem shouldn't say "Glance" or "safe to skip". With onlyMyRules, only the team's rules decide. */
export function raise(r: Report, problems: FileProblem[]): Report {
  if (r.ownRules) return r;
  const worse = (a: Level, b: Level) => (LEVEL_RANK[b] > LEVEL_RANK[a] ? b : a);
  const files = r.files.map((f) => ({ ...f, level: problems.filter((p) => p.path === f.file.path).reduce<Level>((l, p) => worse(l, p.severity), f.level) }));
  files.sort((a, b) => LEVEL_RANK[b.level] - LEVEL_RANK[a.level]); // Stable: the order inside a level stays.
  return { ...r, files, level: files.reduce<Level>((l, f) => worse(l, f.level), r.level) };
}
