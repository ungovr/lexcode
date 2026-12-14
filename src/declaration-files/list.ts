import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { ToolError } from '../errors.js';
import type { DeclarationKind, DeclarationList } from '../types.js';
import { digestOf } from './digest.js';
import { compilePattern } from './match.js';

/** The snapshot of UnGovr's activity declaration files list, beside registry.snapshot.json. */
export const DECLARATION_SNAPSHOT = 'declaration-files.snapshot.yml';

type Obj = Record<string, unknown>;

/** The one version of the declaration files list this LexCode reads, as UnGovr's list check requires. */
const LIST_VERSION = 1;

const READS: readonly DeclarationKind['read'][] = ['keys', 'prose', 'both'];
const ENTRY_FIELDS = new Set(['kind', 'name', 'patterns', 'contains', 'read', 'hints']);

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isText(v: unknown): v is string {
  return typeof v === 'string' && v !== '';
}

function toKind(file: string, e: unknown, n: number): DeclarationKind {
  if (!isObj(e) || !isText(e['kind'])) throw new ToolError(`${file}: files entry ${n} has no kind`);
  const where = `${file}: ${e['kind']}`;
  const extra = Object.keys(e).filter((k) => !ENTRY_FIELDS.has(k));
  if (extra.length > 0) throw new ToolError(`${where}: unknown field ${extra.join(', ')}`);
  if (!isText(e['name'])) throw new ToolError(`${where}: name must be a non-empty string`);
  const patterns = e['patterns'];
  if (!Array.isArray(patterns) || patterns.length === 0 || !patterns.every(isText)) {
    throw new ToolError(`${where}: patterns must be a non-empty list of globs`);
  }
  for (const p of patterns) {
    try {
      compilePattern(p);
    } catch (err) {
      throw new ToolError(`${where}: ${(err as Error).message}`);
    }
    // The file name is matched without regard to case, and JavaScript and Python fold non-ASCII case
    // differently, so the two matchers could answer otherwise. UnGovr's list check refuses it too.
    if (!/^[\x00-\x7f]*$/.test(p.split('/').pop() as string)) {
      throw new ToolError(`${where}: pattern ${JSON.stringify(p)} has a non-ASCII character in its file name, whose case JavaScript and Python fold differently`);
    }
  }
  const read = e['read'];
  if (typeof read !== 'string' || !(READS as readonly string[]).includes(read)) {
    throw new ToolError(`${where}: read must be one of ${READS.join(', ')}`);
  }
  const hints = e['hints'];
  if (!isObj(hints) || !Object.values(hints).every(isText)) {
    throw new ToolError(`${where}: hints must map activity ids to when-text`);
  }
  const kind: DeclarationKind = {
    kind: e['kind'],
    name: e['name'],
    patterns: [...patterns],
    read: read as DeclarationKind['read'],
    hints: Object.entries(hints).map(([id, when]) => ({ id, when: when as string })),
  };
  // An absent contains means the path alone decides; a present one that is null or not text is a broken copy.
  if ('contains' in e) {
    const lit = e['contains'];
    // As UnGovr's list check: a literal of only whitespace, or one holding a non-ASCII character, is refused.
    if (!isText(lit) || lit.trim() === '' || !/^[\x00-\x7f]*$/.test(lit)) {
      throw new ToolError(`${where}: contains must be a non-empty string of ASCII characters`);
    }
    kind.contains = lit;
  }
  return kind;
}

/**
 * The declaration files list from a rules home, or undefined when the home has no snapshot (a
 * vendored rule set that predates it). Refuses a snapshot of the wrong shape, and one whose
 * `{version, dependency_dirs, files, cases}` do not hash to its `digest`.
 */
export function loadDeclarationList(dir: string): DeclarationList | undefined {
  const file = join(dir, DECLARATION_SNAPSHOT);
  if (!existsSync(file)) return undefined;
  let doc: unknown;
  try {
    doc = parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new ToolError(`cannot read the declaration files snapshot ${file}: ${(e as Error).message}`);
  }
  if (!isObj(doc)) throw new ToolError(`${file}: the declaration files snapshot is not a mapping`);
  const { from, digest, version, dependency_dirs: dirs, files, cases } = doc;
  if (!isText(from)) throw new ToolError(`${file}: from must name the UnGovr commit`);
  if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) {
    throw new ToolError(`${file}: digest must be 64 lower-case hex digits`);
  }
  if (!Number.isInteger(version)) throw new ToolError(`${file}: version must be an integer`);
  if (version !== LIST_VERSION) {
    throw new ToolError(`${file}: the declaration files snapshot is version ${String(version)}; this LexCode reads version ${LIST_VERSION} only. Update LexCode, or use the snapshot its rule set ships.`);
  }
  if (!Array.isArray(dirs) || !dirs.every(isText)) throw new ToolError(`${file}: dependency_dirs must be a list of names`);
  if (!Array.isArray(files)) throw new ToolError(`${file}: files must be a list`);
  if (!isObj(cases)) throw new ToolError(`${file}: cases must be a mapping`);
  const kinds = files.map((e, i) => toKind(file, e, i + 1));
  if (digestOf({ version, dependency_dirs: dirs, files, cases }) !== digest) {
    throw new ToolError(`${file}: the declaration files snapshot was edited by hand: its digest does not match`);
  }
  return { from, digest, dependencyDirs: [...dirs], kinds, cases };
}
