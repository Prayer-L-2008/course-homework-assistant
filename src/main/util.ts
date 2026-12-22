import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export function nowIso(): string {
  return new Date().toISOString();
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function abortError(message = '操作已取消'): Error {
  const error = new Error(message);
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

export function sha256(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

export function shortHash(input: string | Buffer, length = 16): string {
  return sha256(input).slice(0, length);
}

export function randomId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    let message = error.message || error.name;
    if (error.cause && typeof error.cause === 'object') {
      const cause = error.cause as { message?: string; code?: string };
      if (cause.code && !message.includes(cause.code)) message += ` (${cause.code})`;
      if (cause.message && !message.includes(cause.message)) message += `: ${cause.message}`;
    }
    return message;
  }
  return typeof error === 'string' ? error : JSON.stringify(error);
}

export function redactSecrets(text: string, knownSecrets: Array<string | undefined> = []): string {
  let output = text;
  for (const secret of knownSecrets) {
    if (secret && secret.length >= 6) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  output = output.replace(/\b(sk-[A-Za-z0-9_-]{8,})\b/g, '[REDACTED]');
  output = output.replace(/(Bearer\s+)[A-Za-z0-9._\-]{6,}/gi, '$1[REDACTED]');
  output = output.replace(/("?(?:api[_-]?key|authorization|password|pwd)"?\s*[:=]\s*"?)[^"\s,;]+/gi, '$1[REDACTED]');
  return output;
}

export function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(0, maxChars - 20))}\n…[内容已截断]`;
}

export function sanitizeFileName(input: string, maxLength = 70): string {
  const cleaned = input
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .replace(/_+/g, '_');
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  let result = (cleaned || '未命名').slice(0, maxLength).replace(/[.\s]+$/g, '');
  if (reserved.test(result)) result = `_${result}`;
  return result || '未命名';
}

export function timestampForFolder(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

/** Date-time prefix for delivered folders/ZIPs, e.g. "2026-12-22_204500". */
export function deliveryTimestamp(date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}_${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`;
}

export function formatLocalTime(iso?: string): string {
  if (!iso) return '未知时间';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

export async function ensureDir(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
}

export async function atomicWriteFile(target: string, data: string | Buffer): Promise<void> {
  await ensureDir(path.dirname(target));
  const temp = `${target}.${process.pid}.${randomBytes(3).toString('hex')}.tmp`;
  await fs.writeFile(temp, data);
  try {
    const stat = await fs.stat(target).catch(() => null);
    if (stat?.isFile()) {
      await fs.copyFile(target, `${target}.bak`).catch(() => undefined);
    }
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function atomicWriteJson(target: string, value: unknown): Promise<void> {
  await atomicWriteFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

export async function readJsonFile<T>(target: string): Promise<T | null> {
  try {
    const text = await fs.readFile(target, 'utf8');
    return JSON.parse(text) as T;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw error;
  }
}

export async function backupCorruptFile(target: string): Promise<void> {
  try {
    await fs.copyFile(target, `${target}.corrupt-${Date.now()}`);
  } catch {
    // ignore
  }
}

export function normalizeUrl(href: string, base: string): string | null {
  try {
    const url = new URL(href.trim(), base);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

export function urlKey(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    const entries = [...parsed.searchParams.entries()].sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));
    parsed.search = '';
    for (const [key, value] of entries) parsed.searchParams.append(key, value);
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString();
  } catch {
    return url;
  }
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function toCrlf(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r\n');
}
