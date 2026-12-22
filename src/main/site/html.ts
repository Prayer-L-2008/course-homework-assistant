import { NodeType, parse, type HTMLElement, type Node } from 'node-html-parser';
import { normalizeUrl } from '../util';

export function parseHtml(html: string): HTMLElement {
  return parse(html);
}

export function classNameOf(element: HTMLElement): string {
  return (element.getAttribute('class') ?? '').toLowerCase();
}

export function idOf(element: HTMLElement): string {
  return (element.getAttribute('id') ?? '').toLowerCase();
}

export function tagOf(element: HTMLElement): string {
  return (element.rawTagName ?? '').toLowerCase();
}

export function allElements(root: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = [];
  const walk = (node: Node) => {
    if (node.nodeType !== NodeType.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    result.push(element);
    for (const child of element.childNodes) walk(child);
  };
  for (const child of root.childNodes) walk(child);
  return result;
}

export function elementChildren(element: HTMLElement): HTMLElement[] {
  return element.childNodes.filter((node): node is HTMLElement => node.nodeType === NodeType.ELEMENT_NODE);
}

export function hasAnyClassOrId(element: HTMLElement, needles: string[]): boolean {
  const haystack = `${classNameOf(element)} ${idOf(element)}`;
  return needles.some((needle) => haystack.includes(needle.toLowerCase()));
}

export function cleanText(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

export function normalizeInlineText(text: string): string {
  return text.replace(/[\s\u00a0]+/g, ' ').trim();
}

const SKIP_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg']);
const BLOCK_TAGS = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'blockquote', 'dl', 'dt', 'dd', 'figure', 'figcaption']);

function isHidden(element: HTMLElement): boolean {
  const style = (element.getAttribute('style') ?? '').toLowerCase().replace(/\s+/g, '');
  if (style.includes('display:none') || style.includes('visibility:hidden')) return true;
  const hidden = element.getAttribute('hidden');
  return hidden !== undefined;
}

interface RenderOptions {
  baseUrl?: string;
  includeImageText?: boolean;
}

export function htmlToStructuredText(root: HTMLElement, options: RenderOptions = {}): string {
  const out: string[] = [];
  const baseUrl = options.baseUrl;

  const ensureNewlines = (count: number) => {
    const current = out.join('');
    const tail = current.match(/\n*$/)?.[0].length ?? 0;
    if (tail < count) out.push('\n'.repeat(count - tail));
  };

  const renderText = (text: string) => {
    const normalized = text.replace(/[\s\u00a0]+/g, ' ');
    if (normalized.trim()) out.push(normalized);
  };

  const renderCell = (cell: HTMLElement): string => {
    const c: string[] = [];
    const walkCell = (node: Node) => {
      if (node.nodeType === NodeType.TEXT_NODE) {
        const t = node.text.replace(/\s+/g, ' ');
        if (t.trim()) c.push(t);
        return;
      }
      if (node.nodeType !== NodeType.ELEMENT_NODE) return;
      const element = node as HTMLElement;
      const tag = tagOf(element);
      if (SKIP_TAGS.has(tag) || tag === 'br') {
        if (tag === 'br') c.push(' ');
        return;
      }
      if (tag === 'img') {
        const alt = normalizeInlineText(element.getAttribute('alt') ?? '');
        c.push(alt ? `[图片: ${alt}]` : '[图片]');
        return;
      }
      for (const child of element.childNodes) walkCell(child);
    };
    for (const child of cell.childNodes) walkCell(child);
    return c.join('').replace(/\s+/g, ' ').trim();
  };

  const renderTable = (table: HTMLElement) => {
    ensureNewlines(1);
    const rows = allElements(table).filter((element) => tagOf(element) === 'tr');
    for (const row of rows) {
      const cells = elementChildren(row).filter((element) => tagOf(element) === 'td' || tagOf(element) === 'th');
      if (cells.length === 0) continue;
      const rendered = cells.map((cell) => renderCell(cell));
      out.push(`| ${rendered.join(' | ')} |\n`);
    }
    ensureNewlines(1);
  };

  const walk = (node: Node) => {
    if (node.nodeType === NodeType.TEXT_NODE) {
      renderText(node.text);
      return;
    }
    if (node.nodeType !== NodeType.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const tag = tagOf(element);
    if (isHidden(element)) return;

    if (tag === 'script') {
      const type = (element.getAttribute('type') ?? '').toLowerCase();
      if (type.startsWith('math/tex')) {
        const tex = (element.rawText || element.textContent || '').trim();
        if (tex) {
          ensureNewlines(1);
          out.push(type.includes('mode=display') ? `$$${tex}$$` : `$${tex}$`);
          ensureNewlines(1);
        }
      }
      return;
    }
    if (SKIP_TAGS.has(tag)) return;

    if (tag === 'pre') {
      const codeEl = elementChildren(element).find((child) => tagOf(child) === 'code');
      const classText = `${classNameOf(codeEl ?? element)} ${classNameOf(element)}`;
      const language = classText.match(/(?:language|lang)-([a-z0-9+#]+)/)?.[1] ?? '';
      const code = (codeEl ?? element).textContent.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
      ensureNewlines(1);
      out.push(`\`\`\`${language}\n${code}\n\`\`\``);
      ensureNewlines(1);
      return;
    }

    if (tag === 'img') {
      if (options.includeImageText !== false) {
        const alt = normalizeInlineText(element.getAttribute('alt') ?? '');
        out.push(alt ? `[图片: ${alt}]` : '[图片]');
      }
      return;
    }

    if (tag === 'input') {
      const type = (element.getAttribute('type') ?? 'text').toLowerCase();
      const name = `${element.getAttribute('name') ?? ''} ${element.getAttribute('id') ?? ''}`.toLowerCase();
      if (type === 'text' && /answer|blank|fill|kong/.test(name)) out.push('【空】');
      return;
    }

    if (tag === 'textarea' || tag === 'select' || tag === 'button') {
      return;
    }

    const mathText = detectMath(element);
    if (mathText) {
      out.push(mathText);
      return;
    }

    if (tag === 'br') {
      out.push('\n');
      return;
    }

    if (tag === 'table') {
      renderTable(element);
      return;
    }

    if (tag === 'tr') {
      // A table row outside a table is unusual; render cells as a line.
      const cells = elementChildren(element).filter((c) => tagOf(c) === 'td' || tagOf(c) === 'th');
      for (const cell of cells) {
        walk(cell);
        out.push(' | ');
      }
      out.push('\n');
      return;
    }

    if (tag === 'li') {
      ensureNewlines(1);
      out.push('- ');
      for (const child of element.childNodes) walk(child);
      ensureNewlines(1);
      return;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      ensureNewlines(2);
      for (const child of element.childNodes) walk(child);
      ensureNewlines(2);
      return;
    }

    if (BLOCK_TAGS.has(tag)) {
      ensureNewlines(1);
      for (const child of element.childNodes) walk(child);
      ensureNewlines(1);
      return;
    }

    for (const child of element.childNodes) walk(child);
  };

  for (const child of root.childNodes) walk(child);
  let text = out.join('').replace(/\r\n?/g, '\n');
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+(?=\S)/g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

function detectMath(element: HTMLElement): string | null {
  const cls = classNameOf(element);
  if (!/(^|\s)(katex|katex-display|mathjax|mjx-container)(\s|$)/.test(cls) && !cls.includes('katex') && !cls.includes('mathjax')) {
    return null;
  }
  const annotation = allElements(element).find((child) => tagOf(child) === 'annotation' && (child.getAttribute('encoding') ?? '').includes('tex'));
  if (annotation) {
    const tex = annotation.textContent.trim();
    if (tex) return `$${tex}$`;
  }
  const alttext = element.getAttribute('alttext') ?? element.getAttribute('aria-label');
  if (alttext && !/^(katex|mathjax)/i.test(alttext.trim())) {
    const tex = alttext.trim();
    return tex.length > 160 ? `$${tex.slice(0, 160)}…$` : `$${tex}$`;
  }
  const mathml = allElements(element).find((child) => child.getAttribute('data-mathml'));
  if (mathml) {
    const raw = mathml.getAttribute('data-mathml') ?? '';
    const tex = raw.match(/<annotation[^>]*>([\s\S]*?)<\/annotation>/)?.[1];
    if (tex) return `$${tex.trim()}$`;
  }
  return null;
}

export function textWithLineBreaks(element: HTMLElement): string {
  return htmlToStructuredText(element, { includeImageText: false });
}

export function plainText(element: HTMLElement): string {
  return cleanText(element.textContent ?? '');
}

export interface ImageRef {
  url: string;
  alt?: string;
}

export function extractImages(root: HTMLElement, baseUrl: string, limit = 20): ImageRef[] {
  const images: ImageRef[] = [];
  const seen = new Set<string>();
  for (const element of allElements(root)) {
    if (tagOf(element) !== 'img') continue;
    if (images.length >= limit) break;
    const raw = element.getAttribute('data-original') || element.getAttribute('data-src') || element.getAttribute('src') || '';
    if (!raw) continue;
    const meta = `${classNameOf(element)} ${idOf(element)} ${element.getAttribute('alt') ?? ''} ${raw}`.toLowerCase();
    if (/icon|logo|btn_|button|spacer|bullet|arrow|loading|avatar|qrcode|favicon|close\.|search\.|blank\.gif|pixel\.gif/.test(meta)) continue;
    for (const dim of ['width', 'height']) {
      const value = element.getAttribute(dim);
      if (value && /^\d+$/.test(value.trim()) && Number(value) < 28) {
        continue;
      }
    }
    const style = (element.getAttribute('style') ?? '').toLowerCase();
    const widthMatch = style.match(/(?:width|height)\s*:\s*(\d+)px/);
    if (widthMatch && Number(widthMatch[1]) < 28) continue;

    let url: string | null;
    if (raw.startsWith('data:image/')) {
      url = raw;
    } else {
      url = normalizeUrl(raw, baseUrl);
    }
    if (!url) continue;
    if (url.startsWith('http') && !/^https?:/i.test(url)) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    const alt = normalizeInlineText(element.getAttribute('alt') ?? '') || undefined;
    images.push({ url, alt });
  }
  return images;
}

export function removeElements(root: HTMLElement, selectorTags: string[]): void {
  const tags = new Set(selectorTags.map((tag) => tag.toLowerCase()));
  for (const element of allElements(root)) {
    if (tags.has(tagOf(element))) element.remove();
  }
}

export function rawTextOf(root: HTMLElement, maxChars = 500000): string {
  return (root.textContent ?? '').slice(0, maxChars);
}
