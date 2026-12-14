import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, digestOf } from '../../src/declaration-files/digest.js';
import { CONTAINS_WINDOW, compilePattern, dependencyOf, kindsOf } from '../../src/declaration-files/match.js';
import { ToolError } from '../../src/errors.js';
import { loadRuleSet } from '../../src/rules/load.js';
import type { DeclarationList } from '../../src/types.js';
import { tree } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_RULES = resolve(here, '..', '..', 'rules');
const RULES_HOME = resolve(here, '..', 'repos', 'rules-home');
const SNAPSHOT = 'declaration-files.snapshot.yml';
const SNAPSHOT_TEXT = readFileSync(resolve(PACKAGE_RULES, SNAPSHOT), 'utf8');
const RAW = parse(SNAPSHOT_TEXT) as {
  digest: string;
  version: unknown;
  dependency_dirs: unknown;
  files: { kind: string; hints: Record<string, string> }[];
  cases: {
    kinds_of: { path: string; head: string; kinds: string[] }[];
    patterns: { glob: string; yes: string[]; no: string[] }[];
    refused: string[];
    dependency_of: { path: string; dependency: string | null }[];
    contains_window: number;
  };
};
const CASES = RAW.cases;

// The hint ids the list names that LexCode's pinned registry does not hold as current (#15301, D5).
// A record leaves them out; a registry bump that admits one moves this pin, so the change is seen.
const HINT_IDS_OUTSIDE_REGISTRY = [
  'places_automated_calls',
  'provides_general_purpose_ai_model',
  'sells_goods',
  'sends_automated_texts',
  'sends_commercial_email',
  'serves_education_institutions',
];

afterEach(() => {
  vi.unstubAllEnvs();
});

function bundledList(): DeclarationList {
  vi.stubEnv('LEXCODE_RULES_HOME', '');
  const list = loadRuleSet().declarationList;
  if (list === undefined) throw new Error('the bundled rule set has no declaration files list');
  return list;
}

/** A rules home copied from the test one, holding `snapshot` as its declaration files snapshot. */
function homeWith(snapshot: string): string {
  const copy = (f: string): string => readFileSync(resolve(RULES_HOME, f), 'utf8');
  return tree({
    'classes.yml': copy('classes.yml'),
    'registry.snapshot.json': copy('registry.snapshot.json'),
    'ruleset.yml': copy('ruleset.yml'),
    [SNAPSHOT]: snapshot,
  });
}

describe('the declaration files snapshot', () => {
  it('hashes to the digest it holds', () => {
    const list = bundledList();
    const subset = { version: RAW.version, dependency_dirs: RAW.dependency_dirs, files: RAW.files, cases: RAW.cases };
    expect(list.digest).toBe(RAW.digest);
    expect(digestOf(subset)).toBe(list.digest);
  });

  it('writes canonical JSON: keys sorted at every level, no whitespace, non-ASCII kept', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 'é "q"', c: null }, true] })).toBe('{"a":[{"c":null,"d":"é \\"q\\""},true],"b":1}');
  });

  it('keeps each kind in list order, its hints in list order, and contains only where the list has it', () => {
    const list = bundledList();
    expect(list.kinds.map((k) => k.kind)).toEqual(RAW.files.map((f) => f.kind));
    expect(list.kinds.map((k) => k.hints.map((h) => h.id))).toEqual(RAW.files.map((f) => Object.keys(f.hints)));
    const privacy = list.kinds.find((k) => k.kind === 'apple_privacy_manifest');
    expect(privacy && 'contains' in privacy).toBe(false);
    expect(list.kinds.find((k) => k.kind === 'browser_extension_manifest')?.contains).toBe('manifest_version');
  });

  it('names the hint ids outside the pinned registry', () => {
    vi.stubEnv('LEXCODE_RULES_HOME', '');
    const rs = loadRuleSet();
    const ids = new Set(rs.declarationList?.kinds.flatMap((k) => k.hints.map((h) => h.id)));
    const outside = [...ids].filter((id) => rs.registry.get(id)?.status !== 'current').sort();
    expect(outside).toEqual(HINT_IDS_OUTSIDE_REGISTRY);
  });

  it('is refused when edited by hand', () => {
    const edited = SNAPSHOT_TEXT.replace('the file is present in an app target', 'the file is present');
    expect(edited).not.toBe(SNAPSHOT_TEXT);
    vi.stubEnv('LEXCODE_RULES_HOME', homeWith(edited));
    expect(() => loadRuleSet()).toThrow(/the declaration files snapshot was edited by hand: its digest does not match/);
  });

  it('refuses a contains that is null or not a string, rather than taking it as absent', () => {
    for (const bad of ['null', '5']) {
      const edited = SNAPSHOT_TEXT.replace('contains: manifest_version', `contains: ${bad}`);
      expect(edited).not.toBe(SNAPSHOT_TEXT);
      vi.stubEnv('LEXCODE_RULES_HOME', homeWith(edited));
      expect(() => loadRuleSet()).toThrow(/browser_extension_manifest: contains must be a non-empty string/);
    }
  });
});

describe('the declaration files snapshot, refused as UnGovr\'s list check refuses it', () => {
  const refused = (from: string, to: string, message: RegExp): void => {
    const edited = SNAPSHOT_TEXT.replace(from, to);
    expect(edited).not.toBe(SNAPSHOT_TEXT);
    vi.stubEnv('LEXCODE_RULES_HOME', homeWith(edited));
    expect(() => loadRuleSet()).toThrow(message);
  };

  it('refuses a list of any version but 1, naming the version', () => {
    refused('\nversion: 1\n', '\nversion: 2\n', /declaration files snapshot is version 2; this LexCode reads version 1 only/);
    refused('\nversion: 1\n', '\nversion: 0\n', /is version 0; this LexCode reads version 1 only/);
  });

  it('refuses a pattern whose file name holds a non-ASCII character, and not one whose directory does', () => {
    refused("'**/PRIVACY.md'", "'**/PRIVAC\u00dd.md'", /pattern "\*\*\/PRIVAC\u00dd\.md" has a non-ASCII character in its file name/);
    refused("'**/PRIVACY.md'", "'**/privacy.\u00e9t\u00e9'", /non-ASCII character in its file name/);
    // A directory segment is matched exactly, so it folds no case: the digest refuses the edit, not the check.
    refused("'**/PRIVACY.md'", "'d\u00e9cl/PRIVACY.md'", /edited by hand: its digest does not match/);
  });

  it('refuses a contains that is empty, only whitespace or not ASCII', () => {
    for (const bad of ["''", "' '", 'manif\u00e9st_version']) {
      refused('contains: manifest_version', `contains: ${bad}`, /browser_extension_manifest: contains must be a non-empty string of ASCII characters/);
    }
  });
});

describe('the shared match cases', () => {
  it.each(CASES.kinds_of)('kinds of $path', ({ path, head, kinds }) => {
    expect(kindsOf(path, Buffer.from(head, 'utf8'), bundledList())).toEqual(kinds);
  });

  it.each(CASES.patterns)('$glob', ({ glob, yes, no }) => {
    const rx = compilePattern(glob);
    for (const p of yes) expect(rx.test(p), p).toBe(true);
    for (const p of no) expect(rx.test(p), p).toBe(false);
  });

  it.each(CASES.refused)('refuses the glob %j', (glob) => {
    expect(() => compilePattern(glob)).toThrow(ToolError);
  });

  it.each(CASES.dependency_of)('dependency of $path', ({ path, dependency }) => {
    expect(dependencyOf(path, bundledList().dependencyDirs) ?? null).toBe(dependency);
  });

  it('looks for contains in the same window', () => {
    expect(CASES.contains_window).toBe(CONTAINS_WINDOW);
    expect(CONTAINS_WINDOW).toBe(65_536);
  });

  it('matches a contains literal that ends at the last byte of the window, and not one past it', () => {
    const list = bundledList();
    const lit = 'manifest_version';
    const path = 'ext/manifest.json';
    const ending = Buffer.from(' '.repeat(CONTAINS_WINDOW - lit.length) + lit, 'utf8');
    expect(ending.length).toBe(CONTAINS_WINDOW);
    expect(kindsOf(path, ending, list)).toEqual(['browser_extension_manifest']);
    const straddling = Buffer.from(' '.repeat(CONTAINS_WINDOW - lit.length + 1) + lit, 'utf8');
    expect(kindsOf(path, straddling, list)).toEqual([]);
    const after = Buffer.from(' '.repeat(CONTAINS_WINDOW) + lit, 'utf8');
    expect(kindsOf(path, after, list)).toEqual([]);
  });

  it('matches directory segments exactly and the file name without regard to case', () => {
    const rx = compilePattern('Ios/**/*-Info.plist');
    expect(rx.test('Ios/a/App-INFO.PLIST')).toBe(true);
    expect(rx.test('ios/a/App-Info.plist')).toBe(false);
    expect(compilePattern('a?.json').test('a/.json')).toBe(false);
  });
});
