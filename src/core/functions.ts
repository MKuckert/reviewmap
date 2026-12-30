/**
 * Finds where a function, class or constant starts and ends, by name. Small on purpose: no parser and no
 * dependencies, just strings and comments masked out and brackets (or indentation) followed to the end.
 */

export interface Span {
  /** 1-based first and last line, with any decorators above it. */
  start: number;
  end: number;
  /** The line with the name on it. */
  def: number;
}

const extOf = (path: string) => /\.(\w+)$/.exec(path)?.[1]?.toLowerCase() ?? '';
const JS = /^(?:[cm]?[jt]sx?|vue|svelte|astro)$/;
const INDENTED = /^(?:pyi?|gd|nim)$/;
const RUBY = /^(?:rb|rake|ex|exs|cr|lua|jl)$/;
const HASH_COMMENTS = /^(?:pyi?|gd|nim|rb|rake|ex|exs|cr|jl|sh|bash|php|r|pl|ps1|tf)$/;
const NO_SLASH_COMMENTS = /^(?:pyi?|gd|nim|rb|rake|ex|exs|cr|jl|sh|bash|lua|sql|r|pl|ps1)$/;

/** Blank out strings, comments and regular expressions, keeping every line and column where it was. */
export function maskCode(text: string, path: string): string {
  const ext = extOf(path);
  const js = JS.test(ext);
  const hash = HASH_COMMENTS.test(ext);
  const slash = !NO_SLASH_COMMENTS.test(ext);
  const dashes = ext === 'sql' || ext === 'lua';
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = ' ';
  };
  /** Bracket depth inside each open `${ }`. */
  const templates: number[] = [];
  let i = 0;
  const template = () => {
    const from = i;
    while (i < text.length) {
      if (text[i] === '\\') i += 2;
      else if (text[i] === '`') {
        i++;
        break;
      } else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        templates.push(0);
        break;
      } else i++;
    }
    blank(from, i);
  };
  while (i < text.length) {
    const c = text[i]!;
    const two = text.slice(i, i + 2);
    if ((slash && two === '//') || (hash && c === '#' && !(ext === 'php' && text[i + 1] === '[')) || (dashes && two === '--')) {
      const to = text.indexOf('\n', i);
      const end = to < 0 ? text.length : to;
      blank(i, end);
      i = end;
    } else if (slash && two === '/*') {
      const to = text.indexOf('*/', i + 2);
      const end = to < 0 ? text.length : to + 2;
      blank(i, end);
      i = end;
    } else if ((c === '"' || c === "'") && text.startsWith(c.repeat(3), i) && !js) {
      const to = text.indexOf(c.repeat(3), i + 3);
      const end = to < 0 ? text.length : to + 3;
      blank(i, end);
      i = end;
    } else if (c === '"' || c === "'") {
      // Rust lifetimes ('a) and digit separators (1'000) aren't strings.
      if (c === "'" && ((ext === 'rs' && !/^'(?:\\.[^']*|[^'\\])'/.test(text.slice(i, i + 12))) || /[0-9]/.test(text[i - 1] ?? ''))) {
        i++;
        continue;
      }
      const from = i++;
      while (i < text.length && text[i] !== c && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      if (text[i] === c) i++;
      blank(from, i);
    } else if (c === '`' && js) {
      blank(i, i + 1);
      i++;
      template();
    } else if (c === '`') {
      const to = text.indexOf('`', i + 1);
      const end = to < 0 ? i + 1 : to + 1;
      blank(i, end);
      i = end;
    } else if (js && c === '/' && /(?:^|[(,=:[!&|?{};>\n]|\breturn)\s*$/.test(text.slice(Math.max(0, i - 40), i))) {
      const m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/\w*/.exec(text.slice(i, i + 2000));
      if (m) blank(i, i + m[0].length);
      i += m ? m[0].length : 1;
    } else {
      if (templates.length) {
        if (c === '{') templates[templates.length - 1]!++;
        else if (c === '}' && templates[templates.length - 1]!-- === 0) {
          templates.pop();
          blank(i, i + 1);
          i++;
          template();
          continue;
        }
      }
      i++;
    }
  }
  return out.join('');
}

const KEYWORD =
  /(?:^|[\s;{}(])(?:function\s*\*?|def|defp|func|fn|fun|class|interface|struct|enum|trait|type|impl(?:<[^>]*>)?|module|defmodule|object|protocol|extension|record|mod|namespace|sub|union)\s+(?:\([^)]*\)\s*)?(?:[\w$]+(?:\.|::))*$/;
const SQL = /\b(?:function|procedure|table|view|trigger|policy|type)\s+(?:if\s+not\s+exists\s+)?(?:\w+\.)*$/i;
const MODIFIERS = String.raw`(?:(?:export|default|declare|public|private|protected|internal|static|readonly|final|override|pub(?:\([^)]*\))?|local|lazy|abstract)\s+)*`;
const VARIABLE = new RegExp(String.raw`^\s*${MODIFIERS}(?:const|let|var|val|static)\s+(?:mut\s+)?$`);
const MEMBER = new RegExp(String.raw`^\s*${MODIFIERS}(?:[\w$]+\.)*#?$`);
const ARROW = /^\??\s*(?::[^=\n]+)?[:=]\s*(?:async\s*)?(?:function\b|(?:<[^>\n]*>)?\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)\s*(?::[^=]+)?=>|[\w$]+\s*=>)/;
const NOT_A_TYPE = /\b(?:return|await|new|throw|throws|else|case|typeof|in|of|yield|if|while|for|switch|and|or|not|delete|do|go|defer|import|from|raise|assert|echo|print)\b/;
const HEAD_END = /^\s*(?:\{|:\s*[^\s:]|=>|->|throws\b|const\b|noexcept\b|override\b|final\b|where\b|async\b)/;

type How = 'block' | 'value';

/** After the closing bracket that matches the "(" at `from`. */
function afterParens(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/** Is the name at `at` being defined here (and not called or mentioned)? */
function defines(code: string, at: number, name: string, ext: string): How | undefined {
  const lineStart = code.lastIndexOf('\n', at - 1) + 1;
  const before = code.slice(lineStart, at);
  const rest = at + name.length;
  const after = code.slice(rest, rest + 1500);
  if (/^\s*(?:import|from|use|require|#include)\b/.test(before)) return undefined;
  if (KEYWORD.test(before) || /\bimpl\b.*\bfor\s+$/.test(before) || (ext === 'sql' && SQL.test(before))) {
    // TypeScript's `type X = …` and Kotlin's `fun x() = …` end like a value does.
    return /\btype\s+$/.test(before) && /^\s*(?:<[^=]*>)?\s*=/.test(after) ? 'value' : 'block';
  }
  if (VARIABLE.test(before) && /^\s*(?:[:=;]|\?:)/.test(after)) return 'value';
  if (INDENTED.test(ext) || RUBY.test(ext)) return /^\s*$/.test(before) && /^\s*(?::[^=\n]+)?=(?!=)/.test(after) ? 'value' : undefined;
  if (MEMBER.test(before) && ARROW.test(after)) return 'value';

  // A method or C-style function: modifiers and a type, the name, (…) and then a body.
  const open = /^\s*(?:<[^()]*>)?\s*\(/.exec(after);
  if (!open || !/(?:^|[\s*&#]|::)$/.test(before) || !/^[\w$<>[\],.?*&:~#\s]*$/.test(before) || NOT_A_TYPE.test(before)) return undefined;
  const close = afterParens(code, rest + open[0].length - 1);
  return close > 0 && HEAD_END.test(code.slice(close, close + 200)) ? 'block' : undefined;
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;

/** The position just past the end of the definition whose name ends at `from`, following brackets. */
function endByBrackets(code: string, from: number, how: How): number {
  let depth = 0;
  let value = how === 'value';
  for (let i = from; i < code.length; i++) {
    const c = code[i]!;
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth < 0) return code.slice(0, i).trimEnd().length;
      // A "}" ends the block, unless it only closed a type such as `Promise<{ ok: boolean }> {`.
      if (depth === 0 && c === '}' && !value && !/^[ \t]*(?:[>[\]|&{)]|,[ \t]*\S)/.test(code.slice(i + 1, i + 40))) return i + 1;
    } else if (depth === 0) {
      if (c === ';' || (c === ',' && /^[ \t]*(?:\n|$)/.test(code.slice(i + 1, i + 40)) && value)) return i + 1;
      if (c === '=' && !value && !/[=<>!]/.test(code[i - 1] ?? '') && !/[=>]/.test(code[i + 1] ?? '')) value = true;
      if (c === '\n') {
        const next = /^\s*(\S)?/.exec(code.slice(i, i + 400))!;
        const gap = /^\n[ \t]*\n/.test(code.slice(i, i + 80));
        if (value ? !/[=,(+\-*&|?:<>.]\s*$/.test(code.slice(Math.max(0, i - 60), i)) && !/[.?:&|+*)=\]}]/.test(next[1] ?? '') : gap && next[1] !== '{') return i;
      }
    }
  }
  return -1;
}

function endLine(raw: string[], masked: string[], code: string, at: number, line: number, how: How, ext: string): number {
  const indent = indentOf(masked[line]!);
  if (INDENTED.test(ext) && how === 'block') {
    let depth = 0;
    let head = line;
    for (; head < masked.length; head++) {
      for (const c of masked[head]!) depth += '([{'.includes(c) ? 1 : ')]}'.includes(c) ? -1 : 0;
      if (depth <= 0) break;
    }
    let last = Math.min(head, masked.length - 1);
    for (let i = last + 1; i < masked.length; i++) {
      if (!raw[i]!.trim()) continue;
      if (indentOf(raw[i]!) > indent) last = i;
      else if (masked[i]!.trim()) break;
    }
    return last;
  }
  if (RUBY.test(ext) && how === 'block') {
    for (let i = line + 1; i < masked.length; i++) if (indentOf(masked[i]!) <= indent && masked[i]!.trim()) return /^\s*end\b/.test(masked[i]!) ? i : line;
    return masked.length - 1;
  }
  const end = endByBrackets(code, at, how);
  if (end >= 0) return code.slice(0, end).split('\n').length - 1;
  // Brackets never closed (a cut-off file): go by indentation.
  for (let i = line + 1; i < masked.length; i++) if (masked[i]!.trim() && indentOf(masked[i]!) <= indent) return /^\s*[)\]}]/.test(masked[i]!) ? i : i - 1;
  return masked.length - 1;
}

const DECORATOR = /^\s*(?:@[\w.]|#\[|\[\w.*\]\s*$)/;

/** A name to watch: `refund`, or `Orders.refund` (also `Orders::refund`) for one method. */
export const NAME = /^[\w$]+(?:(?:\.|::)[\w$]+)*[?!]?$/;

/** Every definition of `name` in the text. Overloads and redefinitions each get their own span. */
export function findDefinitions(text: string, name: string, path: string): Span[] {
  const parts = name.split(/\.|::/);
  const last = parts.pop()!;
  if (!text.includes(last)) return [];
  const ext = extOf(path);
  const code = maskCode(text, path);
  const masked = code.split('\n');
  const raw = text.split('\n');
  const owner = parts.pop();
  const inside = owner ? findDefinitions(text, [...parts, owner].join('.'), path) : [];

  const out: (Span & { plain: boolean })[] = [];
  const re = new RegExp(`(?<![\\w$])${last.replace(/[$?!]/g, '\\$&')}(?![\\w$])`, 'g');
  for (let m = re.exec(code); m; m = re.exec(code)) {
    const line = code.slice(0, m.index).split('\n').length - 1;
    if (out.some((s) => line + 1 >= s.def && line + 1 <= s.end)) continue;
    const how = defines(code, m.index, last, ext);
    if (!how) continue;
    if (owner && !inside.some((s) => line + 1 > s.def && line + 1 <= s.end)) {
      // Methods written outside their class: Go receivers, C++ and prototypes.
      const before = code.slice(code.lastIndexOf('\n', m.index - 1) + 1, m.index);
      if (!new RegExp(`(?<![\\w$])${owner.replace(/\$/g, '\\$')}(?:::|\\.prototype\\.|\\.|(?:\\[[^\\]]*\\])?\\)\\s*)$`).test(before)) continue;
    }
    let start = line;
    while (start > 0 && DECORATOR.test(raw[start - 1]!)) start--;
    const plain = how === 'value' && !ARROW.test(code.slice(m.index + last.length, m.index + last.length + 1500)) && !/\btype\s+$/.test(code.slice(0, m.index).slice(-20));
    out.push({ plain, start: start + 1, end: Math.max(line, endLine(raw, masked, code, m.index + last.length, line, how, ext)) + 1, def: line + 1 });
  }
  // A variable that shares the function's name isn't what the rule means.
  const functions = out.filter((s) => !s.plain);
  return (functions.length ? functions : out).map(({ start, end, def }) => ({ start, end, def }));
}
