import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { strToU8, zipSync } from 'fflate';

export interface ZipEntry {
  /** Relative POSIX path inside the archive. */
  path: string;
  content: string | Uint8Array;
}

/** Validates and normalizes an archive entry path so it cannot escape the extraction root. */
export function normalizeZipEntryPath(rawPath: string): string | null {
  const path = rawPath.trim().replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!path || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  const parts: string[] = [];
  for (const rawPart of path.split('/')) {
    const part = rawPart.trim();
    if (!part || part === '.' || part === '..') return null;
    if (/[<>:"|?*\u0000-\u001f]/.test(part)) return null;
    parts.push(part);
  }
  return parts.join('/');
}

/** Builds an in-memory ZIP archive with UTF-8 file names. */
export function buildZipBuffer(entries: ZipEntry[]): Buffer {
  const zippable: Record<string, Uint8Array> = {};
  for (const entry of entries) {
    const path = normalizeZipEntryPath(entry.path);
    if (!path) throw new Error(`压缩包内路径无效：${entry.path}`);
    zippable[path] = typeof entry.content === 'string' ? strToU8(entry.content) : entry.content;
  }
  return Buffer.from(zipSync(zippable, { level: 6 }));
}

/** Writes a ZIP via a temporary file so the destination is never half-written. */
export async function writeZipFile(target: string, entries: ZipEntry[]): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, buildZipBuffer(entries));
    await rm(target, { force: true });
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}
