import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findDeclarationFiles, NO_LIST_NOTICE } from '../../src/declaration-files/find.js';
import { patternFor } from '../../src/declaration-files/match.js';
import { enginePlan, largePrefilteredFiles, PREFILTER_REACH_BYTES, readersOf } from '../../src/record/build.js';
import { readAppScope, summaryLine } from '../../src/commands/scan.js';
import { loadRuleSet } from '../../src/rules/load.js';
import { listFiles } from '../../src/scope/files.js';
import type { EvidenceRecord, RuleMeta, RuleSet } from '../../src/types.js';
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

  it('keeps a file it cannot open under the kinds its path alone decides, and leaves it out of those that need its head', () => {
    // openapi.json is an OpenAPI description by its path; as a *.json it is an LTI tool configuration only
    // when its head holds "privacy_level", which an unopenable file cannot show.
    const root = tree({ 'present/openapi.json': '{"openapi": "3.1.0", "privacy_level": "public"}' });
    const { section } = findDeclarationFiles(root, ['gone/openapi.json', 'present/openapi.json'], [], rs, new Set());
    expect(Object.fromEntries(section.map((k) => [k.kind, k.files.map((f) => f.path)]))).toEqual({
      lti_tool_configuration: ['present/openapi.json'],
      openapi_description: ['gone/openapi.json', 'present/openapi.json'],
    });
  });

  it('names a browser extension manifest and a Slack app manifest each only by its own kind\'s rules', () => {
    const root = tree({
      'ext/manifest.json': '{"manifest_version": 3, "name": "x", "permissions": ["history"]}',
      'slack/manifest.json': '{"display_information": {"name": "x"}, "oauth_config": {"scopes": {"user": ["users:read.email"]}}}',
    });
    const files = ['ext/manifest.json', 'slack/manifest.json'];
    const plan = enginePlan(rs.rules, files);
    const { section } = findDeclarationFiles(root, files, plan.rules, rs, new Set(plan.targets));
    const byKind = Object.fromEntries(section.map((k) => [k.kind, k.files]));
    expect(Object.keys(byKind)).toEqual(['browser_extension_manifest', 'slack_app_manifest']);
    expect(byKind['browser_extension_manifest']).toEqual([{ path: 'ext/manifest.json', read_by: ['lexcode.personal.webext-personal-data'] }]);
    expect(byKind['slack_app_manifest']).toEqual([
      { path: 'slack/manifest.json', read_by: ['lexcode.chat.slack-history-scopes', 'lexcode.personal.slack-user-scopes'] },
    ]);
  });

  it('names the bundled workflow rules for a YAML declaration file under .github/workflows/ only, and notes one elsewhere as not read (#15374)', () => {
    const root = tree({
      'openapi.yaml': 'openapi: 3.1.0\n',
      'publiccode.yml': 'publiccodeYmlVersion: "0.4"\n',
      'sbom/app.spdx.yaml': 'spdxVersion: SPDX-2.3\n',
      '.github/workflows/openapi.yaml': 'openapi: 3.1.0\n',
    });
    const files = ['openapi.yaml', 'publiccode.yml', 'sbom/app.spdx.yaml', '.github/workflows/openapi.yaml'];
    const plan = enginePlan(rs.rules, files);
    const { section } = findDeclarationFiles(root, files, plan.rules, rs, new Set(plan.targets));
    const byPath = Object.fromEntries(section.flatMap((k) => k.files.map((f) => [f.path, f])));
    for (const p of ['openapi.yaml', 'publiccode.yml', 'sbom/app.spdx.yaml']) expect(byPath[p], p).toEqual({ path: p, read_by: [], note: NOT_READ });
    expect(byPath['.github/workflows/openapi.yaml']).toEqual({
      path: '.github/workflows/openapi.yaml',
      read_by: [
        'lexcode.distribute.workflow-docker-push',
        'lexcode.distribute.workflow-publish-npm',
        'lexcode.distribute.workflow-publish-python',
        'lexcode.distribute.workflow-release-other',
      ],
    });
  });

  it('counts a file that is two kinds once in the summary line, read when any kind\'s rule reads it', () => {
    const line = (files: [string, string, string[]][]): string => {
      const declaration_files = ['browser_extension_manifest', 'slack_app_manifest'].map((kind) => ({
        kind,
        files: files.filter(([k]) => k === kind).map(([, path, read_by]) => ({ path, read_by })),
      }));
      return summaryLine({ activities: [], signals: [], scope: { files: 2 }, declaration_files } as unknown as EvidenceRecord, undefined);
    };
    expect(line([['browser_extension_manifest', 'manifest.json', []], ['slack_app_manifest', 'manifest.json', []]])).toMatch(/; 1 declaration file, 1 not read by LexCode\n$/);
    expect(line([['browser_extension_manifest', 'manifest.json', ['r']], ['slack_app_manifest', 'manifest.json', []]])).toMatch(/; 1 declaration file, 0 not read by LexCode\n$/);
    expect(line([['browser_extension_manifest', 'a/manifest.json', []], ['slack_app_manifest', 'b/manifest.json', ['r']]])).toMatch(/; 2 declaration files, 1 not read by LexCode\n$/);
  });

  it('the bundled rules count a .json over 1,000,000 bytes in the large-file notice (the LTI rule\'s whole-file check)', () => {
    const lti = rs.rules.find((r) => r.id === 'lexcode.personal.lti-privacy-level') as RuleMeta;
    expect(lti.wholeFilePrefilter).toBe(true);
    const files = ['tool.json', 'small.json'];
    const sizes: Record<string, number> = { 'tool.json': 2 * 1024 * 1024, 'small.json': PREFILTER_REACH_BYTES };
    const plan = enginePlan(rs.rules, files);
    const large = largePrefilteredFiles(plan.rules, plan.targets, (f) => sizes[f] ?? 0);
    expect(large.reduce((n, l) => n + l.files, 0)).toBe(1);
    expect(large.map((l) => l.language)).toEqual(['JSON']);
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
    // One path per pattern, with each wildcard filled in: what a file of the kind is called. A pattern whose
    // file name ends in a wildcard (system_prompt*) also gets one path per extension another kind's
    // pattern ends in (system_prompt.json), since such a file is that kind's too.
    const fill = (p: string): string => p.replace(/^\*\*\//, '').replace(/\*\*\//g, '').replace(/\*/g, 'x');
    const lastOf = (p: string): string => p.split('/').pop() as string;
    const extsOfKinds = [...new Set(kinds.flatMap((k) => k.patterns.map((p) => /\.[A-Za-z0-9]+$/.exec(lastOf(p))?.[0]).filter((x): x is string => x !== undefined)))];
    const samples = kinds.flatMap((k) =>
      k.patterns.flatMap((p) => [
        { kind: k.kind, last: lastOf(p), path: fill(p) },
        ...(lastOf(p).endsWith('*') ? extsOfKinds.map((e) => ({ kind: k.kind, last: lastOf(p), path: fill(p) + e })) : []),
      ]),
    );
    // Every kind a sample path is, by the list's own matchers: x.spdx.json is an SPDX document and, by
    // its name, an LTI tool configuration (**/*.json) too.
    const kindsAt = (path: string): Set<string> => new Set(kinds.filter((k) => k.patterns.some((p) => patternFor(p).test(path))).map((k) => k.kind));
    expect(kindsAt('x.spdx.json')).toEqual(new Set(['spdx_document', 'lti_tool_configuration']));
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
      // A sample the rule can be handed is another kind's when: the rule reads a whole extension and the
      // sample's kind is not that extension's own (a kind whose pattern is the rule's *.entitlements is
      // the rule's kind already, and is skipped for that reason alone), or the sample's path is more than
      // one kind by the list's matchers (manifest.json; x.spdx.json, also **/*.json).
      const others = samples.filter((s) => named.has(s.path) && ((exts.length > 0 && !exts.includes(s.last)) || kindsAt(s.path).size > 1));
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
      'lexcode.identity.entitlements-identity-presentment',
      'lexcode.mobile.expo-config-json',
      'lexcode.personal.alexa-profile-permission',
      'lexcode.personal.alexa-uses-personal-info',
      'lexcode.personal.apps-script-scopes',
      'lexcode.personal.entitlements-healthkit',
      'lexcode.personal.entitlements-sign-in',
      'lexcode.personal.fastlane-privacy-linked',
      'lexcode.personal.lti-privacy-level',
      'lexcode.personal.slack-user-scopes',
      'lexcode.personal.spdx-sensitive-personal-info',
      'lexcode.personal.webext-personal-data',
      'lexcode.personal.xcprivacy-linked-data',
      'lexcode.tracking.fastlane-privacy-tracking',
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

  it('applies a two-segment exclude run (**/src/test/**) to a path under it, and not to a path that only shares a name', () => {
    const rules = [rule('excludes.src-test', { include: ['AndroidManifest.xml'], exclude: ['**/src/test/**'] })];
    const got = readersOf(rules, ['app/src/test/AndroidManifest.xml', 'src/test/AndroidManifest.xml', 'app/test/AndroidManifest.xml', 'app/src/testing/AndroidManifest.xml']);
    expect(got.get('app/src/test/AndroidManifest.xml')).toBeUndefined();
    expect(got.get('src/test/AndroidManifest.xml')).toBeUndefined();
    expect(got.get('app/test/AndroidManifest.xml')).toEqual(['excludes.src-test']);
    expect(got.get('app/src/testing/AndroidManifest.xml')).toEqual(['excludes.src-test']);
  });

  it('names a rule whose include has a literal directory part only for a file under that directory run, compared exact-case (#15374)', () => {
    // The engine (opengrep 1.33.1, measured 2026-12-14) hands `.github/workflows/*.yml` the file under
    // .github/workflows/ at any depth, and not one under .GitHub/Workflows/ or only under workflows/.
    const rules = [rule('workflow', { languages: ['yaml'], include: ['.github/workflows/*.yml', '**/.github/workflows/*.yaml'] })];
    const got = readersOf(rules, [
      'openapi.yaml',
      'api/publiccode.yml',
      'workflows/a.yml',
      '.github/a.yml',
      '.GitHub/Workflows/a.yml',
      '.github/workflows/release.yml',
      'sub/.github/workflows/x.yaml',
    ]);
    expect([...got.keys()].sort()).toEqual(['.github/workflows/release.yml', 'sub/.github/workflows/x.yaml']);
  });

  it('tests each include pattern on its own: a file the bare-name pattern does not take is not named for the directory pattern\'s file name (#15374)', () => {
    const rules = [rule('woodpecker', { languages: ['yaml'], include: ['**/.drone.yml', '.woodpecker/*.yml'] })];
    const got = readersOf(rules, ['openapi.yml', '.drone.yml', 'ci/.drone.yml', '.woodpecker/build.yml', 'x/.woodpecker/build.yml', 'docs/.drone.yml/a.yml']);
    expect([...got.keys()].sort()).toEqual(['.drone.yml', '.woodpecker/build.yml', 'ci/.drone.yml', 'docs/.drone.yml/a.yml', 'x/.woodpecker/build.yml']);
  });

  it('tests an include\'s directory runs against the path the engine is handed, under its root link (scan-root/openapi.yaml takes openapi.yaml) (#15374)', () => {
    // The engine is handed `scan-root/<path>` (ROOT_LINK), and `scan-root/*.yml` takes a root-level file
    // (opengrep 1.33.1, measured 2026-12-14).
    const rules = [
      rule('root.link', { languages: ['yaml'], include: ['scan-root/openapi.yaml'] }),
      rule('root.link.docs', { languages: ['yaml'], include: ['scan-root/docs/*.yml'] }),
    ];
    const got = readersOf(rules, ['openapi.yaml', 'docs/a.yml', 'x/docs/a.yml', 'a.yml']);
    expect(got.get('openapi.yaml')).toEqual(['root.link']);
    expect(got.get('docs/a.yml')).toEqual(['root.link.docs']);
    expect(got.has('x/docs/a.yml')).toBe(false);
    expect(got.has('a.yml')).toBe(false);
  });

  it('keeps an include with no literal directory part as before: named for a file of its name anywhere (#15374)', () => {
    const rules = [
      rule('bare', { languages: ['yaml'], include: ['*.yml'] }),
      rule('globbed.dir', { languages: ['yaml'], include: ['**/*/*.yml'] }),
    ];
    const got = readersOf(rules, ['publiccode.yml', 'a/b/publiccode.yml']);
    expect(got.get('publiccode.yml')).toEqual(['bare', 'globbed.dir']);
    expect(got.get('a/b/publiccode.yml')).toEqual(['bare', 'globbed.dir']);
  });

  it('leaves a non-literal exclude (**/packages/*.[0-9]*/**) unapplied, so its rule stays named: an upper bound', () => {
    const rules = [rule('excludes.glob', { include: ['AndroidManifest.xml'], exclude: ['**/packages/*.[0-9]*/**'] })];
    const got = readersOf(rules, ['packages/lib.2/AndroidManifest.xml']);
    expect(got.get('packages/lib.2/AndroidManifest.xml')).toEqual(['excludes.glob']);
  });
});
