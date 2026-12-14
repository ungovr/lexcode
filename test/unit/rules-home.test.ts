import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledRulesDir, loadRuleSet } from '../../src/rules/load.js';
import { tree } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const PACKAGE_RULES = resolve(here, '..', '..', 'rules');
const RULES_HOME = resolve(here, '..', 'repos', 'rules-home');

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('LEXCODE_RULES_HOME', () => {
  it("is the package's rules/ directory when unset or empty", () => {
    vi.stubEnv('LEXCODE_RULES_HOME', '');
    expect(bundledRulesDir()).toBe(PACKAGE_RULES);
    vi.unstubAllEnvs();
    delete process.env.LEXCODE_RULES_HOME;
    expect(bundledRulesDir()).toBe(PACKAGE_RULES);
  });

  it('replaces the rules directory when set', () => {
    vi.stubEnv('LEXCODE_RULES_HOME', RULES_HOME);
    expect(bundledRulesDir()).toBe(RULES_HOME);
    const rs = loadRuleSet();
    expect(rs.rules).toEqual([]);
    expect(rs.components).toEqual([]);
    expect(rs.registry.has('crawls_web')).toBe(true);
    expect(rs.classes.get('crawls_web')).toBe('evidence');
  });

  it('resolves a relative path against the working directory', () => {
    vi.stubEnv('LEXCODE_RULES_HOME', 'test/repos/rules-home');
    expect(bundledRulesDir()).toBe(resolve('test/repos/rules-home'));
  });

  it('takes a composer component map, and still refuses an ecosystem it does not know', () => {
    const copy = (f: string): string => readFileSync(resolve(RULES_HOME, f), 'utf8');
    const base = { 'classes.yml': copy('classes.yml'), 'registry.snapshot.json': copy('registry.snapshot.json'), 'ruleset.yml': copy('ruleset.yml') };
    const composer = [
      'ecosystem: composer',
      'entries:',
      '  - match: "twilio/sdk"',
      '    enables: [automated_outreach]',
      '    says: "A Twilio PHP library for communicating with the Twilio REST API and generating TwiML."',
      '    source: https://packagist.org/packages/twilio/sdk',
      '',
    ].join('\n');
    vi.stubEnv('LEXCODE_RULES_HOME', tree({ ...base, 'components/composer.yml': composer }));
    expect(loadRuleSet().components).toEqual([
      {
        ecosystem: 'composer',
        match: 'twilio/sdk',
        enables: ['automated_outreach'],
        says: 'A Twilio PHP library for communicating with the Twilio REST API and generating TwiML.',
        source: 'https://packagist.org/packages/twilio/sdk',
      },
    ]);
    vi.stubEnv('LEXCODE_RULES_HOME', tree({ ...base, 'components/hex.yml': composer.replace('ecosystem: composer', 'ecosystem: hex') }));
    expect(() => loadRuleSet()).toThrow(/ecosystem must be one of npm, pypi, golang, gem, maven, composer, nuget, cargo, swift, cocoapods, files/);
  });

  it('takes cargo, swift and cocoapods component maps, and loads without any of them', () => {
    const copy = (f: string): string => readFileSync(resolve(RULES_HOME, f), 'utf8');
    const base = { 'classes.yml': copy('classes.yml'), 'registry.snapshot.json': copy('registry.snapshot.json'), 'ruleset.yml': copy('ruleset.yml') };
    const map = (ecosystem: string, match: string): string =>
      [`ecosystem: ${ecosystem}`, 'entries:', `  - match: "${match}"`, '    enables: [automated_outreach]', '    says: "a"', '    source: https://example.org', ''].join('\n');
    vi.stubEnv('LEXCODE_RULES_HOME', tree(base));
    expect(loadRuleSet().components).toEqual([]);
    vi.stubEnv(
      'LEXCODE_RULES_HOME',
      tree({
        ...base,
        'components/cargo.yml': map('cargo', 'async-openai'),
        'components/swift.yml': map('swift', 'github.com/twilio/twilio-voice-ios'),
        'components/cocoapods.yml': map('cocoapods', 'Firebase/Messaging'),
      }),
    );
    expect(loadRuleSet().components.map((c) => [c.ecosystem, c.match])).toEqual([
      ['cargo', 'async-openai'],
      ['cocoapods', 'Firebase/Messaging'],
      ['swift', 'github.com/twilio/twilio-voice-ios'],
    ]);
  });

  it('takes a nuget component map', () => {
    const copy = (f: string): string => readFileSync(resolve(RULES_HOME, f), 'utf8');
    const base = { 'classes.yml': copy('classes.yml'), 'registry.snapshot.json': copy('registry.snapshot.json'), 'ruleset.yml': copy('ruleset.yml') };
    const nuget = [
      'ecosystem: nuget',
      'entries:',
      '  - match: "Twilio"',
      '    enables: [automated_outreach]',
      '    says: "The official Twilio C# helper library."',
      '    source: https://www.nuget.org/packages/Twilio',
      '',
    ].join('\n');
    vi.stubEnv('LEXCODE_RULES_HOME', tree({ ...base, 'components/nuget.yml': nuget }));
    expect(loadRuleSet().components).toEqual([
      { ecosystem: 'nuget', match: 'Twilio', enables: ['automated_outreach'], says: 'The official Twilio C# helper library.', source: 'https://www.nuget.org/packages/Twilio' },
    ]);
  });

  it('loads without a declaration files snapshot, and then has no declaration files list', () => {
    // A vendored rule set may predate the snapshot; the scan then still runs (#15301).
    vi.stubEnv('LEXCODE_RULES_HOME', RULES_HOME);
    expect(existsSync(resolve(RULES_HOME, 'declaration-files.snapshot.yml'))).toBe(false);
    expect(loadRuleSet().declarationList).toBeUndefined();
    vi.stubEnv('LEXCODE_RULES_HOME', '');
    expect(loadRuleSet().declarationList?.kinds.length).toBeGreaterThan(0);
  });

  it('is an error that names the missing file when the directory is not a rules home', () => {
    vi.stubEnv('LEXCODE_RULES_HOME', tree({ 'readme.txt': 'nothing here' }));
    expect(() => loadRuleSet()).toThrow(/ruleset\.yml/);
  });
});

describe('the test rules home', () => {
  // The end-to-end tests run against these copies so the growing rule set
  // cannot move their expectations; the copies must still say what the real
  // files say, or those tests would pass against a classification or a
  // registry lexcode no longer ships.
  it('holds the same classes, registry snapshot and rule-set pin as rules/', () => {
    for (const f of ['classes.yml', 'registry.snapshot.json', 'ruleset.yml']) {
      expect(readFileSync(resolve(RULES_HOME, f), 'utf8'), f).toBe(readFileSync(resolve(PACKAGE_RULES, f), 'utf8'));
    }
  });
});
