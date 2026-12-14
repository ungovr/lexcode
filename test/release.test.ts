import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMap, isSeq, parse, parseDocument } from 'yaml';
import { bundledRulesDir, loadRuleSet } from '../src/rules/load.js';
import { validateRuleFiles } from '../src/rules/validate.js';
import type { RuleMeta } from '../src/types.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));

// Words LexCode's own copy never uses (the em dash is checked apart, in every file whole).
const BANNED = [/\bhonest(ly|y)?\b/i, /complian(t|ce)/i];
const DECLARATION_SNAPSHOT = 'declaration-files.snapshot.yml';

/**
 * The declaration files snapshot without its entries' patterns and contains values: file names and
 * keys from outside (a COMPLIANCE.md glob, the privacyAndCompliance key), not LexCode's words. Every other
 * string, comments, names, hint ids, when-texts and cases included, stays under the copy rules.
 */
function declarationSnapshotCopy(text: string): string {
  const doc = parseDocument(text);
  const entries = doc.get('files');
  if (!isSeq(entries)) return text;
  for (const e of entries.items) {
    if (!isMap(e)) continue;
    e.delete('patterns');
    e.delete('contains');
  }
  return doc.toString();
}
const rulesDir = bundledRulesDir();

/** The snapshot's patterns and contains values: names from outside, which docs/what-it-reads.md quotes in its table. */
const LISTED_NAMES: Set<string> = (() => {
  const doc = parseDocument(readFileSync(join(rulesDir, DECLARATION_SNAPSHOT), 'utf8')).toJS() as { files: { patterns: string[]; contains?: string }[] };
  return new Set(doc.files.flatMap((f) => [...f.patterns, ...(f.contains !== undefined ? [f.contains] : [])]));
})();

/**
 * Outside schema key names a rule fixture may hold, exactly and case-sensitively: Amazon's Alexa skill manifest
 * keeps its privacy answers under privacyAndCompliance. A fixture reads like the file it stands for; the copy
 * rules guard LexCode's own wording, not another schema's keys. An Alexa rule's .yml (`alexa-*.yml`) may hold the
 * same key, which its pattern names. Every other occurrence of a banned stem stays checked, in those files too,
 * and the token stays banned in any other rule's .yml and everywhere else.
 */
const FIXTURE_SCHEMA_KEYS = ['privacyAndCompliance'];

/** The directory the copy rules walk for rules: this checkout's rules/, whatever LEXCODE_RULES_HOME says. */
const walkedRulesDir = join(root, 'rules');

/** Whether `path` lies inside `dir`, by a relative path that does not climb out (any separator, any drive). */
function within(dir: string, path: string): boolean {
  const rel = relative(dir, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/**
 * A JSON rule fixture under rules/ (`*.test.json`, `*.neg.test.json`), or an Alexa rule's .yml, less the exact
 * outside key names; other files whole.
 */
function ruleFixtureCopy(path: string, text: string): string {
  if (!within(walkedRulesDir, path)) return text;
  const name = basename(path);
  if (!name.endsWith('.test.json') && !/^alexa-[^/\\]*\.yml$/.test(name)) return text;
  let out = text;
  for (const k of FIXTURE_SCHEMA_KEYS) out = out.replace(new RegExp(`(?<![A-Za-z0-9_])${k}(?![A-Za-z0-9_])`, 'g'), '');
  return out;
}

/** docs/what-it-reads.md less the code spans that quote a listed pattern or literal exactly; every other word stays checked. */
function whatItReadsCopy(text: string): string {
  return text.replace(/`([^`\n]+)`/g, (span, inner: string) => (LISTED_NAMES.has(inner) ? '``' : span));
}

interface Snapshot {
  version: string;
  activities: { id: string }[];
  held: { id: string }[];
}
const snapshot = JSON.parse(readFileSync(join(rulesDir, 'registry.snapshot.json'), 'utf8')) as Snapshot;
const snapshotIds = [...snapshot.activities, ...snapshot.held].map((a) => a.id);

/** Evidence-class ids with no evidence-strength rule that satisfies `accept`. */
function evidenceIdsWithoutRule(accept: (r: RuleMeta) => boolean): string[] {
  const rs = loadRuleSet();
  const uncovered: string[] = [];
  for (const [id, cls] of rs.classes) {
    if (cls !== 'evidence') continue;
    if (!rs.rules.some((r) => r.activity === id && r.strength === 'evidence' && accept(r))) uncovered.push(id);
  }
  return uncovered;
}

/** Every `pattern-regex` string in a parsed rule file, however deep. */
function patternRegexes(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(patternRegexes);
  if (node === null || typeof node !== 'object') return [];
  return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
    k === 'pattern-regex' && typeof v === 'string' ? [v] : patternRegexes(v),
  );
}

/**
 * Why a whole-file lookahead pre-filter would lose matches in a large file, or null when it is fine or not one.
 *
 * Measured on opengrep 1.33.1: a whole-file lookahead stops matching, with no error recorded, after about a
 * million backtracking steps. A greedy `.*` counts them from the end of the file, so the one-literal form
 * `(?s)\A(?=.*LITERAL).*` keeps an only occurrence at the end of a 4.5 MB file but loses an only occurrence
 * near the top from about 1,050 KB. A lazy `.*?` counts them from the start, so it loses an occurrence at the
 * end from about 1,000 KB. An alternation tried at every step shortens the reach: under a lazy wildcard, one
 * before the lookahead's first literal lost an occurrence at the end at 940 KB (`.*?q?(?:A|B)`), and the
 * `[\s\S]*?(?:A|B|...)` shape the JVM rules first used lost matches from 120 KB. With the occurrence at
 * the end, a greedy alternation before the first literal and a second lookahead held to 4.5 MB; the guard
 * refuses them anyway, with an alternation at the lookahead's own level (`(?=.*A|.*B)`) and a top-level lazy
 * `.*?` or `[\s\S]*?`, because only the one-literal greedy form was measured from both ends. What it passes
 * still has the reach above; a scan notices each file over 1,000,000 bytes in a language with a whole-file
 * pre-filtered rule.
 */
function wholeFileLookaheadProblem(rx: string): string | null {
  const start = rx.search(/\\A\(\?=/);
  if (start === -1) return null;
  const lookaheads = rx.split('(?=').length - 1;
  if (lookaheads > 1) return 'second lookahead';
  // Walk the lookahead to its closing parenthesis, ignoring escapes and reading character classes whole. An
  // alternation at the lookahead's own level is always refused. One inside a group is refused only when it
  // comes before the lookahead's first literal (`(?=.*(A|B))`); after a leading literal
  // (`(?=.*Mechanize(?:\s|#)*\.new)`) the engine tries it only where the literal matched.
  const problems = new Set<string>();
  let depth = 1;
  let inClass = false;
  let classText = '';
  let seenLiteral = false;
  /** Whether the atom just read at the lookahead's own level matches any character (`.` or `[\s\S]`). */
  let lastWildcard = false;
  for (let i = start + '\\A(?='.length; i < rx.length; i++) {
    const ch = rx[i] as string;
    if (ch === '\\') {
      const next = rx[i + 1] ?? '';
      if (inClass) classText += ch + next;
      else if (depth === 1) {
        if (!/[sSwWdDbBAzZ]/.test(next)) seenLiteral = true;
        lastWildcard = false;
      }
      i++;
      continue;
    }
    if (inClass) {
      if (ch !== ']') classText += ch;
      else {
        inClass = false;
        if (depth === 1) lastWildcard = classText === '\\s\\S' || classText === '\\S\\s';
      }
      continue;
    }
    if (ch === '[') {
      inClass = true;
      classText = '';
    } else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) break;
      if (depth === 1) lastWildcard = false;
    } else if (ch === '|' && (depth === 1 || !seenLiteral)) problems.add('alternation');
    else if (depth !== 1) continue;
    else if (ch === '*' && rx[i + 1] === '?' && lastWildcard) {
      problems.add('lazy wildcard');
      i++;
    } else if (ch === '.') lastWildcard = true;
    else if (!'*+?{}^$'.includes(ch) && !/[\d,]/.test(ch)) {
      seenLiteral = true;
      lastWildcard = false;
    }
  }
  return problems.size > 0 ? [...problems].join(', ') : null;
}

describe('release: the rule set is complete and well formed', () => {
  it('every snapshot id has a class', () => {
    const classes = parse(readFileSync(join(rulesDir, 'classes.yml'), 'utf8')) as Record<string, string>;
    const keys = Object.keys(classes);
    expect(snapshotIds.filter((id) => !keys.includes(id))).toEqual([]);
    expect(keys.filter((k) => !snapshotIds.includes(k))).toEqual([]);
    for (const v of Object.values(classes)) {
      expect(['evidence', 'signal', 'declaration-only']).toContain(v);
    }
  });

  it('the ruleset pins the snapshot version', () => {
    const rs = loadRuleSet();
    expect(rs.registryVersion).toBe(snapshot.version);
  });

  it('every rule carries its metadata', () => {
    expect(validateRuleFiles(rulesDir, loadRuleSet()).filter((p) => !p.startsWith('[fixtures]'))).toEqual([]);
  });

  it('every rule has fixtures', () => {
    expect(validateRuleFiles(rulesDir, loadRuleSet()).filter((p) => p.startsWith('[fixtures]'))).toEqual([]);
  });

  // The publish gate (design 6.13): every evidence-class id has at least one
  // evidence-strength source rule, and the fixture tests above hold each rule
  // to a positive and a negative fixture. A component-map entry is not a rule
  // and does not count.
  it('evidence class is covered (the v1 publish gate)', () => {
    expect(evidenceIdsWithoutRule(() => true)).toEqual([]);
  });

  // The per-language gate (v1.1): Ruby joins the languages lexcode reads, so
  // every evidence-class id also has a Ruby rule at evidence strength. The next
  // language adds one line like this.
  it('every evidence-class id has a Ruby rule', () => {
    expect(evidenceIdsWithoutRule((r) => r.languages.includes('ruby'))).toEqual([]);
  });

  // Java and Kotlin (v1.2, Decision 14). The one Java exemption is
  // distributes_software_product, whose JVM evidence lives in build files: it
  // is met by a maven- or gradle- rule instead of a Java source rule. Kotlin has
  // no exemption (the gradle-kts- rules read as Kotlin).
  it('every evidence-class id has a Java rule', () => {
    const buildFileRule = (r: RuleMeta): boolean => /^(?:maven|gradle)-/.test(basename(r.file));
    expect(
      evidenceIdsWithoutRule(
        (r) => r.languages.includes('java') || (r.activity === 'distributes_software_product' && buildFileRule(r)),
      ),
    ).toEqual([]);
  });

  it('every evidence-class id has a Kotlin rule', () => {
    expect(evidenceIdsWithoutRule((r) => r.languages.includes('kotlin'))).toEqual([]);
  });

  // PHP (v1.3, Decision 10). The one PHP exemption is
  // distributes_software_product, whose package evidence lives in composer.json
  // as Java's lives in its build files: it may be met by a composer- rule (read
  // as JSON) instead of a PHP source rule. No other exemption was ruled.
  it('every evidence-class id has a PHP rule', () => {
    const composerRule = (r: RuleMeta): boolean => /^composer-/.test(basename(r.file));
    expect(
      evidenceIdsWithoutRule(
        (r) => r.languages.includes('php') || (r.activity === 'distributes_software_product' && composerRule(r)),
      ),
    ).toEqual([]);
  });

  // C# (v1.4, Decision 11). Decision 11 allowed one exemption,
  // distributes_software_product, met by an msbuild- rule over the project
  // files. It is no longer used: cs-desktop-updater meets that id from C#, so
  // the gate takes only rules whose languages include csharp (#13229). No
  // exemption stands; a new one must be argued and ruled first.
  it('every evidence-class id has a C# rule', () => {
    expect(evidenceIdsWithoutRule((r) => r.languages.includes('csharp'))).toEqual([]);
  });

  // Swift (v1.5, Decision 16). Only a rule whose languages include swift counts:
  // the Apple configuration rules (ios-, xcode- and entitlements- rules over
  // Info.plist, project.pbxproj and .entitlements, read as xml or generic text)
  // are additional evidence, not Swift. No exemption was ruled.
  it('every evidence-class id has a Swift rule', () => {
    expect(evidenceIdsWithoutRule((r) => r.languages.includes('swift'))).toEqual([]);
  });

  // Rust (v1.5, Decision 16). The one Rust exemption is
  // distributes_software_product, whose package evidence lives in Cargo.toml
  // (`[package]` metadata, `publish`, a release packaging section) as Java's
  // lives in its build files: it may be met by a cargo- rule instead of a Rust
  // source rule (rs-self-updater meets it from Rust as well). No other
  // exemption was ruled.
  it('every evidence-class id has a Rust rule', () => {
    const cargoRule = (r: RuleMeta): boolean => /^cargo-/.test(basename(r.file));
    expect(
      evidenceIdsWithoutRule(
        (r) => r.languages.includes('rust') || (r.activity === 'distributes_software_product' && cargoRule(r)),
      ),
    ).toEqual([]);
  });

  // Every whole-file Swift `import` or Rust `use` guard opens with one line-anchored, BOM-tolerant shape
  // (CONTRIBUTING.md, Swift and Rust pattern notes; v1.5 Task 8a, #13303): an import named only in a comment, or
  // on the first line of a file saved with a byte-order mark, then guards nothing it should not, or everything it
  // should. What follows the keyword (the module or crate, and an item a `use` must name) is the rule's own.
  it('every Swift import guard and Rust use guard opens with the one canonical shape', () => {
    const opening = {
      swift: String.raw`(?ms)\A(?=.*^\x{FEFF}?[ \t]*(?:@\w+(?:\([^)]*\))?\s+)*import\s+(?:(?:class|struct|enum|protocol|func|var|let|typealias)\s+)?`,
      rust: String.raw`(?ms)\A(?=.*^\x{FEFF}?[ \t]*(?:pub(?:\([^)]*\))?\s+)?use\s+`,
    };
    // An import or use line is what a regex reads when it names the keyword, in any case (`(?i)IMPORT\s+`), with
    // anything after it that does not make it another word (`importFile`, `user`) on every path the regex can take.
    // What follows must be a letter, digit or `_` (or `\w`, `\d`, or a class of only those) that is not optional
    // (`import\w*\s+`, `import_?\s+` and `import\d{0,2}\s+` are import lines), or a group, not optional, every one
    // of whose alternatives begins so (`import(?:ance|er)` is a word; `import(?:s|\s+)`, `import(?:ance|\s)` and
    // `import(?:s)?\s+` are not). Anything else is an import or use line: white space written any way (`\s`, `\h`,
    // `\x20`, `\p{Zs}`, `[\s]`, `[^\S\n]`, `[[:space:]]`, a literal space), a boundary (`\b\s*`), a lookaround
    // (`(?=\s)`), a dot, an alternation, the regex's end. This is fail-closed: a way of writing white space no one
    // listed is refused too (#13303). Groups are read through (`import(?:\s+)`, `import(?<sp>\s+)`,
    // `import(?i:\s+)`), lookarounds are not. The keyword may follow a regex escape (`\bimport`, `\nuse`), not an
    // escaped backslash (`\\use`).
    const groupOpen = /\((?:\?:|\?<\w+>|\?P<\w+>|\?[a-zA-Z-]+:)?(?!\?)/y;
    const wordAtom = /[A-Za-z0-9_]|\\[wd]|\[(?:[A-Za-z0-9_-]|\\[wd])+\]/y;
    const optionalAt = (rx: string, j: number): boolean => rx[j] === '*' || rx[j] === '?' || /^\{(?:0*[,}]|,)/.test(rx.slice(j, j + 3));
    /** Offset of the `]` that closes the class whose `[` is at `open`, a leading `]` or `^]` being a member. */
    const classEnd = (rx: string, open: number): number => {
      let j = open + (rx[open + 1] === '^' ? 2 : 1);
      if (rx[j] === ']') j++;
      while (j < rx.length && rx[j] !== ']') j += rx[j] === '\\' ? 2 : 1;
      return j;
    };
    /**
     * The offset of the `)` that closes the group whose `(` is at `open` (-1 when none does), and where each of its
     * alternatives starts, past escapes and classes.
     */
    const groupParts = (rx: string, open: number, first: number): { close: number; starts: number[] } => {
      const starts = [first];
      let depth = 0;
      for (let j = open + 1; j < rx.length; j++) {
        const ch = rx[j];
        if (ch === '\\') j++;
        else if (ch === '[') j = classEnd(rx, j);
        else if (ch === '(') depth++;
        else if (ch === ')' && depth-- === 0) return { close: j, starts };
        else if (ch === '|' && depth === 0) starts.push(j + 1);
      }
      return { close: -1, starts };
    };
    /** Whether every path the regex can take from `i` must first match a word character. */
    const mustWord = (rx: string, i: number): boolean => {
      groupOpen.lastIndex = i;
      const g = groupOpen.exec(rx);
      if (g !== null) {
        const { close, starts } = groupParts(rx, i, i + g[0].length);
        if (close === -1 || optionalAt(rx, close + 1)) return false;
        return starts.every((a) => mustWord(rx, a));
      }
      wordAtom.lastIndex = i;
      return wordAtom.test(rx) && !optionalAt(rx, wordAtom.lastIndex);
    };
    const keywordAt = (word: string, rx: string): number[] => {
      const at: number[] = [];
      for (const m of rx.matchAll(new RegExp(String.raw`(?:(?<![\w$\\])|(?<=(?<!\\)\\[A-Za-z]))${word}`, 'gi'))) {
        if (!mustWord(rx, m.index + word.length)) at.push(m.index);
      }
      return at;
    };
    const keyword = { swift: 'import', rust: 'use' };
    // By the rule's languages, so a Swift or Rust rule in a file of another name is held to the shape too, and by
    // the file name for a regex outside a rule (#13303).
    // Every import or use line the regex reads is one in the canonical form: the opening's own, or a further
    // lookahead written the same way.
    const offShape = (lang: 'swift' | 'rust', rx: string): boolean => {
      const hits = keywordAt(keyword[lang], rx);
      if (hits.length === 0) return false;
      if (!rx.startsWith(opening[lang]) || !rx.endsWith(').*')) return true;
      const lookahead = opening[lang].slice(String.raw`(?ms)\A`.length);
      const at = keywordAt(keyword[lang], lookahead)[0] as number;
      return hits.some((h) => rx.slice(h - at, h - at + lookahead.length) !== lookahead);
    };
    // A deliberately off-shape copy of each is refused: no BOM, no line anchor, a lazy tail, and a guard with no
    // whole-file lookahead at all (#13303: before, only a regex holding `\A(?=` was checked).
    expect(offShape('swift', String.raw`(?ms)\A(?=.*^[ \t]*(?:@\w+(?:\([^)]*\))?\s+)*import\s+(?:(?:class|struct|enum|protocol|func|var|let|typealias)\s+)?Firebase\b).*`)).toBe(true);
    expect(offShape('rust', String.raw`(?s)\A(?=.*use\s+rig\b).*`)).toBe(true);
    expect(offShape('rust', `${opening.rust}rig\\b).*?`)).toBe(true);
    expect(offShape('swift', String.raw`(?m)^import\s+Firebase\b`)).toBe(true);
    expect(offShape('swift', String.raw`import[ \t]+FirebaseAuth`)).toBe(true);
    expect(offShape('rust', String.raw`(?m)^\s*use\s+async_openai\b`)).toBe(true);
    expect(offShape('swift', `${opening.swift}Firebase\\b).*`)).toBe(false);
    expect(offShape('rust', `${opening.rust}ring::[^;]*\\bLessSafeKey\\b).*`)).toBe(false);
    // The keyword after a regex escape, and white space written any other way, is still an import or use line.
    for (const rx of [
      String.raw`(?s)\A(?=.*\bimport\s+Firebase\b).*`,
      String.raw`(?s)\A(?=.*\nimport\s+Firebase\b).*`,
      String.raw`import[\s]+Firebase`,
      String.raw`import\h+Firebase`,
      String.raw`import(?:\s+)Firebase`,
      String.raw`import(?<sp>\s+)Firebase`,
      String.raw`import[[:space:]]+Firebase`,
      String.raw`import\x{20}Firebase`,
      String.raw`import\p{Zs}+Firebase`,
      'import +Firebase',
      // And any other way a regex writes what follows the keyword, short of a letter, digit or `_` that makes it
      // another word: a negated class, a lookahead, a boundary, an inline-flag group, a class that holds a property.
      String.raw`import[^\S\n]+Firebase`,
      String.raw`import(?=\s)Firebase`,
      String.raw`import\b\s*Firebase`,
      String.raw`import(?i:\s+)Firebase`,
      String.raw`import[\p{Zs}]+Firebase`,
      String.raw`import.Firebase`,
      String.raw`import\W+Firebase`,
      String.raw`(?:import|export)\s+Firebase`,
      String.raw`\bimport$`,
      // An optional word character, or a group one of whose alternatives does not begin with one, leaves a path
      // that reads an import line; so does the keyword in another case under `(?i)` (#13303, re-review 2).
      String.raw`import\w*\s+Firebase`,
      String.raw`import\w?\s+Firebase`,
      String.raw`import[A-Za-z]*\s+Firebase`,
      String.raw`import\d*\s+Firebase`,
      String.raw`import_?\s+Firebase`,
      String.raw`import\d{0,2}\s+Firebase`,
      String.raw`import(?:s)?\s+Firebase`,
      String.raw`import(?:s|\s+)Firebase`,
      String.raw`import(x|\s+)Firebase`,
      String.raw`import(?:ance|\s)Firebase`,
      String.raw`import(?:s|(?:\s+))Firebase`,
      String.raw`(?i)IMPORT\s+Firebase`,
      String.raw`(?i)\bImport\s+Firebase`,
    ]) expect(offShape('swift', rx), rx).toBe(true);
    for (const rx of [
      String.raw`(?s)\A(?=.*\buse\s+rig\b).*`,
      String.raw`use[\s]+rig`,
      String.raw`use\h+rig`,
      String.raw`use(?:\s+)rig`,
      String.raw`(?m)^\s*use[ \t]+rig`,
      String.raw`use[^\S\n]+rig`,
      String.raw`use(?=\s)`,
      String.raw`use\b\s*rig`,
      String.raw`use(?i:\s+)rig`,
      String.raw`use[\p{Zs}]+rig`,
      String.raw`use\w*\s+rig`,
      String.raw`use(?:s|\s+)rig`,
      String.raw`(?i)USE\s+rig`,
    ]) {
      expect(offShape('rust', rx), rx).toBe(true);
    }
    // A canonical guard with a second, off-shape lookahead beside it is refused too.
    expect(offShape('swift', `${opening.swift}Firebase\\b)(?=.*\\bimport\\s+FirebaseAuth\\b).*`)).toBe(true);
    expect(offShape('rust', `${opening.rust}rig\\b)(?=.*use\\s+tokio\\b).*`)).toBe(true);
    // Content guards that name a word, not an import or use line, are the rule's own.
    expect(offShape('swift', String.raw`\bimportance\s+`)).toBe(false);
    expect(offShape('rust', String.raw`\\use\s+`)).toBe(false); // an escaped backslash, then the word
    expect(offShape('swift', String.raw`\bimportDocument\(`)).toBe(false);
    expect(offShape('rust', String.raw`(?s)\A(?=.*\buser_agent\b).*`)).toBe(false);
    expect(offShape('swift', String.raw`\bimport(?:ance|er)\b`)).toBe(false);
    expect(offShape('swift', String.raw`\bimport[A-Z]\w*\(`)).toBe(false);
    expect(offShape('rust', String.raw`\buse\d`)).toBe(false);
    expect(offShape('swift', String.raw`\bimport(?:ance|(?:er|ed))\b`)).toBe(false);
    expect(offShape('swift', String.raw`\bimport\w+\(`)).toBe(false);
    expect(offShape('swift', String.raw`\bImportant\b`)).toBe(false);
    expect(offShape('rust', String.raw`(?i)\buser[_-]?agent\b`)).toBe(false);
    const bad: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) {
          walk(p);
          continue;
        }
        if (!/\.ya?ml$/.test(e)) continue;
        const doc = parse(readFileSync(p, 'utf8')) as { rules?: { languages?: unknown }[] } | null;
        for (const rule of Array.isArray(doc?.rules) ? doc.rules : []) {
          const langs = Array.isArray(rule.languages) ? rule.languages.map((l) => String(l).toLowerCase()) : [];
          const checked = new Set<'swift' | 'rust'>();
          if (langs.includes('swift') || e.startsWith('swift-')) checked.add('swift');
          if (langs.includes('rust') || e.startsWith('rs-')) checked.add('rust');
          for (const rx of patternRegexes(rule)) for (const lang of checked) if (offShape(lang, rx)) bad.push(`${e}: ${rx}`);
        }
      }
    };
    walk(rulesDir);
    expect(bad).toEqual([]);
  });

  // The engine's `paths` excludes are unanchored globs, so `**/samples/**`
  // also drops a JVM package path (com/google/samples/apps/..., org/springframework/
  // samples/petclinic, every com/example package). A Java or Kotlin source rule
  // therefore carries none of them; build-file and config rules name real
  // directories and keep theirs.
  it('no Java or Kotlin source rule excludes a sample, example or demo path', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (/^(java|kt)-.*\.yml$/.test(e) && !/\.test\.yml$/.test(e)) {
          const doc = parse(readFileSync(p, 'utf8')) as { rules?: { id: string; paths?: { exclude?: string[] } }[] };
          for (const rule of doc.rules ?? []) {
            for (const glob of rule.paths?.exclude ?? []) {
              if (/\/(samples?|examples?|demos?)\//.test(glob)) hits.push(`${rule.id}: ${glob}`);
            }
          }
        }
      }
    };
    walk(rulesDir);
    expect(hits).toEqual([]);
  });

  // Build-file and config rules name real directories, so they keep these
  // excludes, but a singular without its plural (or the reverse) is a slip: the
  // gradle-kts- rules once had `sample` and not `samples`.
  it('a rule that excludes a sample, example or demo directory excludes the plural and the singular alike', () => {
    const hits: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (e.endsWith('.yml') && !e.endsWith('.test.yml') && !/^(java|kt)-/.test(e)) {
          const doc = parse(readFileSync(p, 'utf8')) as { rules?: { id: string; paths?: { exclude?: string[] } }[] };
          for (const rule of doc?.rules ?? []) {
            const ex = new Set(rule.paths?.exclude ?? []);
            for (const word of ['sample', 'example', 'demo']) {
              if (ex.has(`**/${word}/**`) !== ex.has(`**/${word}s/**`)) hits.push(`${rule.id}: ${word}/${word}s`);
            }
          }
        }
      }
    };
    walk(rulesDir);
    expect(hits).toEqual([]);
  });

  // A whole-file pre-filter is a `pattern-regex` of the form (?s)\A(?=.*LITERAL).* whose range is the whole
  // file, so the engine can skip a file without LITERAL. Every such lookahead stops matching after about a
  // million backtracking steps on opengrep 1.33.1, with no error recorded (see wholeFileLookaheadProblem for
  // the measurements): the greedy one-literal form loses an only occurrence near the top of a file from about
  // 1,050 KB, a lazy `.*?` loses one at the end from about 1,000 KB, and an alternation before the first literal
  // shortens the reach (the JVM rules' first shape, `[\s\S]*?(?:A|B|...)`, lost matches from 120 KB). The safe
  // form is one greedy literal per pattern-regex, joined with a `pattern-either` for "any of these".
  it('no whole-file pre-filter lookahead holds an alternation, a second lookahead or a lazy wildcard', () => {
    const bad: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (e.endsWith('.yml') && !e.endsWith('.test.yml')) {
          const doc = parse(readFileSync(p, 'utf8')) as unknown;
          for (const rx of patternRegexes(doc)) {
            const why = wholeFileLookaheadProblem(rx);
            if (why) bad.push(`${e}: ${why}: ${rx}`);
          }
        }
      }
    };
    walk(rulesDir);
    expect(bad).toEqual([]);
  });

  it('the pre-filter guard sees the shapes it exists for, and passes the one-literal form', () => {
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*(Post|Tweet)).*')).toMatch(/alternation/);
    expect(wholeFileLookaheadProblem('(?s)\\A(?=[\\s\\S]*?(?:A|B))[\\s\\S]*')).toMatch(/alternation/);
    expect(wholeFileLookaheadProblem('(?is)\\A(?=.*a)(?=.*b).*')).toMatch(/second lookahead/);
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Post\\b).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*com\\.openai\\.).*')).toBeNull();
    // An alternation in an ordinary (not whole-file) regex is fine.
    expect(wholeFileLookaheadProblem('\\b(find|exists)By(Follower|Followee)\\b')).toBeNull();
    // An escaped bar, and a bar inside a character class, are not alternations.
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*a\\|b).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*[|]x).*')).toBeNull();
    // An alternation at the lookahead's own level fails even after a literal; one in a group after the
    // lookahead's first literal runs only where that literal matched, and passes.
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Post|.*Tweet).*')).toMatch(/alternation/);
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*?(?:Post|Tweet)Model).*')).toMatch(/alternation/);
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Mechanize(?:\\s|#)*\\.(?:new|start)).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*com\\.(?:openai|anthropic)).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*\\b(?:A|B)).*')).toMatch(/alternation/);
  });

  it('the pre-filter guard refuses a top-level lazy wildcard, and only that', () => {
    // Refused: a lazy `.*?` or `[\s\S]*?` at the lookahead's own level counts its steps from the top.
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*?Post\\b).*')).toBe('lazy wildcard');
    expect(wholeFileLookaheadProblem('\\A(?=[\\s\\S]*?Post\\b)[\\s\\S]*')).toBe('lazy wildcard');
    expect(wholeFileLookaheadProblem('\\A(?=[\\S\\s]*?Post)[\\s\\S]*')).toBe('lazy wildcard');
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*?Mechanize(?:\\s|#)*\\.(?:new|start)).*')).toBe('lazy wildcard');
    expect(wholeFileLookaheadProblem('(?s)\\A(?=import.*?Post).*')).toBe('lazy wildcard');
    // Both problems are named when both are there.
    expect(wholeFileLookaheadProblem('(?s)\\A(?=[\\s\\S]*?(?:A|B))[\\s\\S]*')).toBe('lazy wildcard, alternation');
    // Passed: the greedy forms, a lazy quantifier on something other than a wildcard, a lazy wildcard inside
    // a group or after the lookahead, and an escaped dot.
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Post\\b).*')).toBeNull();
    expect(wholeFileLookaheadProblem('\\A(?=[\\s\\S]*Post\\b)[\\s\\S]*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Po\\w*?st).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*[ab]*?Post).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Post(?:x.*?y)?).*')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*Post).*?')).toBeNull();
    expect(wholeFileLookaheadProblem('(?s)\\A(?=.*a\\.*?b).*')).toBeNull();
    // A lazy wildcard in an ordinary (not whole-file) regex is fine.
    expect(wholeFileLookaheadProblem('(?s)import.*?Post')).toBeNull();
  });

  it('contributing forbids the three rule sets', () => {
    const text = readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8');
    for (const phrase of ['semgrep-rules', 'opengrep-rules', 'privado-rules', 'Commons Clause']) {
      expect(text).toContain(phrase);
    }
  });

  it('copy rules', () => {
    const files: string[] = [];
    const walk = (p: string): void => {
      if (!existsSync(p)) return;
      if (statSync(p).isDirectory()) {
        for (const e of readdirSync(p)) if (e !== 'node_modules') walk(join(p, e));
      } else files.push(p);
    };
    for (const p of ['src', 'rules', 'docs', 'README.md', 'RELEASING.md']) walk(join(root, p));
    const emDash = String.fromCharCode(0x2014);
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      if (text.includes(emDash)) hits.push(`${f}: em dash`);
      const copy =
        basename(f) === DECLARATION_SNAPSHOT
          ? declarationSnapshotCopy(text)
          : f === join(root, 'docs', 'what-it-reads.md')
            ? whatItReadsCopy(text)
            : ruleFixtureCopy(f, text);
      for (const re of BANNED) if (re.test(copy)) hits.push(`${f}: ${re}`);
    }
    expect(hits).toEqual([]);
  });

  it('copy rules exempt only the declaration snapshot\'s patterns and contains, and docs quoting them exactly', () => {
    const snapshot = (name: string, when: string, pattern: string, contains: string): string =>
      [
        '# header',
        'files:',
        '- kind: k',
        `  name: ${name}`,
        '  patterns:',
        `  - '${pattern}'`,
        `  contains: ${contains}`,
        '  hints:',
        `    ships_mobile_app: ${when}`,
        '',
      ].join('\n');
    const banned = (text: string): boolean => BANNED.some((re) => re.test(declarationSnapshotCopy(text)));
    expect(banned(snapshot('A file', 'a key', '**/COMPLIANCE.md', 'privacyAndCompliance'))).toBe(false);
    expect(banned(snapshot('Compliance records', 'a key', '**/a.md', 'x'))).toBe(true);
    expect(banned(snapshot('A file', 'a compliance topic', '**/a.md', 'x'))).toBe(true);
    expect(banned(snapshot('A file', 'a key', '**/a.md', 'x').replace('# header', '# compliant'))).toBe(true);
    expect(banned('cases:\n  refused: [COMPLIANCE.md]\n')).toBe(true);
    // docs/what-it-reads.md may quote a listed pattern or literal exactly, as a code span, and nothing else.
    const doc = (text: string): boolean => BANNED.some((re) => re.test(whatItReadsCopy(text)));
    expect(doc('| Data protection record | `**/COMPLIANCE.md` | |')).toBe(false);
    expect(doc('| Alexa skill manifest | `**/skill.json` | `privacyAndCompliance` |')).toBe(false);
    expect(doc('A compliance record.')).toBe(true);
    expect(doc('`compliance`')).toBe(true);
    expect(doc('`**/COMPLIANCE.md` and `**/COMPLIANCE.txt`')).toBe(true);
  });

  it('copy rules exempt an outside schema key name, exactly, only in a rule fixture and an Alexa rule', () => {
    const fixture = join(walkedRulesDir, 'processes_personal_data', 'alexa-x.test.json');
    const neg = join(walkedRulesDir, 'processes_personal_data', 'alexa-x.neg.test.json');
    const rule = join(walkedRulesDir, 'processes_personal_data', 'alexa-x.yml');
    const banned = (path: string, text: string): boolean => BANNED.some((re) => re.test(ruleFixtureCopy(path, text)));
    const key = '{"manifest": {"privacyAndCompliance": {"usesPersonalInfo": true}}}';
    expect(banned(fixture, key)).toBe(false);
    expect(banned(neg, key)).toBe(false);
    // The bare word, another case or a longer name in the same fixture is still caught.
    expect(banned(fixture, key.replace('true}', 'true, "note": "a compliance flag"}'))).toBe(true);
    expect(banned(fixture, '{"privacyandcompliance": {}}')).toBe(true);
    expect(banned(fixture, '{"privacyAndComplianceX": {}}')).toBe(true);
    expect(banned(fixture, '{"isExportCompliant": true}')).toBe(true);
    // An Alexa rule's .yml may hold the token, exactly; the bare word is still caught there.
    expect(banned(rule, '# reads privacyAndCompliance')).toBe(false);
    expect(banned(rule, '# reads privacyAndCompliance, a compliance flag')).toBe(true);
    expect(banned(rule, '# reads privacyandcompliance')).toBe(true);
    // The token in any other rule's .yml, or in a fixture outside rules/, is still caught.
    expect(banned(join(walkedRulesDir, 'processes_personal_data', 'slack-x.yml'), '# reads privacyAndCompliance')).toBe(true);
    expect(banned(join(walkedRulesDir, 'processes_personal_data', 'alexa-x.yaml.bak'), '# reads privacyAndCompliance')).toBe(true);
    expect(banned(join(root, 'test', 'repos', 'x.test.json'), key)).toBe(true);
    expect(banned(join(root, 'test', 'repos', 'alexa-x.yml'), '# reads privacyAndCompliance')).toBe(true);
    // Containment is by relative path against this checkout's rules/, not a string prefix: a sibling
    // directory that starts with the same name is outside it.
    expect(banned(join(root, 'rules-other', 'alexa-x.test.json'), key)).toBe(true);
  });
});
