import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import type { DeclarationSection } from '../../src/types.js';

const here = dirname(fileURLToPath(import.meta.url));

/** The fixture repository the declaration files section is tested on, shared by the rule tasks of #15301. */
export const DECLARATION_FIXTURE = resolve(here, '..', 'repos', 'declaration-files');
export const PACKAGE_RULES = resolve(here, '..', '..', 'rules');

/** The hint ids D5 leaves out of the record: none is current in the pinned registry (1.15). A registry bump that admits one moves this pin. */
export const NOT_CURRENT_HINTS = [
  'places_automated_calls',
  'provides_general_purpose_ai_model',
  'sells_goods',
  'sends_automated_texts',
  'sends_commercial_email',
  'serves_education_institutions',
];

export const NOT_READ = 'declaration file present, not read by LexCode';

const SNAPSHOT = parse(readFileSync(resolve(PACKAGE_RULES, 'declaration-files.snapshot.yml'), 'utf8')) as {
  files: { kind: string; hints: Record<string, string> }[];
};

/** The hints of a kind, by the ids written here; the when-text is the snapshot's own. */
function hints(kind: string, ids: string[]): DeclarationSection['hints'] {
  const entry = SNAPSHOT.files.find((f) => f.kind === kind);
  if (!entry) throw new Error(`no kind ${kind} in the snapshot`);
  return ids.map((id) => {
    const when = entry.hints[id];
    if (when === undefined) throw new Error(`${kind} has no hint ${id}`);
    return { id, when, strength: 'signal' as const };
  });
}

/**
 * The section the fixture gives with the bundled rule set, without --include-tests. A rule that comes to read
 * one of these files changes its `read_by` here, in the same commit as the rule.
 */
export const EXPECTED_SECTION: DeclarationSection[] = [
  {
    kind: 'apple_privacy_manifest',
    name: 'Apple privacy manifest',
    read: 'keys',
    hints: hints('apple_privacy_manifest', ['ships_mobile_app', 'processes_personal_data', 'tracks_devices', 'processes_voice']),
    files: [
      {
        path: 'third_party/sdk/PrivacyInfo.xcprivacy',
        read_by: ['lexcode.personal.xcprivacy-linked-data', 'lexcode.tracking.xcprivacy-tracking', 'lexcode.tracking.xcprivacy-tracking-domains'],
        dependency: 'third_party/sdk',
      },
    ],
  },
  {
    kind: 'android_manifest',
    name: 'Android manifest',
    read: 'keys',
    hints: hints('android_manifest', ['ships_mobile_app', 'processes_voice', 'records_calls', 'tracks_devices', 'processes_biometrics', 'processes_personal_data']),
    files: [
      {
        path: 'app/src/main/AndroidManifest.xml',
        read_by: [
          'lexcode.biometric.android-manifest-biometric',
          'lexcode.mobile.android-manifest-launcher',
          'lexcode.personal.android-manifest-personal-data',
          'lexcode.tracking.android-manifest-ad-id',
          'lexcode.voice.android-manifest-record-audio',
        ],
      },
    ],
  },
  {
    kind: 'browser_extension_manifest',
    name: 'Browser extension manifest',
    read: 'keys',
    hints: hints('browser_extension_manifest', ['processes_personal_data', 'aggregates_content', 'crawls_web']),
    files: [{ path: 'ext/manifest.json', read_by: ['lexcode.personal.webext-personal-data'] }],
  },
  {
    kind: 'privacy_policy',
    name: 'Privacy policy or terms kept in the repository',
    read: 'prose',
    hints: hints('privacy_policy', ['processes_personal_data', 'tracks_devices', 'serves_minors', 'processes_biometrics', 'automated_outreach']),
    files: [{ path: 'PRIVACY.md', read_by: [], note: NOT_READ }],
  },
];
