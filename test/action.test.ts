import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

/**
 * GitHub refuses to load the whole Action if action.yml isn't valid YAML, and nothing else here reads that file.
 * An unquoted value can't contain ": " or " #", which is easy to miss in a long description.
 */
function brokenLines(yml: string): string[] {
  return yml.split(/\r?\n/).flatMap((line, i) => {
    const value = /^\s*(?:- )?[\w-]+:\s+(.+)$/.exec(line)?.[1];
    if (!value || line.trim().startsWith('#')) return [];
    const quoted = /^'(?:[^']|'')*'$/.test(value) || /^"(?:[^"\\]|\\.)*"$/.test(value);
    const unsafe = /^['"]/.test(value) || /:(?:\s|$)|\s#|^[[\]{}&*!|>%@`]/.test(value);
    return !quoted && unsafe ? [`line ${i + 1}: ${line.trim()}`] : [];
  });
}

describe('action.yml', () => {
  const yml = readFileSync('action.yml', 'utf8');

  it('has no value that GitHub fails to read', () => {
    expect(brokenLines(yml)).toEqual([]);
    expect(yml).not.toContain('\t');
  });

  it('catches the unquoted colon that broke v1', () => {
    expect(brokenLines('    description: Needs "permissions: contents: write". Public only.')).toHaveLength(1);
    expect(brokenLines(`    description: 'Needs "permissions: contents: write". Public only.'`)).toEqual([]);
  });

  it('points at a bundle that is in the repository', () => {
    const main = /^\s+main:\s+(\S+)$/m.exec(yml)?.[1];
    expect(main).toBeTruthy();
    expect(existsSync(main!)).toBe(true);
  });
});
