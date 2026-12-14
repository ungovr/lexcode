import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { sep } from 'node:path';
import { ToolError } from './errors.js';

/** The largest declaration or configuration file lexcode reads. lexlint.yml is about 2 MB in real use. */
export const MAX_CONFIG_BYTES = 20 * 1024 * 1024;

export interface ReadRegularOptions {
  /**
   * Set when the file was found by name inside a repository: its real path must lie inside this
   * directory. Leave it out for a path the user typed, which may be anywhere.
   */
  insideRoot?: string;
  /**
   * The real path of `insideRoot`, when the caller has resolved it once for many reads (a scan). Left out,
   * it is resolved on each read.
   */
  insideRealRoot?: string;
  maxBytes?: number;
}

/** True when something (a file, a link, even a dangling link) is at `path`. */
export function pathPresent(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

function codeOf(e: unknown): string {
  return (e as NodeJS.ErrnoException).code ?? (e as Error).message;
}

function inside(child: string, parent: string): boolean {
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/**
 * Open a declaration or configuration file for reading, and nothing else. A symbolic link is refused (it
 * may lead outside the repository, or to a device that never ends), as is anything that is not a
 * regular file (a FIFO would hang the read), and a file over `max` bytes. The file is opened without
 * following a link and without blocking, and the type is checked again on the open handle, so swapping
 * the path between the check and the read gains nothing.
 */
function openRegular(path: string, o: ReadRegularOptions, max: number | undefined): { fd: number; size: number } {
  let st;
  try {
    st = lstatSync(path);
  } catch (e) {
    throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
  }
  if (st.isSymbolicLink()) {
    throw new ToolError(`${path} is a symbolic link. lexcode reads declaration and configuration files only when they are regular files; point it at the file itself.`);
  }
  if (!st.isFile()) {
    throw new ToolError(`${path} is not a regular file (a directory, FIFO, device or socket); lexcode will not read it.`);
  }
  if (max !== undefined && st.size > max) {
    throw new ToolError(`${path} is ${st.size.toLocaleString('en-US')} bytes, over the ${max.toLocaleString('en-US')} byte limit for a declaration or configuration file.`);
  }
  if (o.insideRoot !== undefined) {
    let real: string;
    let realRoot: string;
    try {
      real = realpathSync(path);
      realRoot = o.insideRealRoot ?? realpathSync(o.insideRoot);
    } catch (e) {
      throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
    }
    if (!inside(real, realRoot)) {
      throw new ToolError(`${path} resolves to ${real}, outside the repository at ${o.insideRoot}; lexcode will not read it.`);
    }
  }

  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw new ToolError(`${path} is not a regular file; lexcode will not read it.`);
  } catch (e) {
    closeSync(fd);
    if (e instanceof ToolError) throw e;
    throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
  }
  return { fd, size: st.size };
}

/** Read a declaration or configuration file as UTF-8, opened as `openRegular` opens it, refusing one over the size limit. */
export function readRegularFile(path: string, o: ReadRegularOptions = {}): string {
  const max = o.maxBytes ?? MAX_CONFIG_BYTES;
  const { fd } = openRegular(path, o, max);
  try {
    const chunks: Buffer[] = [];
    let total = 0;
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      total += n;
      if (total > max) {
        throw new ToolError(`${path} is over the ${max.toLocaleString('en-US')} byte limit for a declaration or configuration file.`);
      }
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    return Buffer.concat(chunks, total).toString('utf8');
  } catch (e) {
    if (e instanceof ToolError) throw e;
    throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
  } finally {
    closeSync(fd);
  }
}

/** The first `bytes` bytes of a file, opened as `openRegular` opens it; a file of any size may be read this way. */
export function readRegularHead(path: string, bytes: number, o: ReadRegularOptions = {}): Uint8Array {
  const { fd, size } = openRegular(path, o, undefined);
  try {
    // Sized from the lstat size, never past the window; a file that grew since is read to the window's
    // size it had, and one that shrank ends at its end. Only the bytes read are returned.
    const want = Math.max(0, Math.min(size, bytes));
    const buf = Buffer.allocUnsafe(want);
    let total = 0;
    while (total < want) {
      const n = readSync(fd, buf, total, want - total, null);
      if (n === 0) break;
      total += n;
    }
    return buf.subarray(0, total);
  } catch (e) {
    throw new ToolError(`cannot read ${path}: ${codeOf(e)}`);
  } finally {
    closeSync(fd);
  }
}
