import { createHash } from 'node:crypto';

/**
 * The canonical JSON the declaration files snapshot is hashed over, the same text UnGovr's
 * `json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False)` writes: object keys
 * sorted at every level, no whitespace, non-ASCII characters as themselves, list order kept.
 * Numbers are the snapshot's integers; a key is sorted by UTF-16 unit, which is Python's code-point
 * order for every key the snapshot holds (all are ASCII).
 */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** SHA-256, lower-case hex, of the UTF-8 bytes of the subset's canonical JSON. */
export function digestOf(subset: unknown): string {
  return createHash('sha256').update(canonicalJson(subset), 'utf8').digest('hex');
}
