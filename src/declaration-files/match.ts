import { ToolError } from '../errors.js';
import type { DeclarationList } from '../types.js';

/** A `contains` literal is looked for in this many leading bytes of a file, in both repos (#15301). */
export const CONTAINS_WINDOW = 65_536;

const REFUSED = /[[\]{}\\!]/;
const REGEX_SPECIALS = /[.*+?^$()|[\]{}\\/]/;

function segment(seg: string, glob: string, anyCase: boolean): string {
  const bad = REFUSED.exec(seg);
  if (bad) throw new ToolError(`unsupported glob character ${JSON.stringify(bad[0])} in ${JSON.stringify(glob)}`);
  let out = '';
  for (const ch of seg) {
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else if (anyCase && /[A-Za-z]/.test(ch)) out += `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
    else out += REGEX_SPECIALS.test(ch) ? `\\${ch}` : ch;
  }
  return out;
}

/**
 * The expression for one glob over a repo-relative POSIX path, anchored at both ends. `**` as a
 * whole segment spans zero or more directories; `*` and `?` stay inside one segment. Directory
 * names match exactly and the file name without regard to ASCII case. Brackets, braces, `!` and
 * backslashes are refused rather than half-supported, as UnGovr's `compile_pattern` refuses them.
 */
export function compilePattern(glob: string): RegExp {
  if (glob === '' || glob.startsWith('/') || glob.endsWith('/')) {
    throw new ToolError(`not a relative file glob: ${JSON.stringify(glob)}`);
  }
  const segs = glob.split('/');
  if (segs[segs.length - 1] === '**' || segs.includes('')) {
    throw new ToolError(`a glob must end in a file name: ${JSON.stringify(glob)}`);
  }
  let src = '';
  segs.forEach((seg, i) => {
    if (seg === '**') src += '(?:[^/]+/)*';
    else if (seg.includes('**')) throw new ToolError(`\`**\` must be a whole segment: ${JSON.stringify(glob)}`);
    else if (i === segs.length - 1) src += segment(seg, glob, true);
    else src += `${segment(seg, glob, false)}/`;
  });
  return new RegExp(`^${src}$`, 'u');
}

const compiled = new Map<string, RegExp>();

/** A glob compiled once (`compilePattern`). */
export function patternFor(glob: string): RegExp {
  let rx = compiled.get(glob);
  if (rx === undefined) {
    rx = compilePattern(glob);
    compiled.set(glob, rx);
  }
  return rx;
}

/**
 * Every listed kind a file is, in list order: one of the kind's patterns matches its path and, when
 * the kind has `contains`, the literal's UTF-8 bytes are in the first CONTAINS_WINDOW bytes of `head`.
 */
export function kindsOf(path: string, head: Uint8Array, list: DeclarationList): string[] {
  const window = Buffer.from(head.buffer, head.byteOffset, Math.min(head.byteLength, CONTAINS_WINDOW));
  const found: string[] = [];
  for (const k of list.kinds) {
    if (!k.patterns.some((p) => patternFor(p).test(path))) continue;
    if (k.contains !== undefined && !window.includes(Buffer.from(k.contains, 'utf8'))) continue;
    found.push(k.kind);
  }
  return found;
}

/**
 * The dependency a path sits in: its first dependency directory segment and the package name after
 * it (a scoped npm name keeps its scope), or undefined when the path is the project's own.
 */
export function dependencyOf(path: string, dirs: readonly string[]): string | undefined {
  const segs = path.split('/');
  for (let i = 0; i < segs.length - 1; i++) {
    if (!dirs.includes(segs[i] as string)) continue;
    let end = i + 2;
    if (end < segs.length && (segs[i + 1] as string).startsWith('@')) end += 1;
    return segs.slice(0, Math.min(end, segs.length - 1)).join('/');
  }
  return undefined;
}
