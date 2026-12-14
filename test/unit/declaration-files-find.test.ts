import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findDeclarationFiles, NO_LIST_NOTICE } from '../../src/declaration-files/find.js';
import { enginePlan, readersOf } from '../../src/record/build.js';
import { readAppScope } from '../../src/commands/scan.js';
import { loadRuleSet } from '../../src/rules/load.js';
import { listFiles } from '../../src/scope/files.js';
import type { RuleMeta, RuleSet } from '../../src/types.js';
import { DECLARATION_FIXTURE, EXPECTED_SECTION, NOT_CURRENT_HINTS, NOT_READ, PACKAGE_RULES } from '../helpers/declaration-files.js';
import { tree } from './helpers.js';

let rs: RuleSet;
let work: string;

beforeEach(() => {
  vi.stubEnv('LEXCODE_RULES_HOME', PACKAGE_RULES);
  rs = loadRuleSet();
  // A copy outside any git work tree, so the walk (not this repository's git index) lists its files.
  work = mkdtempSync(join(tmpdir(), 'lexcode-decl-'));
  cpSync(DECLARATION_FIXTURE, work, { recursive: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(work, { recursive: true, force: true });
});

/** The section for the fixture, as the scan builds it: scope from lexlint.yml, readers from the rules that run. */
function sectionFor(includeTests: boolean, set: RuleSet = rs): ReturnType<typeof findDeclarationFiles> {
  const scope = readAppScope(work);
  const { files } = listFiles(work, { include: scope?.include ?? [], exclude: scope?.exclude ?? [], includeTests });
  const plan = enginePlan(set.rules, files);
  return findDeclarationFiles(work, files, plan.rules, set, new Set(plan.targets));
}

describe('findDeclarationFiles over test/repos/declaration-files', () => {
  it('lists the declaration files in scope, field for field', () => {
    const { section, notices } = sectionFor(false);
    expect(section).toEqual(EXPECTED_SECTION);
    expect(notices).toEqual([]);
  });

  it('leaves out a web app manifest, a JSON whose literal is past the window, a test manifest and a file app.scope excludes', () => {
    const paths = sectionFor(false).section.flatMap((k) => k.files.map((f) => f.path));
    for (const p of ['web/manifest.json', 'data/big.json', 'app/src/androidTest/AndroidManifest.xml', 'docs/PRIVACY.md']) expect(paths).not.toContain(p);
  });

  it('lists the test manifest under --include-tests, read by no rule since the launcher rule excludes androidTest', () => {
    const android = sectionFor(true).section.find((k) => k.kind === 'android_manifest');
    const main = EXPECTED_SECTION.find((k) => k.kind === 'android_manifest')?.files ?? [];
    expect(android?.files).toEqual([{ path: 'app/src/androidTest/AndroidManifest.xml', read_by: [], note: NOT_READ }, ...main]);
  });

  it('carries no hint whose id is not current in the pinned registry', () => {
    const text = JSON.stringify(sectionFor(false).section);
    for (const id of NOT_CURRENT_HINTS) {
      expect(rs.registry.get(id)?.status).not.toBe('current');
      expect(text).not.toContain(`"${id}"`);
    }
    // The pin is not empty by accident: the list itself names every one of them.
    const listed = new Set(rs.declarationList?.kinds.flatMap((k) => k.hints.map((h) => h.id)));
    for (const id of NOT_CURRENT_HINTS) expect(listed.has(id)).toBe(true);
  });

  it('a rule set without the list yields no section and one notice', () => {
    const { declarationList: _, ...bare } = rs;
    expect(sectionFor(false, bare)).toEqual({ section: [], notices: [NO_LIST_NOTICE] });
    expect(NO_LIST_NOTICE).toBe('this rule set holds no declaration files list, so no declaration file was looked for');
  });
});

describe('findDeclarationFiles on its own trees', () => {
  it('names a file\'s readers only when the engine is handed it', () => {
    const root = tree({ 'app/AndroidManifest.xml': '<manifest/>' });
    const launcher = rs.rules.filter((r) => r.id === 'lexcode.mobile.android-manifest-launcher');
    const files = (handed: string[]): unknown =>
      findDeclarationFiles(root, ['app/AndroidManifest.xml'], launcher, rs, new Set(handed)).section.flatMap((k) => k.files);
    expect(files(['app/AndroidManifest.xml'])).toEqual([{ path: 'app/AndroidManifest.xml', read_by: ['lexcode.mobile.android-manifest-launcher'] }]);
    expect(files([])).toEqual([{ path: 'app/AndroidManifest.xml', read_by: [], note: NOT_READ }]);
  });

  it('lists a file that is two kinds under each, and leaves out a file it cannot open', () => {
    const root = tree({ 'manifest.json': '{"manifest_version": 3, "oauth_config": {}}' });
    const { section } = findDeclarationFiles(root, ['manifest.json', 'gone/manifest.json'], [], rs, new Set());
    expect(section.map((k) => k.kind)).toEqual(['browser_extension_manifest', 'slack_app_manifest']);
    expect(section.map((k) => k.files)).toEqual([
      [{ path: 'manifest.json', read_by: [], note: NOT_READ }],
      [{ path: 'manifest.json', read_by: [], note: NOT_READ }],
    ]);
  });

  it('sorts files by path and gives an empty list when nothing is found', () => {
    const root = tree({ 'b/PRIVACY.md': 'x', 'a/TERMS.md': 'y', 'src/app.py': 'print(1)' });
    const { section } = findDeclarationFiles(root, ['src/app.py', 'b/PRIVACY.md', 'a/TERMS.md'], [], rs, new Set());
    expect(section.map((k) => k.files.map((f) => f.path))).toEqual([['a/TERMS.md', 'b/PRIVACY.md']]);
    expect(findDeclarationFiles(root, ['src/app.py'], [], rs, new Set())).toEqual({ section: [], notices: [] });
  });

  it('names a rule that lists declaration_kinds only under those kinds, and one that does not under every kind of the file', () => {
    // A manifest.json that is a browser extension manifest and an LTI tool configuration at once.
    const root = tree({ 'manifest.json': '{"manifest_version": 3, "extensions": [{"privacy_level": "public"}]}' });
    const lti = rs.rules.find((r) => r.id === 'lexcode.personal.lti-privacy-level') as RuleMeta;
    expect(lti.declarationKinds).toEqual(['lti_tool_configuration']);
    const byKind = (rule: RuleMeta): Record<string, unknown> =>
      Object.fromEntries(
        findDeclarationFiles(root, ['manifest.json'], [rule], rs, new Set(['manifest.json'])).section.map((k) => [k.kind, k.files]),
      );
    expect(byKind(lti)).toEqual({
      browser_extension_manifest: [{ path: 'manifest.json', read_by: [], note: NOT_READ }],
      lti_tool_configuration: [{ path: 'manifest.json', read_by: ['lexcode.personal.lti-privacy-level'] }],
    });
    const { declarationKinds: _, ...unlisted } = lti;
    expect(byKind(unlisted)).toEqual({
      browser_extension_manifest: [{ path: 'manifest.json', read_by: ['lexcode.personal.lti-privacy-level'] }],
      lti_tool_configuration: [{ path: 'manifest.json', read_by: ['lexcode.personal.lti-privacy-level'] }],
    });
    // An empty list reads no declaration as one (a chat widget rule over every HTML page).
    expect(byKind({ ...lti, declarationKinds: [] })).toEqual({
      browser_extension_manifest: [{ path: 'manifest.json', read_by: [], note: NOT_READ }],
      lti_tool_configuration: [{ path: 'manifest.json', read_by: [], note: NOT_READ }],
    });
  });

  it('a bundled rule that reads every file of an extension, or a file name two kinds share, and can be handed another kind\'s file lists its declaration_kinds', () => {
    const kinds = rs.declarationList?.kinds ?? [];
    expect(kinds.length).toBeGreaterThan(0);
    const known = new Set(kinds.map((k) => k.kind));
    // One path per pattern, with each wildcard filled in: what a file of the kind is called.
    const samples = kinds.flatMap((k) => k.patterns.map((p) => ({ kind: k.kind, last: p.split('/').pop() as string, path: p.replace(/^\*\*\//, '').replace(/\*\*\//g, '').replace(/\*/g, 'x') })));
    // A literal file name more than one kind's patterns give (manifest.json: a browser extension and a Slack app).
    const kindsOf = new Map<string, Set<string>>();
    for (const s of samples) if (!/[*?[\]{}]/.test(s.last)) kindsOf.set(s.last, (kindsOf.get(s.last) ?? new Set()).add(s.kind));
    const shared = [...kindsOf].filter(([, ks]) => ks.size > 1).map(([name]) => name);
    expect(shared).toEqual(['manifest.json']);
    const bare = /^(\*\*\/)?(\*\.[^*?/[\]{}]+)$/;
    const covered: string[] = [];
    const missing: string[] = [];
    for (const r of rs.rules) {
      for (const k of r.declarationKinds ?? []) expect(known.has(k), `${r.id} lists ${k}`).toBe(true);
      if ((r.include ?? []).length === 0) continue;
      const exts = (r.include ?? []).map((p) => bare.exec(p)?.[2]).filter((x): x is string => x !== undefined);
      const named = new Set(readersOf([r], samples.map((s) => s.path)).keys());
      // A kind whose own pattern is the rule's extension pattern (*.entitlements) is that rule's kind already;
      // a file name two kinds share is never one kind's alone.
      const others = samples.filter((s) => named.has(s.path) && ((exts.length > 0 && !exts.includes(s.last)) || shared.includes(s.last)));
      if (others.length === 0) continue;
      covered.push(r.id);
      if (r.declarationKinds === undefined) missing.push(`${r.id}: ${others.map((s) => `${s.kind} (${s.path})`).join(', ')}`);
    }
    expect(missing).toEqual([]);
    covered.sort();
    expect(covered).toEqual([
      'lexcode.chat.live-chat-script-tag',
      'lexcode.chat.slack-history-scopes',
      'lexcode.distribute.msbuild-desktop-installer',
      'lexcode.personal.lti-privacy-level',
      'lexcode.personal.slack-user-scopes',
      'lexcode.personal.webext-personal-data',
      'lexcode.personal.xcprivacy-linked-data',
      'lexcode.tracking.xcprivacy-tracking',
      'lexcode.tracking.xcprivacy-tracking-domains',
      'lexcode.train.cyclonedx-model-datasets',
    ]);
  });

  it('docs/what-it-reads.md names every pattern and literal of the list', () => {
    const doc = readFileSync(join(PACKAGE_RULES, '..', 'docs', 'what-it-reads.md'), 'utf8');
    for (const k of rs.declarationList?.kinds ?? []) {
      for (const p of k.patterns) expect(doc, k.kind).toContain(`\`${p}\``);
      if (k.contains !== undefined) expect(doc, k.kind).toContain(`\`${k.contains}\``);
    }
  });
});

describe('readersOf', () => {
  const rule = (id: string, over: Partial<RuleMeta>): RuleMeta => ({
    id,
    file: '/nowhere.yml',
    activity: 'ships_mobile_app',
    mentioned: 'performs',
    strength: 'evidence',
    definition: '',
    languages: ['xml'],
    message: '',
    replaces: [],
    ...over,
  });

  it('names the rules whose include admits the file, sorted, and never a rule without include', () => {
    const rules = [
      rule('z.launcher', { include: ['AndroidManifest.xml'] }),
      rule('a.launcher', { include: ['AndroidManifest.xml'] }),
      rule('every.xml', {}),
      rule('other.xml', { include: ['pom.xml'] }),
      rule('generic.manifest', { languages: ['generic'], include: ['AndroidManifest.xml'] }),
      rule('python.only', { languages: ['python'], include: ['AndroidManifest.xml'] }),
    ];
    const got = readersOf(rules, ['app/AndroidManifest.xml', 'pom.xml', 'x.xml']);
    expect(got.get('app/AndroidManifest.xml')).toEqual(['a.launcher', 'generic.manifest', 'z.launcher']);
    expect(got.get('pom.xml')).toEqual(['other.xml']);
    expect(got.has('x.xml')).toBe(false);
  });

  it('leaves a file out for a rule whose paths.exclude names one of its directories, and keeps it for one that does not', () => {
    const rules = [
      rule('excludes.tests', { include: ['AndroidManifest.xml'], exclude: ['**/androidTest/**'] }),
      rule('excludes.other', { include: ['AndroidManifest.xml'], exclude: ['**/src/test/**'] }),
    ];
    const got = readersOf(rules, ['app/src/androidTest/AndroidManifest.xml', 'app/src/main/AndroidManifest.xml', 'androidTest/AndroidManifest.xml']);
    expect(got.get('app/src/androidTest/AndroidManifest.xml')).toEqual(['excludes.other']);
    expect(got.get('androidTest/AndroidManifest.xml')).toEqual(['excludes.other']);
    expect(got.get('app/src/main/AndroidManifest.xml')).toEqual(['excludes.other', 'excludes.tests']);
  });
});
