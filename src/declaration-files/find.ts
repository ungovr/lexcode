import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { readRegularHead } from '../fsread.js';
import { readersOf } from '../record/build.js';
import type { DeclarationSection, RuleMeta, RuleSet } from '../types.js';
import { CONTAINS_WINDOW, dependencyOf, kindsOf, patternFor } from './match.js';

/** The notice of a scan whose rule home holds no declaration files snapshot. */
export const NO_LIST_NOTICE = 'this rule set holds no declaration files list, so no declaration file was looked for';

/** The note on a listed file no rule reads (D6). */
export const NOT_READ_NOTE = 'declaration file present, not read by LexCode';

const EMPTY = new Uint8Array(0);

/**
 * The files of `files` on LexLint's activity declaration files list, by kind in list order, found kinds only,
 * each kind's files sorted by path (#15301). A file that is two kinds is listed under each. A file is opened,
 * for its first CONTAINS_WINDOW bytes, only when its path matches a kind that asks for a `contains` literal;
 * one that cannot be opened then is left out of those kinds, since the scan's own notice counts a file it
 * cannot open, and kept under the kinds its path alone decides.
 *
 * `rules` are the rules that run, and `read_by` names those the file can be handed to (`readersOf`), per kind: a
 * rule whose `declarationKinds` lists the kinds it reads (`metadata.declaration_kinds`) is named only under
 * those, so a rule that reads every file of a format is not named under another kind's file. `handed` is the set
 * of files the engine is handed (`enginePlan`'s `targets`): a file outside it, such as one skipped for a line
 * over 100,000 characters, is read by no rule. It is required so that no caller can name readers for a file the
 * engine never gets. A hint is listed once per kind at signal strength, and only when its id is current in the
 * rule set's registry (D5): a hint is a pointer for a reader, never evidence.
 */
export function findDeclarationFiles(
  root: string,
  files: string[],
  rules: RuleMeta[],
  rs: RuleSet,
  handed: ReadonlySet<string>,
): { section: DeclarationSection[]; notices: string[] } {
  const list = rs.declarationList;
  if (list === undefined) return { section: [], notices: [NO_LIST_NOTICE] };

  const byKind = new Map<string, string[]>();
  // The root's real path, resolved once for every head read; undefined until the first, null when it fails.
  let realRoot: string | null | undefined;
  for (const path of files) {
    const needsHead = list.kinds.some((k) => k.contains !== undefined && k.patterns.some((p) => patternFor(p).test(path)));
    let kinds: string[];
    if (!needsHead) kinds = kindsOf(path, EMPTY, list);
    else {
      if (realRoot === undefined) {
        try {
          realRoot = realpathSync(root);
        } catch {
          realRoot = null;
        }
      }
      try {
        if (realRoot === null) throw new Error('the root has no real path');
        kinds = kindsOf(path, readRegularHead(join(root, ...path.split('/')), CONTAINS_WINDOW, { insideRoot: root, insideRealRoot: realRoot }), list);
      } catch {
        // A head that cannot be read decides no kind that asks for a literal; the kinds the path alone
        // decides still hold.
        kinds = kindsOf(path, EMPTY, list);
      }
    }
    for (const k of kinds) {
      const paths = byKind.get(k);
      if (paths) paths.push(path);
      else byKind.set(k, [path]);
    }
  }

  const found = [...new Set([...byKind.values()].flat())];
  const readers = readersOf(rules, found.filter((f) => handed.has(f)));
  const kindsOfRule = new Map(rules.flatMap((r) => (r.declarationKinds ? [[r.id, new Set(r.declarationKinds)] as const] : [])));
  const readsKind = (id: string, kind: string): boolean => kindsOfRule.get(id)?.has(kind) ?? true;
  const section: DeclarationSection[] = [];
  for (const k of list.kinds) {
    const paths = byKind.get(k.kind);
    if (paths === undefined) continue;
    section.push({
      kind: k.kind,
      name: k.name,
      read: k.read,
      hints: k.hints.filter((h) => rs.registry.get(h.id)?.status === 'current').map((h) => ({ id: h.id, when: h.when, strength: 'signal' as const })),
      files: [...paths]
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        .map((path) => {
          const readBy = (readers.get(path) ?? []).filter((id) => readsKind(id, k.kind));
          const dependency = dependencyOf(path, list.dependencyDirs);
          return {
            path,
            read_by: [...readBy],
            ...(dependency !== undefined ? { dependency } : {}),
            ...(readBy.length === 0 ? { note: NOT_READ_NOTE } : {}),
          };
        }),
    });
  }
  return { section, notices: [] };
}
