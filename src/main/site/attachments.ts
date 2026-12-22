import fs from 'node:fs/promises';
import path from 'node:path';
import type { Session } from 'electron';
import type { QuestionAttachment, QuestionImage } from '../../shared/types';
import { ensureDir, errorMessage, sha256, stripBom, truncate } from '../util';
import { isAllowedSiteUrl } from './constants';

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_ASSIGNMENT_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_EXTRACTED_CHARS = 100_000;

export class AttachmentBudget {
  used = 0;
  constructor(readonly limit = MAX_ASSIGNMENT_ATTACHMENT_BYTES) {}
  take(size: number): void {
    if (size > MAX_ATTACHMENT_BYTES) {
      throw new Error(`附件超过单文件 ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)}MB 限制`);
    }
    if (this.used + size > this.limit) {
      throw new Error(`作业附件总量超过 ${Math.round(this.limit / 1024 / 1024)}MB 限制`);
    }
    this.used += size;
  }
}

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'c', 'cc', 'cpp', 'cxx', 'h', 'hpp', 'hh', 'py', 'java', 'js', 'ts', 'json', 'csv', 'tsv', 'in', 'out', 'ans', 'log', 'xml', 'yaml', 'yml', 'html', 'htm', 'css', 'sql', 'go', 'rs'
]);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);
const MIME_EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'text/plain': 'txt',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg'
};

export function extensionOf(nameOrUrl: string): string {
  let clean = nameOrUrl;
  try {
    const url = new URL(nameOrUrl);
    clean = url.pathname;
  } catch {
    // not a URL
  }
  const base = clean.split(/[\\/]/).pop() ?? '';
  const ext = base.includes('.') ? base.split('.').pop() ?? '' : '';
  return ext.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8);
}

export function attachmentKind(nameOrUrl: string, contentType?: string): QuestionAttachment['kind'] {
  const ext = extensionOf(nameOrUrl);
  const mime = (contentType ?? '').toLowerCase().split(';')[0].trim();
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'docx' || mime.includes('wordprocessingml.document')) return 'docx';
  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith('image/')) return 'image';
  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/') || mime === 'application/json') return 'text';
  const guessed = MIME_EXT[mime];
  if (guessed === 'pdf') return 'pdf';
  if (guessed === 'docx') return 'docx';
  return 'other';
}

function decodeBuffer(buffer: Buffer): string {
  try {
    const utf = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return stripBom(utf).replace(/\r\n?/g, '\n');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(buffer).replace(/\r\n?/g, '\n');
    } catch {
      return buffer.toString('utf8');
    }
  }
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = header.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ''));
    } catch {
      return star[1].trim();
    }
  }
  const plain = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plain?.[1]?.trim();
}

async function fetchBufferWithLimit(
  ses: Session,
  url: string,
  options: { referer?: string; signal?: AbortSignal; maxBytes: number }
): Promise<{ buffer: Buffer; contentType: string; disposition: string | null; finalUrl: string }> {
  let currentUrl = url;
  let redirects = 0;
  const timeout = AbortSignal.timeout(30000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  while (redirects <= 5) {
    if (!isAllowedSiteUrl(currentUrl)) {
      throw new Error('附件地址不属于课程平台域名，已拒绝下载');
    }
    const headers: Record<string, string> = {};
    if (options.referer) headers.Referer = options.referer;
    const response = await ses.fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error(`附件下载重定向无效（HTTP ${response.status}）`);
      currentUrl = new URL(location, currentUrl).toString();
      redirects += 1;
      continue;
    }
    if (!response.ok) {
      throw new Error(`附件下载失败（HTTP ${response.status}）`);
    }
    const contentLength = Number(response.headers.get('content-length') ?? '0');
    if (contentLength > options.maxBytes) {
      throw new Error(`附件超过 ${Math.round(options.maxBytes / 1024 / 1024)}MB 限制`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > options.maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new Error(`附件超过 ${Math.round(options.maxBytes / 1024 / 1024)}MB 限制`);
          }
          chunks.push(Buffer.from(value));
        }
      }
    } else {
      const buffer = Buffer.from(await response.arrayBuffer());
      total = buffer.byteLength;
      if (total > options.maxBytes) throw new Error('附件超过大小限制');
      chunks.push(buffer);
    }
    return {
      buffer: Buffer.concat(chunks, total),
      contentType: response.headers.get('content-type') ?? '',
      disposition: response.headers.get('content-disposition'),
      finalUrl: currentUrl
    };
  }
  throw new Error('附件下载重定向次数过多');
}

async function extractText(buffer: Buffer, kind: QuestionAttachment['kind'], ext: string, warnings: string[]): Promise<string | undefined> {
  if (kind === 'text') {
    return truncate(decodeBuffer(buffer), MAX_EXTRACTED_CHARS);
  }
  if (kind === 'pdf') {
    try {
      // Lazy require avoids initializing pdf-parse during app startup.
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const pdfParse = require('pdf-parse') as (data: Buffer) => Promise<{ text: string; numpages?: number }>;
      const result = await pdfParse(buffer);
      const text = (result.text ?? '').replace(/\r\n?/g, '\n').trim();
      if (text.length < 20) {
        warnings.push('PDF 未提取到可用文字，可能是扫描件。');
        return '';
      }
      return truncate(text, MAX_EXTRACTED_CHARS);
    } catch (error) {
      warnings.push(`PDF 文本读取失败：${errorMessage(error)}`);
      return '';
    }
  }
  if (kind === 'docx') {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const mammoth = require('mammoth') as { extractRawText(input: { buffer: Buffer }): Promise<{ value: string }> };
      const result = await mammoth.extractRawText({ buffer });
      return truncate((result.value ?? '').replace(/\r\n?/g, '\n').trim(), MAX_EXTRACTED_CHARS);
    } catch (error) {
      warnings.push(`DOCX 文本读取失败：${errorMessage(error)}`);
      return '';
    }
  }
  if (kind === 'image') {
    return undefined;
  }
  if (ext === 'doc' || ext === 'ppt' || ext === 'pptx' || ext === 'xls' || ext === 'xlsx') {
    warnings.push(`暂不支持直接读取 .${ext} 文件内容，已保留附件供模型参考文件名；如有需要请手动查看。`);
  }
  return undefined;
}

export async function downloadAttachment(
  ses: Session,
  paths: { attachmentsDir: string },
  link: { url: string; name: string },
  pageUrl: string,
  budget: AttachmentBudget,
  signal?: AbortSignal
): Promise<{ attachment: QuestionAttachment; warnings: string[] }> {
  const id = `att_${sha256(link.url).slice(0, 14)}`;
  const warnings: string[] = [];
  let name = link.name || '附件';
  try {
    const fetched = await fetchBufferWithLimit(ses, link.url, {
      referer: pageUrl,
      signal,
      maxBytes: MAX_ATTACHMENT_BYTES
    });
    budget.take(fetched.buffer.byteLength);
    const headerName = filenameFromDisposition(fetched.disposition);
    if (headerName) name = headerName;
    let ext = extensionOf(name) || extensionOf(fetched.finalUrl) || MIME_EXT[fetched.contentType.toLowerCase().split(';')[0].trim()] || 'bin';
    if (ext === 'bin' && !extensionOf(name)) ext = extensionOf(fetched.finalUrl) || 'bin';
    const kind = attachmentKind(`${name}.${ext}`, fetched.contentType);
    const hash = sha256(fetched.buffer);
    const localPath = path.join(paths.attachmentsDir, `${hash.slice(0, 24)}.${ext}`);
    await ensureDir(paths.attachmentsDir);
    await fs.writeFile(localPath, fetched.buffer).catch(() => undefined);
    const extractedText = await extractText(fetched.buffer, kind, ext, warnings);
    return {
      attachment: {
        id,
        name: name.slice(0, 120),
        url: link.url,
        kind,
        size: fetched.buffer.byteLength,
        localPath,
        extractedText,
        note: warnings.length ? warnings.join(' ') : undefined
      },
      warnings
    };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw Object.assign(new Error('同步已取消'), { name: 'AbortError' });
    warnings.push(`附件「${name}」下载失败：${errorMessage(error)}`);
    return {
      attachment: { id, name: name.slice(0, 120), url: link.url, kind: attachmentKind(link.url) },
      warnings
    };
  }
}

export async function downloadImage(
  ses: Session,
  paths: { attachmentsDir: string },
  image: QuestionImage,
  pageUrl: string,
  signal?: AbortSignal
): Promise<{ image: QuestionImage; warning?: string }> {
  try {
    let buffer: Buffer;
    let contentType = '';
    if (image.url.startsWith('data:image/')) {
      const match = image.url.match(/^data:(image\/[a-z0-9.+-]+)(;base64)?,(.*)$/is);
      if (!match) return { image, warning: '内嵌图片格式无法识别。' };
      contentType = match[1];
      buffer = match[2] ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'utf8');
      if (buffer.byteLength > 8 * 1024 * 1024) return { image, warning: '内嵌图片超过 8MB，已跳过。' };
    } else {
      if (!isAllowedSiteUrl(image.url)) return { image, warning: '图片地址不在课程平台域名内，已跳过下载。' };
      const fetched = await fetchBufferWithLimit(ses, image.url, {
        referer: pageUrl,
        signal,
        maxBytes: 8 * 1024 * 1024
      });
      buffer = fetched.buffer;
      contentType = fetched.contentType;
    }
    const mime = contentType.toLowerCase().split(';')[0].trim() || 'image/png';
    const ext = MIME_EXT[mime] ?? (extensionOf(image.url) || 'png');
    if (!IMAGE_EXTENSIONS.has(ext) && !mime.startsWith('image/')) {
      return { image, warning: '图片格式不受支持，已跳过。' };
    }
    const hash = sha256(buffer);
    const localPath = path.join(paths.attachmentsDir, `${hash.slice(0, 24)}.${ext}`);
    await ensureDir(paths.attachmentsDir);
    await fs.writeFile(localPath, buffer);
    return { image: { ...image, localPath } };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw Object.assign(new Error('同步已取消'), { name: 'AbortError' });
    return { image, warning: `图片下载失败：${errorMessage(error)}` };
  }
}
