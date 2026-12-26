import { NodeType, type HTMLElement, type Node } from 'node-html-parser';
import type { DeliveryType, QuestionOption, QuestionType } from '../../shared/types';
import { normalizeUrl, sha256, shortHash, urlKey } from '../util';
import {
  allElements,
  classNameOf,
  cleanText,
  elementChildren,
  extractImages,
  hasAnyClassOrId,
  htmlToStructuredText,
  idOf,
  normalizeInlineText,
  parseHtml,
  plainText,
  tagOf,
  type ImageRef
} from './html';

export interface ExtractedLink {
  url: string;
  text: string;
  className: string;
}

export interface AssignmentLink {
  url: string;
  label: string;
}

export interface QuestionListEntry {
  title: string;
  number?: string;
  questionUrl: string;
  detailUrl?: string;
  category?: string;
  rowText?: string;
  /** Inline objective question embedded in an assignment page (CourseGrading `answerForm*`). */
  inlineQuiz?: { index: number; pid?: string };
}

export interface AttachmentLink {
  url: string;
  name: string;
}

export interface ExtractedQuestionDetail {
  title: string;
  number?: string;
  type: QuestionType;
  category?: string;
  delivery: DeliveryType;
  contentText: string;
  options: QuestionOption[];
  blankCount: number;
  codeTemplate: string;
  requiredLanguage?: string;
  attachmentLinks: AttachmentLink[];
  images: ImageRef[];
  warnings: string[];
  sourceUrl: string;
}

export interface ParsedQuestionList {
  title: string;
  courseName?: string;
  items: QuestionListEntry[];
  warnings: string[];
}

export type PageKind = 'login' | 'empty' | 'assignment-list' | 'question' | 'index' | 'unknown';

export interface PageClassification {
  kind: PageKind;
  login: boolean;
  title: string;
  courseName?: string;
  questionItems?: QuestionListEntry[];
  warnings: string[];
}

const NAV_ACTION_RE = /(?:^|[/_.?-])(delete|del|remove|submit|logout|exit|login|upload|save|edit|add|create|reset|import|export)(?:$|[/_.?&=-])/i;
const FILE_EXT_RE = /\.(pdf|docx?|pptx?|xlsx?|zip|rar|7z|tar|gz|txt|md|c|cc|cpp|cxx|h|hpp|py|java|go|rs|js|ts|json|csv|in|out)(?:$|[?#])/i;
const ATTACHMENT_EXT_RE = /\.(pdf|docx?|pptx?|xlsx?|zip|rar|7z|tar|gz|txt|md|c|cc|cpp|cxx|h|hpp|py|java|go|rs|csv|json)(?:$|[?#])/i;
const DETAIL_URL_RE = /(?:problem|question|detail|program|code|oj|exercise|task|showproblem|problemdetail|questiondetail)/i;

export function isLoginPage(doc: HTMLElement, pageUrl: string): boolean {
  try {
    const parsed = new URL(pageUrl);
    if (/\/indexcs\/simple\.jsp$/i.test(parsed.pathname) || /^\/login(\/|$)/i.test(parsed.pathname)) return true;
  } catch {
    // ignore URL errors
  }
  const form = allElements(doc).find((element) => tagOf(element) === 'form' && hasAnyClassOrId(element, ['loginform']) || tagOf(element) === 'form' && (element.getAttribute('name') ?? '').toLowerCase() === 'loginform');
  if (form) {
    const action = (form.getAttribute('action') ?? '').toLowerCase();
    if (action.includes('login')) return true;
    const names = new Set(allElements(form).map((element) => (element.getAttribute('name') ?? '').toLowerCase()));
    if (names.has('stid') && names.has('pwd')) return true;
  }
  const inputs = allElements(doc).filter((element) => tagOf(element) === 'input');
  const inputNames = new Set(inputs.map((element) => (element.getAttribute('name') ?? '').toLowerCase()));
  return inputNames.has('stid') && inputNames.has('pwd') && inputNames.has('captchacode');
}

export function isMeaningfulPage(doc: HTMLElement): boolean {
  const body = doc.querySelector('body') ?? doc;
  const text = normalizeInlineText(body.textContent ?? '');
  if (text.length >= 20) return true;
  return allElements(doc).some((element) => tagOf(element) === 'a' && (element.getAttribute('href') ?? '').trim().length > 0);
}

export function rawPageTitle(doc: HTMLElement): string {
  const titleEl = doc.querySelector('title');
  const title = cleanText(titleEl?.textContent ?? '');
  return title
    .replace(/\s*[-_|–—]\s*(湖南大学.*|课程作业.*|CourseGrading.*)$/i, '')
    .trim();
}

function parseUrlSafe(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function isSameSiteUrl(url: string, siteOrigin = 'https://cg.hnu.edu.cn'): boolean {
  const parsed = parseUrlSafe(url);
  const site = parseUrlSafe(siteOrigin);
  if (!parsed || !site) return false;
  if (parsed.origin === site.origin) return true;
  return parsed.protocol === 'https:' && parsed.hostname.endsWith('.hnu.edu.cn');
}

function isAssignmentPath(url: string): boolean {
  const parsed = parseUrlSafe(url);
  return Boolean(parsed && /^\/assignment(\/|$)/i.test(parsed.pathname));
}

function hasActionUrl(url: string): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return true;
  return NAV_ACTION_RE.test(`${parsed.pathname}${parsed.search}`);
}

function isPageNumberUrl(url: string): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  for (const key of parsed.searchParams.keys()) {
    if (/^(page|pageno|pagenum|pageindex|curpage|pageid)$/i.test(key)) return true;
  }
  return false;
}

function hasQueryKey(url: string, keys: RegExp): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  for (const key of parsed.searchParams.keys()) {
    if (keys.test(key)) return true;
  }
  return false;
}

function isAttachmentUrl(url: string): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  return ATTACHMENT_EXT_RE.test(parsed.pathname) || /\/download|\/attach|\/file\//i.test(parsed.pathname);
}

function isDetailLikeUrl(url: string): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  if (DETAIL_URL_RE.test(parsed.pathname)) return true;
  return hasQueryKey(url, /^(problemid|questionid|programid|ojid|problem_id|question_id)$/i);
}

function isXijiAssignmentEntryUrl(url: string): boolean {
  const parsed = parseUrlSafe(url);
  if (!parsed) return false;
  if (!/^\/assignment\/index\.jsp$/i.test(parsed.pathname)) return false;
  return Boolean(xijiAssignId(url));
}

function xijiAssignId(url: string): string {
  const parsed = parseUrlSafe(url);
  return parsed?.searchParams.get('assignID')?.trim() ?? '';
}

function isSameXijiAssignmentPage(left: string, right: string): boolean {
  const leftId = xijiAssignId(left);
  const rightId = xijiAssignId(right);
  return Boolean(leftId && rightId && leftId === rightId && /\/assignment\/index\.jsp$/i.test(parseUrlSafe(left)?.pathname ?? ''));
}

export function classifyLinkText(text: string): boolean {
  return /^(详细|提交|删除|编辑|查看|下载|返回|上一题|下一题|首页|末页|上一页|下一页|更多|进入)$/.test(text.trim());
}

function anchorText(anchor: HTMLElement): string {
  return normalizeInlineText(anchor.getAttribute('title') || anchor.textContent || anchor.getAttribute('aria-label') || '');
}

export function extractLinks(doc: HTMLElement, pageUrl: string): ExtractedLink[] {
  const links: ExtractedLink[] = [];
  const seen = new Set<string>();
  for (const element of allElements(doc)) {
    if (tagOf(element) !== 'a') continue;
    const href = element.getAttribute('href');
    if (!href || href.trim().startsWith('#') || /^javascript:/i.test(href.trim())) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url) continue;
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ url, text: anchorText(element), className: classNameOf(element) });
  }
  return links;
}

export function extractNavigationLinks(doc: HTMLElement, pageUrl: string, siteOrigin = 'https://cg.hnu.edu.cn'): AssignmentLink[] {
  const links: AssignmentLink[] = [];
  const seen = new Set<string>();
  for (const link of extractLinks(doc, pageUrl)) {
    if (!isSameSiteUrl(link.url, siteOrigin)) continue;
    if (!isAssignmentPath(link.url)) continue;
    if (isAttachmentUrl(link.url) || isPageNumberUrl(link.url) || hasActionUrl(link.url)) continue;
    // CourseGrading assignment entries are `/assignment/index.jsp?...&assignID=...` links. Their text is
    // often just “查看/进入/详细”, which must not be filtered out as generic action text.
    const assignmentEntry = isXijiAssignmentEntryUrl(link.url);
    if (!assignmentEntry && link.text && classifyLinkText(link.text)) continue;
    if (isDetailLikeUrl(link.url) && !assignmentEntry) continue;
    if (urlKey(link.url) === urlKey(pageUrl)) continue;
    if (assignmentEntry && isSameXijiAssignmentPage(link.url, pageUrl)) continue;
    const key = urlKey(link.url);
    if (seen.has(key)) continue;
    if (/logout|exit|返回|退出|首页/.test(link.text)) continue;
    seen.add(key);
    links.push({ url: link.url, label: link.text || `作业 ${links.length + 1}` });
  }
  return links;
}

interface XijiProblemInfo {
  typeKey: string;
  category: string;
  label: string;
  order: number;
  /** Original file name casing used by the server (case-sensitive paths). */
  pageName: string;
}

const XIJI_PROBLEM_TYPES: Record<string, XijiProblemInfo> = {
  'singleoptionlist.jsp': { typeKey: 'single', category: '单选题', label: '单选题', order: -2, pageName: 'singleOptionList.jsp' },
  'optionlist.jsp': { typeKey: 'multiple', category: '多选题', label: '多选题', order: -1, pageName: 'optionList.jsp' },
  'programlist.jsp': { typeKey: 'program', category: '编程题', label: '编程题', order: 0, pageName: 'programList.jsp' },
  'programlist_ce.jsp': { typeKey: 'ce', category: '编程题', label: '在线编程题', order: 1, pageName: 'programList_ce.jsp' },
  'programfillgaplist.jsp': { typeKey: 'gap', category: '程序填空题', label: '程序填空题', order: 2, pageName: 'programFillGapList.jsp' },
  'programwithinterfacelist.jsp': { typeKey: 'interface', category: '编程题（接口实现）', label: '接口实现题', order: 3, pageName: 'programWithInterfaceList.jsp' },
  'fileuploadlist.jsp': { typeKey: 'fileupload', category: '文件上传题', label: '文件上传题', order: 4, pageName: 'fileUploadList.jsp' }
};

function xijiProblemFromUrl(url: string, inheritedAssignId = ''): { info: XijiProblemInfo; proNum: string; assignID: string } | null {
  const parsed = parseUrlSafe(url);
  if (!parsed) return null;
  const fileName = parsed.pathname.split('/').pop()?.toLowerCase() ?? '';
  const info = XIJI_PROBLEM_TYPES[fileName];
  if (!info) return null;
  const proNum = (parsed.searchParams.get('proNum') ?? '').trim();
  if (!/^\d+$/.test(proNum)) return null;
  const assignID = (parsed.searchParams.get('assignID') ?? '').trim() || inheritedAssignId;
  if (assignID && !/^\d+$/.test(assignID)) return null;
  return { info, proNum, assignID };
}

function xijiNearbyRowText(anchor: HTMLElement): string {
  let cursor: HTMLElement | null = anchor.parentNode as HTMLElement | null;
  for (let depth = 0; cursor && depth < 5; depth += 1) {
    const tag = tagOf(cursor);
    const text = normalizeInlineText(cursor.textContent ?? '');
    if ((tag === 'tr' || tag === 'li' || tag === 'dd' || tag === 'div' || tag === 'p') && text.length >= 2 && text.length <= 260) {
      return text;
    }
    cursor = cursor.parentNode as HTMLElement | null;
  }
  return '';
}

function cleanXijiProblemTitle(raw: string): string {
  return normalizeInlineText(raw)
    .replace(/\b(?:详细|查看|进入|提交|编辑|删除|开始|继续)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * CourseGrading (希冀) assignment pages list programming problems via links such as
 * `/assignment/programList.jsp?proNum=1&assignID=53`; programFillGapList / programWithInterfaceList / programList_ce
 * use the same query shape. The same URL strings also appear in inline scripts, so scan both anchors and raw HTML.
 */
export function extractXijiProblemLinks(doc: HTMLElement, pageUrl: string): QuestionListEntry[] {
  const pageParsed = parseUrlSafe(pageUrl);
  const pageAssignId = pageParsed?.searchParams.get('assignID')?.trim() ?? '';
  const byKey = new Map<string, { info: XijiProblemInfo; proNum: string; assignID: string; anchorTitle: string; rowText: string }>();

  for (const element of allElements(doc)) {
    if (tagOf(element) !== 'a') continue;
    const href = element.getAttribute('href');
    if (!href || /^javascript:/i.test(href.trim()) || href.trim().startsWith('#')) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url || !isSameSiteUrl(url)) continue;
    const problem = xijiProblemFromUrl(url, pageAssignId);
    if (!problem || !problem.assignID) continue;
    if (pageAssignId && problem.assignID !== pageAssignId) continue;
    const key = `${problem.info.typeKey}:${problem.proNum}`;
    const text = anchorText(element);
    const anchorTitle = !classifyLinkText(text) ? cleanXijiProblemTitle(text) : '';
    const rowText = xijiNearbyRowText(element);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.anchorTitle && anchorTitle) existing.anchorTitle = anchorTitle;
      if (!existing.rowText && rowText) existing.rowText = rowText;
    } else {
      byKey.set(key, { ...problem, anchorTitle, rowText });
    }
  }

  const html = String((doc as unknown as { outerHTML?: string }).outerHTML ?? '');
  const regex = /(singleOptionList|optionList|programList_ce|programList|programFillGapList|programWithInterfaceList|fileUploadList)\.jsp\?([^"'\s<>]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const fileName = `${match[1]}.jsp`.toLowerCase();
    const info = XIJI_PROBLEM_TYPES[fileName];
    if (!info) continue;
    const query = new URLSearchParams(match[2].replace(/&amp;/gi, '&').split('#')[0]);
    const proNum = (query.get('proNum') ?? '').trim();
    const assignID = (query.get('assignID') ?? '').trim() || pageAssignId;
    if (!/^\d+$/.test(proNum) || !/^\d+$/.test(assignID)) continue;
    if (pageAssignId && assignID !== pageAssignId) continue;
    const key = `${info.typeKey}:${proNum}`;
    if (!byKey.has(key)) byKey.set(key, { info, proNum, assignID, anchorTitle: '', rowText: '' });
  }

  return [...byKey.values()]
    .sort((a, b) => a.info.order - b.info.order || Number(a.proNum) - Number(b.proNum) || a.info.typeKey.localeCompare(b.info.typeKey))
    .map((problem) => {
      const fallbackTitle = `${problem.info.label} ${problem.proNum}`;
      let rawTitle = problem.anchorTitle;
      if (!rawTitle && problem.rowText) rawTitle = cleanXijiProblemTitle(problem.rowText);
      if (rawTitle.length > 180) rawTitle = rawTitle.slice(0, 180);
      const { title, number } = numberFromTitle(rawTitle || fallbackTitle);
      return {
        title: (title || fallbackTitle).slice(0, 200),
        number: number ?? problem.proNum,
        questionUrl: normalizeUrl(`/assignment/${problem.info.pageName}?proNum=${problem.proNum}&assignID=${problem.assignID}`, pageUrl) ?? pageUrl,
        category: problem.info.category,
        rowText: problem.rowText
      } satisfies QuestionListEntry;
    });
}

function inlineQuizForms(doc: HTMLElement): HTMLElement[] {
  return allElements(doc).filter((element) => {
    if (tagOf(element) !== 'form') return false;
    const name = element.getAttribute('name') ?? '';
    const action = element.getAttribute('action') ?? '';
    return /^answerForm/i.test(name) || /stuAnswerHandler\.jsp/i.test(action);
  });
}

function inlineQuizPid(form: HTMLElement, index: number): string {
  for (const element of allElements(form)) {
    if (tagOf(element) !== 'input') continue;
    if ((element.getAttribute('name') ?? '').toLowerCase() !== 'problemid') continue;
    const value = (element.getAttribute('value') ?? '').trim();
    if (value) return value;
  }
  const name = form.getAttribute('name') ?? '';
  const suffix = name.replace(/^answerForm/i, '').trim();
  return suffix || String(index + 1);
}

interface InlineQuizAnalysis {
  type: QuestionType;
  category: string;
  options: QuestionOption[];
  stem: string;
  fullText: string;
}

function analyzeInlineQuizForm(form: HTMLElement, pageUrl: string): InlineQuizAnalysis {
  // Let htmlToStructuredText turn real <br> and block boundaries into newlines. Pre-replacing
  // <br> with text newlines would collapse every option into one line: the HTML renderer
  // normalizes whitespace (including newlines) inside text nodes.
  const text = htmlToStructuredText(form, { baseUrl: pageUrl });
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const options: QuestionOption[] = [];
  const stemLines: string[] = [];
  let firstOptionSeen = false;
  for (const line of lines) {
    const optionMatch = line.match(/^[（(]?\s*([A-Fa-fＡ-Ｆａ-ｆ])\s*[)）]?\s*[.．、:：]\s*(.+)$/);
    if (optionMatch) {
      firstOptionSeen = true;
      let key = optionMatch[1];
      const code = key.charCodeAt(0);
      if (code >= 0xff21 && code <= 0xff26) key = String.fromCharCode(code - 0xfee0);
      else if (code >= 0xff41 && code <= 0xff5a) key = String.fromCharCode(code - 0xfee0);
      const textValue = optionMatch[2].trim();
      if (textValue && !options.some((option) => option.key.toUpperCase() === key.toUpperCase())) {
        options.push({ key: key.toUpperCase(), text: textValue });
      }
    } else if (!firstOptionSeen && !/^(单选题|多选题|判断题|填空题|题目|题型)[:：]?$/.test(line)) {
      stemLines.push(line);
    }
  }

  const inputs = allElements(form).filter((element) => tagOf(element) === 'input');
  const radioInputs = inputs.filter((element) => (element.getAttribute('type') ?? '').toLowerCase() === 'radio');
  const hasCheckbox = inputs.some((element) => (element.getAttribute('type') ?? '').toLowerCase() === 'checkbox');
  // CourseGrading judge forms use `name="answer"` radios with true/false values; choice forms use answer1..N.
  const hasJudgeRadios = radioInputs.some((element) => {
    const name = (element.getAttribute('name') ?? '').trim().toLowerCase();
    const value = (element.getAttribute('value') ?? '').trim().toLowerCase();
    return name === 'answer' || /^(true|false|正确|错误|对|错|t|f)$/.test(value);
  });
  const stem = stemLines.join(' ').trim();
  const fullText = (lines.length ? lines.join('\n') : normalizeInlineText(form.textContent ?? '')).trim();

  if (options.length > 0) {
    const multiple = hasCheckbox || /(多选|多项|不定项)/.test(`${stem} ${fullText.slice(0, 300)}`);
    return {
      type: multiple ? 'multiple-choice' : 'single-choice',
      category: multiple ? '多选题' : '单选题',
      options,
      stem,
      fullText
    };
  }
  if (hasJudgeRadios || (radioInputs.length > 0 && /判断|对错/.test(`${stem} ${fullText.slice(0, 200)}`))) {
    return { type: 'true-false', category: '判断题', options: [], stem, fullText };
  }
  if (radioInputs.length > 0) {
    return { type: 'single-choice', category: '单选题', options: [], stem, fullText };
  }
  return { type: 'fill-blank', category: '填空题', options: [], stem, fullText };
}

function inlineQuizEntriesFromDoc(doc: HTMLElement, pageUrl: string): QuestionListEntry[] {
  const baseUrl = pageUrl.replace(/#.*$/, '');
  return inlineQuizForms(doc).map((form, index) => {
    const pid = inlineQuizPid(form, index);
    const analysis = analyzeInlineQuizForm(form, pageUrl);
    const stemShort = analysis.stem.replace(/\s+/g, ' ').trim().slice(0, 48) || analysis.category;
    return {
      title: `第${index + 1}题 ${stemShort}`.slice(0, 100),
      number: String(index + 1),
      questionUrl: `${baseUrl}#cg-quiz-${encodeURIComponent(pid)}`,
      category: analysis.category,
      rowText: analysis.fullText.slice(0, 300),
      inlineQuiz: { index, pid }
    } satisfies QuestionListEntry;
  });
}

function tableCategory(table: HTMLElement): string {
  const candidates: string[] = [];
  let cursor: HTMLElement | null = table;
  for (let i = 0; i < 4 && cursor; i += 1) {
    let sibling = cursor.previousElementSibling;
    let steps = 0;
    while (sibling && steps < 4) {
      const tag = tagOf(sibling);
      const cls = classNameOf(sibling);
      const text = normalizeInlineText(sibling.textContent ?? '');
      if (
        text &&
        text.length <= 80 &&
        (hasAnyClassOrId(sibling, ['add-style-title', 'category', 'problem-type', 'question-type', 'type-title', 'group-title']) ||
          /^(h[1-6]|legend|caption)$/.test(tag))
      ) {
        candidates.push(text);
        break;
      }
      sibling = sibling.previousElementSibling;
      steps += 1;
    }
    if (candidates.length) break;
    cursor = cursor.parentNode;
  }
  return candidates[0] ?? '';
}

function isDetailAnchor(anchor: HTMLElement, url: string): boolean {
  const text = anchorText(anchor);
  if (/^详细/.test(text)) return true;
  const cls = classNameOf(anchor);
  return cls.includes('detail') && text.length <= 12;
}

function candidateRowAnchors(row: HTMLElement, pageUrl: string): Array<{ anchor: HTMLElement; url: string }> {
  const anchors: Array<{ anchor: HTMLElement; url: string }> = [];
  for (const element of allElements(row)) {
    if (tagOf(element) !== 'a') continue;
    const href = element.getAttribute('href');
    if (!href || /^javascript:/i.test(href.trim())) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url) continue;
    anchors.push({ anchor: element, url });
  }
  return anchors;
}

function numberFromTitle(title: string): { title: string; number?: string } {
  const match = title.match(/^\s*((?:第\s*\d+\s*题)|(?:\d+(?:\.\d+)*)|(?:[A-Za-z]\d*))\s*[.、．:：\-—]?\s+(.+)$/);
  if (match && match[2].trim().length > 0) {
    return { title: match[2].trim(), number: match[1].replace(/\s+/g, '') };
  }
  return { title: title.trim() };
}

function rowsFromTable(table: HTMLElement, pageUrl: string, category: string): QuestionListEntry[] {
  const items: QuestionListEntry[] = [];
  for (const row of allElements(table).filter((element) => tagOf(element) === 'tr')) {
    const cells = elementChildren(row).filter((element) => tagOf(element) === 'td' || tagOf(element) === 'th');
    if (cells.length === 0) continue;
    const anchors = candidateRowAnchors(row, pageUrl);
    if (anchors.length === 0) continue;
    const detail = anchors.find(({ anchor, url }) => isDetailAnchor(anchor, url) && !isAttachmentUrl(url));
    const nonDetail = anchors.filter(
      ({ anchor, url }) =>
        !isDetailAnchor(anchor, url) &&
        !isAttachmentUrl(url) &&
        !hasActionUrl(url) &&
        !isXijiAssignmentEntryUrl(url) &&
        isSameSiteUrl(url)
    );
    const questionAnchor = nonDetail
      .filter(({ url }) => isAssignmentPath(url) || isDetailLikeUrl(url) || /\.jsp$/i.test(parseUrlSafe(url)?.pathname ?? ''))
      .sort((a, b) => anchorText(b.anchor).length - anchorText(a.anchor).length)[0];
    const primary = questionAnchor ?? nonDetail[0] ?? detail;
    if (!primary) continue;
    if (!isAssignmentPath(primary.url) && !isDetailLikeUrl(primary.url) && !detail) continue;
    // A table on an index/course page may list assignments rather than questions.
    // Require question-specific evidence before treating a table as a question list.
    if (!detail && !isDetailLikeUrl(primary.url) && !category) continue;
    if (/^(返回|上一页|下一页|首页|提交|删除)$/.test(anchorText(primary.anchor))) continue;

    let title = questionAnchor ? anchorText(questionAnchor.anchor) : '';
    if (!title) {
      const firstCell = cells[0] ? normalizeInlineText(cells[0].textContent ?? '') : '';
      title = firstCell.replace(/\s*(详细|提交|删除|编辑|查看)\s*$/g, '').trim();
    }
    if (!title) title = `题目 ${items.length + 1}`;
    const { title: cleanTitle, number } = numberFromTitle(title);
    const rowText = normalizeInlineText(row.textContent ?? '').slice(0, 300);
    const questionUrl = questionAnchor?.url ?? detail?.url ?? primary.url;
    const detailUrl = detail?.url && urlKey(detail.url) !== urlKey(questionUrl) ? detail.url : undefined;
    if (urlKey(questionUrl) === urlKey(pageUrl) && !detailUrl) continue;
    items.push({
      title: cleanTitle.slice(0, 200),
      number,
      questionUrl,
      detailUrl,
      category: category || undefined,
      rowText
    });
  }
  return items;
}

function fallbackQuestionLinks(doc: HTMLElement, pageUrl: string): QuestionListEntry[] {
  const items: QuestionListEntry[] = [];
  const seen = new Set<string>();
  for (const element of allElements(doc)) {
    if (tagOf(element) !== 'a') continue;
    const href = element.getAttribute('href');
    if (!href || /^javascript:/i.test(href.trim())) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url || !isAssignmentPath(url) || isAttachmentUrl(url) || isPageNumberUrl(url)) continue;
    if (!isDetailLikeUrl(url) || isDetailAnchor(element, url)) continue;
    const text = anchorText(element);
    if (!text || text.length < 2 || classifyLinkText(text)) continue;
    const key = urlKey(url);
    if (seen.has(key)) continue;
    seen.add(key);
    const { title, number } = numberFromTitle(text);
    items.push({ title: title.slice(0, 200), number, questionUrl: url, rowText: text });
  }
  return items.length >= 2 ? items : [];
}

function extractTableQuestionItems(doc: HTMLElement, pageUrl: string): { items: QuestionListEntry[]; categories: string[]; tables: number } {
  const items: QuestionListEntry[] = [];
  const categories: string[] = [];
  const seenRows = new Set<string>();
  let tablesWithItems = 0;
  for (const table of allElements(doc).filter((element) => tagOf(element) === 'table')) {
    const category = tableCategory(table);
    const rows = rowsFromTable(table, pageUrl, category);
    if (rows.length === 0) continue;
    const before = items.length;
    for (const row of rows) {
      const key = `${urlKey(row.questionUrl)}|${urlKey(row.detailUrl ?? row.questionUrl)}|${row.title}`;
      if (seenRows.has(key)) continue;
      seenRows.add(key);
      items.push(row);
    }
    if (items.length > before) {
      tablesWithItems += 1;
      if (category && !categories.includes(category)) categories.push(category);
    }
  }
  return { items, categories, tables: tablesWithItems };
}

function hasQuestionDetailMarkers(doc: HTMLElement): boolean {
  return allElements(doc).some((element) => {
    const tag = tagOf(element);
    if (tag === 'textarea' && !hasAnyClassOrId(element, ['search', 'comment'])) return true;
    if (tag === 'input' && ['radio', 'checkbox'].includes((element.getAttribute('type') ?? '').toLowerCase())) return true;
    return hasAnyClassOrId(element, ['codemirror', 'cm-content', 'ace_editor', 'monaco-editor', 'cgproblem', 'problemcontent', 'question-content', 'answer-area']);
  });
}

function isKnownQuestionUrl(pageUrl: string): boolean {
  const parsed = parseUrlSafe(pageUrl);
  if (!parsed) return false;
  if (/\/assignment\/(?:problem|question|detail|program|showproblem|oj|singleoptionlist|optionlist|fileuploadlist)/i.test(parsed.pathname)) return true;
  return hasQueryKey(pageUrl, /^(problemid|questionid|programid|ojid|problem_id|question_id)$/i);
}

const GENERIC_ASSIGNMENT_TITLES = /^(?:作业列表|课程作业|作业|题目列表|课程列表|返回|首页|学生端|课程作业系统|作业详情|作业信息|我的作业|当前作业|题目详情)$/;

function isBadAssignmentTitle(label: string): boolean {
  return GENERIC_ASSIGNMENT_TITLES.test(label) || /^(?:总分|作业满分|满分|分值)\s*[:：]/.test(label) || /^共\s*\d+\s*题/.test(label);
}

export function pickAssignmentTitle(doc: HTMLElement, pageTitle: string): string {
  const candidates: string[] = [];
  for (const element of allElements(doc)) {
    const cls = classNameOf(element);
    if (!/(^|\s)breadcrumb-item(\s|$)/.test(cls) || !/(^|\s)(active|current)(\s|$)/.test(cls)) continue;
    const label = normalizeInlineText(element.textContent ?? '');
    if (label.length >= 2 && label.length <= 120 && !isBadAssignmentTitle(label) && !candidates.includes(label)) {
      candidates.push(label);
    }
  }
  for (const element of allElements(doc)) {
    const cls = classNameOf(element);
    const id = idOf(element);
    const tag = tagOf(element);
    if (hasAnyClassOrId(element, ['add-style-title', 'category-title', 'type-title'])) continue;
    const label = normalizeInlineText(element.textContent ?? '');
    if (!label || label.length < 2 || label.length > 120) continue;
    const isTitleClass = /(assignment-title|chapter-title|page-title|card-title|problem-list-title|list-title)/.test(cls) || /(assignmenttitle|chaptertitle|pagetitle)/.test(id);
    if (isTitleClass) {
      candidates.push(label);
      continue;
    }
    if ((tag === 'h1' || tag === 'h2' || tag === 'h3') && !hasAnyClassOrId(element, ['site', 'logo', 'nav', 'masthead'])) {
      if (!candidates.some((item) => item === label)) candidates.push(label);
    }
  }
  for (const active of allElements(doc)) {
    const cls = classNameOf(active);
    if (/list-group-item|nav-link|menu-item/.test(cls) && ((cls.split(/\s+/).includes('active')) || /current|selected|on/.test(cls))) {
      const label = normalizeInlineText(active.textContent ?? '');
      if (label && label.length >= 2 && label.length <= 120) candidates.unshift(label);
    }
  }
  const unique = candidates.filter((item, index) => Boolean(item) && candidates.indexOf(item) === index);
  const preferred = unique.find((item) => !isBadAssignmentTitle(item));
  return (preferred || (pageTitle && !isBadAssignmentTitle(pageTitle) ? pageTitle : '未命名作业')).slice(0, 200);
}

export function detectCourseName(doc: HTMLElement, pageUrl: string): string | undefined {
  const patterns = [
    /(?:课程名称|课程名|当前课程|所属课程)\s*[：:]\s*([^\n\r]{2,60})/,
    /课程[：:]\s*([^\n\r]{2,60})/
  ];
  for (const element of allElements(doc)) {
    const cls = classNameOf(element);
    const id = idOf(element);
    if (!/(course-name|coursename|course-title|coursetitle)/.test(cls + id)) continue;
    const text = normalizeInlineText(element.textContent ?? '');
    if (text && text.length <= 80) return text.replace(/^课程(名称)?[：:]\s*/, '');
  }
  for (const select of allElements(doc).filter((element) => tagOf(element) === 'select')) {
    const name = `${select.getAttribute('name') ?? ''} ${select.getAttribute('id') ?? ''}`.toLowerCase();
    if (!name.includes('course')) continue;
    const selected = allElements(select).find((option) => tagOf(option) === 'option' && option.getAttribute('selected') !== undefined);
    const text = normalizeInlineText(selected?.textContent ?? '');
    if (text && text.length <= 80) return text;
  }
  const pageText = normalizeInlineText((doc.querySelector('body') ?? doc).textContent ?? '').slice(0, 3000);
  for (const pattern of patterns) {
    const match = pageText.match(pattern);
    if (match?.[1]) {
      const value = match[1].split(/\s{2,}/)[0].replace(/\s*(退出|登录|首页|作业列表).*$/, '').trim();
      if (value.length >= 2 && value.length <= 60) return value;
    }
  }
  return undefined;
}

function knownContentCandidates(doc: HTMLElement): HTMLElement[] {
  return allElements(doc).filter((element) =>
    hasAnyClassOrId(element, [
      'cgproblemcontentclass',
      'problemcontent',
      'problem-content',
      'problem_content',
      'question-content',
      'questioncontent',
      'problemstatement',
      'problem-statement',
      'problem-description',
      'question-description',
      'markdown-body',
      'content-body'
    ]) || /^(problemcontent|questioncontent|problemcontentwrap)$/.test(idOf(element))
  );
}

function xijiDescriptionRoot(doc: HTMLElement): HTMLElement | null {
  const candidates = allElements(doc).filter((element) => {
    const id = idOf(element).toLowerCase();
    const cls = classNameOf(element).toLowerCase();
    return id.includes('description-content') || cls.includes('description-content');
  });
  return candidates.find((element) => normalizeInlineText(element.textContent ?? '').length >= 5) ?? null;
}

/**
 * CourseGrading problem pages keep the statement inside `#cgcontainerID .col-10`, between the
 * breadcrumb navigation and the first horizontal rule. Collect those siblings so the page chrome is not
 * mistaken for the statement.
 */
function xijiColContentRoot(doc: HTMLElement): HTMLElement | null {
  const candidates = allElements(doc).filter((element) => classNameOf(element).split(/\s+/).includes('col-10'));
  for (const candidate of candidates) {
    const nav = allElements(candidate).find(
      (element) => tagOf(element) === 'nav' && /breadcrumb/i.test(element.getAttribute('aria-label') ?? '')
    );
    if (!nav) continue;
    let cursor = nav.nextElementSibling as HTMLElement | null;
    const parts: string[] = [];
    let guard = 0;
    while (cursor && tagOf(cursor) !== 'hr' && guard < 80) {
      guard += 1;
      const tag = tagOf(cursor);
      if (tag === 'script' || tag === 'style' || tag === 'noscript') {
        cursor = cursor.nextElementSibling as HTMLElement | null;
        continue;
      }
      const html = String((cursor as unknown as { outerHTML?: string }).outerHTML ?? '').trim();
      const text = normalizeInlineText(cursor.textContent ?? '');
      if (html && (text.length > 0 || /<(img|pre|code|table|svg)\b/i.test(html))) parts.push(html);
      cursor = cursor.nextElementSibling as HTMLElement | null;
    }
    if (parts.length === 0) continue;
    const combined = parts.join('\n');
    const wrapper = parseHtml(`<div>${combined}</div>`).querySelector('div');
    if (wrapper && normalizeInlineText(wrapper.textContent ?? '').length >= 5) return wrapper;
  }
  return null;
}

/**
 * CourseGrading choice pages (singleOptionList.jsp / optionList.jsp) keep the whole question inside a
 * single `form[name=answerForm...]`. Returning the form keeps the breadcrumb, the "已提交" badge and the
 * "next question" button out of the statement.
 */
function xijiQuizFormRoot(doc: HTMLElement): HTMLElement | null {
  return inlineQuizForms(doc)[0] ?? null;
}

function isInlineQuizFormRoot(root: HTMLElement): boolean {
  if (tagOf(root) !== 'form') return false;
  const name = root.getAttribute('name') ?? '';
  const action = root.getAttribute('action') ?? '';
  return /^answerForm/i.test(name) || /stuAnswerHandler\.jsp/i.test(action);
}

export function findQuestionContentRoot(doc: HTMLElement): HTMLElement | null {
  const descriptionRoot = xijiDescriptionRoot(doc);
  if (descriptionRoot) return descriptionRoot;
  const colRoot = xijiColContentRoot(doc);
  if (colRoot) return colRoot;
  const quizFormRoot = xijiQuizFormRoot(doc);
  if (quizFormRoot) return quizFormRoot;
  const candidates = knownContentCandidates(doc).filter((element) => normalizeInlineText(element.textContent ?? '').length >= 5);
  if (candidates.length > 0) {
    return candidates.sort((a, b) => (b.textContent?.length ?? 0) - (a.textContent?.length ?? 0))[0];
  }
  const fallbackSelectors = ['main', 'article', '.main-content', '#main-content', '.content-wrapper', '.right-content', '#content', '.container', 'body'];
  for (const selector of fallbackSelectors) {
    const element = doc.querySelector(selector);
    if (element && normalizeInlineText(element.textContent ?? '').length >= 10) return element;
  }
  return null;
}

const GENERIC_TITLES = /^(湖南大学.*|课程作业.*|.*教学辅助系统|作业列表|题目列表|作业|首页)$/;

function isGenericQuestionTitle(text: string): boolean {
  return GENERIC_TITLES.test(text) || /^(?:题目|题目详情|题目列表|作业详情|在线编程题|编程题|程序填空题|程序补全题|程序改错题|接口实现题|单选题|多选题|填空题|判断题|选择题)$/.test(text.trim());
}

function breadcrumbQuestionTitle(doc: HTMLElement): string {
  for (const element of allElements(doc)) {
    const cls = classNameOf(element);
    if (!/(^|\s)breadcrumb-item(\s|$)/.test(cls) || !/(^|\s)(active|current)(\s|$)/.test(cls)) continue;
    const text = normalizeInlineText(element.textContent ?? '');
    if (text.length >= 2 && text.length <= 160 && !isGenericQuestionTitle(text)) return text;
  }
  return '';
}

function descriptionQuestionTitle(contentText: string): string {
  const line = contentText.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? '';
  if (!line || line.length > 160 || isGenericQuestionTitle(line)) return '';
  if (/^(?:\d+(?:\.\d+)*|[A-Za-z]\d*)\s*[.、．:：)）]|^第\s*\d+\s*题|^【.+】/.test(line)) return line;
  if (line.length <= 80 && !/[。？！?!；;]/.test(line)) return line;
  return '';
}

export function extractQuestionDetail(html: string, pageUrl: string, fallbackTitle?: string, fallbackCategory?: string): ExtractedQuestionDetail {
  const doc = parseHtml(html);
  return extractQuestionDetailFromDoc(doc, pageUrl, fallbackTitle, fallbackCategory);
}

export function extractQuestionDetailFromDoc(doc: HTMLElement, pageUrl: string, fallbackTitle?: string, fallbackCategory?: string): ExtractedQuestionDetail {
  const pageTitle = rawPageTitle(doc);
  const contentRoot = findQuestionContentRoot(doc);
  const contentText = contentRoot ? postProcessContentText(htmlToStructuredText(contentRoot, { baseUrl: pageUrl }), contentRoot) : '';
  const warnings: string[] = [];

  let title = '';
  for (const element of allElements(doc)) {
    const cls = classNameOf(element);
    const id = idOf(element);
    if (!/(problemtitle|problem-title|problem_title|question-title|questiontitle)/.test(cls + ' ' + id)) continue;
    const text = normalizeInlineText(element.textContent ?? '');
    if (text.length >= 2 && text.length <= 240) {
      title = text;
      break;
    }
  }
  if (!title) title = breadcrumbQuestionTitle(doc);
  if (!title && (xijiDescriptionRoot(doc) || xijiColContentRoot(doc))) title = descriptionQuestionTitle(contentText);
  if (!title) {
    for (const selector of ['h1', 'h2', 'h3', 'h4', 'h5']) {
      const heading = doc.querySelector(selector);
      const text = normalizeInlineText(heading?.textContent ?? '');
      if (text && text.length <= 160 && !isGenericQuestionTitle(text) && !/题型|单选|多选|填空|编程/.test(text)) {
        title = text;
        break;
      }
    }
  }
  if (!title) title = fallbackTitle && fallbackTitle.trim() ? fallbackTitle.trim() : (pageTitle && !GENERIC_TITLES.test(pageTitle) ? pageTitle : '未命名题目');
  const numbered = numberFromTitle(title);
  if (numbered.number) title = numbered.title;

  let category = fallbackCategory?.trim() ?? '';
  if (!category) {
    const match = normalizeInlineText((doc.querySelector('body') ?? doc).textContent ?? '').slice(0, 4000).match(/(?:题型|题目类型)\s*[：:]\s*([^\n]{1,24})/);
    if (match?.[1]) category = match[1].trim();
  }

  const options = extractOptions(doc, contentRoot);
  const isFileUploadPage = /\/assignment\/fileuploadlist\.jsp$/i.test(parseUrlSafe(pageUrl)?.pathname ?? '') || /文件上传|附件上传|上传文件|文件提交/.test(category);
  if (isFileUploadPage && !category) category = '文件上传题';
  const inferred = isFileUploadPage ? 'file-upload' : inferQuestionType(category, title, contentText, options, doc);
  const type = inferred;
  const delivery: DeliveryType = type === 'file-upload' ? 'zip' : isCodeType(type) ? 'cpp' : 'txt';

  let blankCount = countBlanks(contentText, doc, type);
  const codeTemplate = type === 'file-upload' ? '' : extractCodeTemplate(doc);
  const gapMarkerCount = (codeTemplate.match(/\/\*__GAP\d+__\*\//g) ?? []).length;
  if (type === 'code-fill' && gapMarkerCount > blankCount) blankCount = gapMarkerCount;
  const requiredLanguage = detectRequiredLanguage(doc, contentText, title, codeTemplate, type);

  if (type === 'fill-blank' && blankCount === 0) warnings.push('未识别到明确空格数量，生成时会作为填空题处理，请核对空数。');
  if ((type === 'single-choice' || type === 'multiple-choice') && options.length === 0) warnings.push('未解析出选项，生成时请对照题目原文。');
  if (!contentRoot) warnings.push('未识别到明确的题干区域，已使用页面主要内容，请核对题目文本。');
  if (!contentText) warnings.push('未解析到题干文本，可能页面结构特殊。');
  if (requiredLanguage && requiredLanguage !== 'cpp' && delivery === 'cpp') {
    warnings.push(`题目可能要求 ${languageLabel(requiredLanguage)}，本应用统一交付 C++ 代码（请自行确认是否符合课程要求）。`);
  }
  if (type === 'unknown') warnings.push('题型未能自动识别，默认按文本题交付，请核对交付类型。');
  if (codeTemplate) {
    // Keep sample data and templates separated; nothing else to do here.
  }

  const attachmentLinks = extractAttachmentLinks(doc, contentRoot, pageUrl);
  const images = contentRoot ? extractImages(contentRoot, pageUrl) : [];

  return {
    title: title.slice(0, 240),
    number: numbered.number,
    type,
    category: category || undefined,
    delivery,
    contentText,
    options,
    blankCount,
    codeTemplate,
    requiredLanguage,
    attachmentLinks,
    images,
    warnings,
    sourceUrl: pageUrl
  };
}

export function extractInlineQuizQuestion(
  doc: HTMLElement,
  pageUrl: string,
  index: number,
  pid?: string,
  fallbackTitle?: string
): ExtractedQuestionDetail | null {
  const forms = inlineQuizForms(doc);
  if (forms.length === 0) return null;
  let formIndex = -1;
  if (pid) formIndex = forms.findIndex((form, position) => inlineQuizPid(form, position) === pid);
  if (formIndex < 0) formIndex = Number.isInteger(index) && index >= 0 && index < forms.length ? index : -1;
  if (formIndex < 0) return null;

  const form = forms[formIndex];
  const analysis = analyzeInlineQuizForm(form, pageUrl);
  const fallback = fallbackTitle?.trim() || `第${formIndex + 1}题 ${analysis.stem.replace(/\s+/g, ' ').slice(0, 48) || analysis.category}`;
  let title = fallback;
  let number = String(formIndex + 1);
  const prefix = title.match(/^第\s*(\d+)\s*题\s*/);
  if (prefix) {
    number = prefix[1];
    title = title.slice(prefix[0].length).trim() || analysis.category;
  }
  const numbered = numberFromTitle(title);
  if (numbered.number) {
    const numeric = numbered.number.match(/\d+/)?.[0];
    if (numeric) number = numeric;
    title = numbered.title;
  }

  const isFill = analysis.type === 'fill-blank';
  const delivery: DeliveryType = isCodeType(analysis.type) ? 'cpp' : 'txt';
  const codeTemplate = isFill ? extractCodeTemplate(form) : '';
  const gapMarkerCount = (codeTemplate.match(/\/\*__GAP\d+__\*\//g) ?? []).length;
  const baseBlankCount = isFill ? countBlanks(analysis.fullText, form, analysis.type) : 0;
  const blankCount = isFill ? Math.max(1, baseBlankCount, gapMarkerCount) : 0;
  const requiredLanguage = detectRequiredLanguage(form, analysis.fullText, title, codeTemplate, analysis.type);
  const warnings: string[] = [];
  if ((analysis.type === 'single-choice' || analysis.type === 'multiple-choice') && analysis.options.length === 0) {
    warnings.push('未解析出选项，生成时请对照题目原文。');
  }
  if (!analysis.fullText) warnings.push('未解析到题干文本，可能页面结构特殊。');
  if (requiredLanguage && requiredLanguage !== 'cpp' && delivery === 'cpp') {
    warnings.push(`题目可能要求 ${languageLabel(requiredLanguage)}，本应用统一交付 C++ 代码（请自行确认是否符合课程要求）。`);
  }

  return {
    title: (title || fallback).slice(0, 240),
    number,
    type: analysis.type,
    category: analysis.category,
    delivery,
    contentText: analysis.fullText,
    options: analysis.options,
    blankCount,
    codeTemplate,
    requiredLanguage,
    attachmentLinks: extractAttachmentLinks(form, form, pageUrl),
    images: extractImages(form, pageUrl),
    warnings,
    sourceUrl: pageUrl
  };
}

function isOptionLine(line: string): boolean {
  return /^[（(]?\s*[A-Fa-fＡ-Ｆａ-ｆ]\s*[)）]?\s*[.．、:：]\s*\S/.test(line);
}

const QUIZ_CONTROL_TOKEN = /(?:已提交|未提交|已保存|未保存|提交并继续下一道题|提交并继续|提交答案|重新作答|开始作答|查看解析|下一道题|下一题|上一题|返回|提交|保存)/g;

function isQuizControlLine(line: string): boolean {
  if (!line.trim()) return false;
  const rest = line.replace(QUIZ_CONTROL_TOKEN, '').replace(/[\s:：|｜·,，。;；\-—/]+/g, '');
  return rest.length === 0;
}

function postProcessContentText(text: string, contentRoot: HTMLElement): string {
  let output = text;
  // Remove common leftovers from page chrome when a broad fallback container was used.
  output = output.replace(/^当前位置[:：][^\n]*\n+/g, '');
  if (isInlineQuizFormRoot(contentRoot)) {
    // The statement is stored above the option rows. Do not duplicate options here and drop the
    // controls that surround them; options are extracted separately as structured data.
    output = output
      .split(/\r?\n/)
      .filter((rawLine) => {
        const line = rawLine.trim();
        if (!line) return true;
        if (isOptionLine(line)) return false;
        if (isQuizControlLine(line)) return false;
        return true;
      })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  }
  return output.trim();
}

function usableOptionKey(raw: string, index: number): string {
  const value = raw.trim().replace(/[.、．:：)）\s]+$/g, '');
  if (value && value.length <= 3 && /^[A-Za-z0-9]+$/.test(value)) return value;
  return String.fromCharCode(65 + index);
}

function extractOptions(doc: HTMLElement, contentRoot: HTMLElement | null): QuestionOption[] {
  const options: QuestionOption[] = [];
  const seen = new Set<string>();
  const labelFor = (id: string): HTMLElement | undefined => {
    if (!id) return undefined;
    return allElements(doc).find((element) => {
      if ((element.getAttribute('for') ?? '') !== id) return false;
      const tag = tagOf(element);
      return tag === 'label' || (tag === 'span' && /form-check-label/.test(classNameOf(element)));
    });
  };
  const inputs = allElements(doc).filter((element) => {
    if (tagOf(element) !== 'input') return false;
    const type = (element.getAttribute('type') ?? '').toLowerCase();
    if (type !== 'radio' && type !== 'checkbox') return false;
    const name = `${element.getAttribute('name') ?? ''} ${element.getAttribute('id') ?? ''}`.toLowerCase();
    if (/search|captcha|filter|sort|remember/.test(name)) return false;
    return true;
  });
  let index = 0;
  for (const input of inputs) {
    const id = input.getAttribute('id') ?? '';
    const label = labelFor(id) ?? input.closest('label') ?? input.closest('li') ?? input.closest('div');
    let text = normalizeInlineText(label?.textContent ?? '');
    if (!text) text = normalizeInlineText(input.getAttribute('aria-label') ?? input.getAttribute('title') ?? '');
    text = text.replace(/^[A-Za-z][.、．:：)）]\s*/, '').trim();
    if (!text) continue;
    const rawKey = input.getAttribute('value') ?? text.match(/^([A-Za-z])[.、．:：)）]/)?.[1] ?? '';
    const key = usableOptionKey(rawKey, index);
    const dedupeKey = `${key}|${text}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    options.push({ key, text });
    index += 1;
  }
  if (options.length === 0) {
    const scope = contentRoot ?? doc;
    const candidates = allElements(scope).filter((element) => {
      const tag = tagOf(element);
      return tag === 'li' || hasAnyClassOrId(element, ['option-item', 'choice-item', 'option']);
    });
    for (const element of candidates) {
      const text = normalizeInlineText(element.textContent ?? '');
      const match = text.match(/^([A-Za-z])[.、．:：)）]\s*(.+)$/);
      if (!match || match[2].trim().length === 0) continue;
      const key = match[1].toUpperCase();
      const optionText = match[2].trim();
      const dedupeKey = `${key}|${optionText}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      options.push({ key, text: optionText });
      if (options.length >= 26) break;
    }
  }
  return options.slice(0, 26);
}

function countBlanks(contentText: string, doc: HTMLElement, type: QuestionType): number {
  let count = 0;
  count = Math.max(count, (contentText.match(/【空】/g) ?? []).length);
  count = Math.max(count, (contentText.match(/\/\*__GAP\d+__\*\//g) ?? []).length);
  count = Math.max(count, (contentText.match(/_{3,}|＿{3,}/g) ?? []).length);
  count = Math.max(count, (contentText.match(/第\s*\d+\s*空/g) ?? []).length);
  count = Math.max(count, (contentText.match(/【\s*】|（\s*）|\(\s*\)/g) ?? []).length);
  const answerNames = new Set<string>();
  for (const input of allElements(doc)) {
    if (tagOf(input) !== 'input') continue;
    const typeAttr = (input.getAttribute('type') ?? 'text').toLowerCase();
    if (!['text', 'number', ''].includes(typeAttr)) continue;
    const name = (input.getAttribute('name') ?? '').toLowerCase();
    if (/^answer\d*$|^blank\d*$|^kong\d*$|^fill\d*$/.test(name)) answerNames.add(name || `answer${answerNames.size + 1}`);
  }
  count = Math.max(count, answerNames.size);
  if (type !== 'fill-blank' && type !== 'code-fill') {
    return Math.min(count, 50);
  }
  return Math.min(count, 50);
}

function languageLabel(lang: string): string {
  const map: Record<string, string> = { cpp: 'C++', c: 'C 语言', python: 'Python', java: 'Java', csharp: 'C#', javascript: 'JavaScript', go: 'Go', rust: 'Rust' };
  return map[lang] ?? lang;
}

function gapNumberFromName(name: string, fallback: number): number {
  const match = name.match(/answer(\d+)/i);
  const value = match ? Number(match[1]) : 0;
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/gi, '&');
}

/**
 * Real CourseGrading programFillGapList.jsp pages render the fixed template inside `#cgsoucecode`
 * as highlighted `code.cgcode` blocks separated by `span.cg_gapwrap` controls. The gap controls
 * contain the student's current answer (both a <pre> mirror and a <textarea>), which must never be
 * treated as part of the template. Replace each whole gap control with a `/*__GAPn__*\/` marker.
 */
function extractCgsSourceGapTemplate(source: HTMLElement): string {
  const parts: string[] = [];
  let gapCount = 0;
  let maxGap = 0;
  let codeSeen = false;
  let pendingGap = 0;

  const walk = (node: Node): void => {
    if (node.nodeType === NodeType.TEXT_NODE) {
      const text = (node as unknown as { textContent?: string }).textContent ?? '';
      if (text.trim()) parts.push(text.replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n'));
      return;
    }
    if (node.nodeType !== NodeType.ELEMENT_NODE) return;
    const element = node as HTMLElement;
    const tag = tagOf(element);
    if (tag === 'input') {
      const name = element.getAttribute('name') ?? '';
      if (/^answer\d+$/i.test(name)) pendingGap = gapNumberFromName(name, 0);
      return;
    }
    if (classNameOf(element).split(/\s+/).includes('cg_gapwrap')) {
      gapCount += 1;
      const textarea = allElements(element).find((child) => tagOf(child) === 'textarea');
      const number = pendingGap > 0 ? pendingGap : gapNumberFromName(textarea?.getAttribute('name') ?? '', gapCount);
      pendingGap = 0;
      maxGap = Math.max(maxGap, number);
      parts.push(`/*__GAP${number}__*/`);
      return;
    }
    if (tag === 'pre' || tag === 'textarea') return;
    if (tag === 'code' && classNameOf(element).split(/\s+/).includes('cgcode')) {
      codeSeen = true;
      parts.push((element.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n'));
      return;
    }
    for (const child of element.childNodes) walk(child);
  };

  for (const child of source.childNodes) walk(child);
  if (!codeSeen || gapCount === 0 || maxGap === 0) return '';
  const template = parts
    .join('')
    .replace(/^\s*\n/, '')
    .replace(/\s+$/, '');
  return template.slice(0, 20000);
}

function extractXijiGapTemplate(doc: HTMLElement): string {
  const source = allElements(doc).find((element) => idOf(element) === 'cgsoucecode');
  if (source) {
    const modern = extractCgsSourceGapTemplate(source);
    if (modern) return modern;
  }
  const form = allElements(doc).find(
    (element) =>
      tagOf(element) === 'form' &&
      ((element.getAttribute('id') ?? '') === 'uploadFORM' || (element.getAttribute('name') ?? '') === 'uploadFORM')
  );
  if (!form) return '';
  const parts: string[] = [];
  let gap = 0;
  let maxGap = 0;
  let codeSeen = false;
  for (const element of allElements(form)) {
    const tag = tagOf(element);
    if (tag === 'code' && classNameOf(element).split(/\s+/).includes('cgcode')) {
      const codeText = (element.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\r\n?/g, '\n');
      if (codeText.trim()) codeSeen = true;
      parts.push(codeText);
    } else if (tag === 'textarea' && /^answer\d*$/i.test(element.getAttribute('name') ?? '')) {
      gap += 1;
      const number = gapNumberFromName(element.getAttribute('name') ?? '', gap);
      maxGap = Math.max(maxGap, number);
      parts.push(`/*__GAP${number}__*/`);
    }
  }
  let template = '';
  if (gap > 0 && codeSeen) {
    template = parts.join('');
  } else if (gap > 0) {
    // Fallback used by the platform when code is not wrapped in code.cgcode: strip the form's
    // controls and keep the remaining text, replacing each answer textarea with its gap marker.
    const raw = String((form as unknown as { outerHTML?: string }).outerHTML ?? '');
    const withMarkers = raw.replace(
      /<textarea\b[^>]*\bname\s*=\s*["']?answer(\d*)["']?[^>]*>[\s\S]*?<\/textarea>/gi,
      (_match, digits: string, offset: number, source: string) => {
        const before = source.slice(0, offset);
        const order = (before.match(/<textarea\b[^>]*\bname\s*=\s*["']?answer\d*["']?/gi) ?? []).length + 1;
        const number = gapNumberFromName(`answer${digits}`, order);
        maxGap = Math.max(maxGap, number);
        return `/*__GAP${number}__*/`;
      }
    );
    if (!withMarkers.includes('/*__GAP')) return '';
    const stripped = withMarkers
      .replace(/<(script|style|select|button)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<(input|button|select|script|style|iframe|img|meta|link)\b[^>]*\/?>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|pre)>/gi, '\n')
      .replace(/<[^>]+>/g, '');
    template = decodeBasicHtmlEntities(stripped);
  }
  if (!template || maxGap === 0) return '';
  return template
    .replace(/\u00a0/g, ' ')
    .replace(/\u3000/g, '  ')
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \t]+/gm, (spaces, offset: number, source: string) => {
      // Keep indentation inside code lines; only drop the outer HTML indentation that bleeds
      // into the first content line and into lines that consist of a single gap marker.
      const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
      const beforeLine = source.slice(0, lineStart);
      if (!beforeLine.trim()) return '';
      const lineEnd = source.indexOf('\n', offset);
      const line = source.slice(offset, lineEnd === -1 ? source.length : lineEnd);
      return /^\/\*__GAP\d+__\*\/\s*$/.test(line) ? '' : spaces;
    })
    .replace(/^\n+|\n+$/g, '')
    .slice(0, 20000);
}

function extractCodeTemplate(doc: HTMLElement): string {
  const xijiTemplate = extractXijiGapTemplate(doc);
  if (xijiTemplate) return xijiTemplate;
  const textareas = allElements(doc).filter((element) => tagOf(element) === 'textarea');
  const cleaned = (text: string) => text.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  const scored = textareas
    .map((area) => {
      const text = cleaned(area.textContent ?? '');
      const meta = `${area.getAttribute('name') ?? ''} ${area.getAttribute('id') ?? ''} ${classNameOf(area)}`.toLowerCase();
      const insideEditor = Boolean(area.closest('.CodeMirror, .cm-editor, .ace_editor, .monaco-editor'));
      let score = 0;
      if (!text.trim()) return { text, score: -1 };
      if (/answer|code|source|program|template|editor/.test(meta)) score += 3;
      if (insideEditor) score += 2;
      if (/search|comment|captcha/.test(meta)) score -= 5;
      if (/(#include|int\s+main|TODO|BEGIN|END|\/\/)/.test(text)) score += 2;
      return { text, score };
    })
    .filter((item) => item.score > 0 && item.text.length > 0)
    .sort((a, b) => b.score - a.score || b.text.length - a.text.length);
  if (scored.length > 0) return scored[0].text.slice(0, 20000);

  const cmContainers = allElements(doc).filter((element) => hasAnyClassOrId(element, ['codemirror', 'cm-content']) || classNameOf(element).includes('codemirror'));
  for (const container of cmContainers) {
    const lines = allElements(container)
      .filter((element) => /codemirror-line|cm-line/.test(classNameOf(element)))
      .map((line) => line.textContent ?? '');
    if (lines.length === 0) {
      const direct = cleaned(container.textContent ?? '');
      if (direct.trim()) return direct.slice(0, 20000);
      continue;
    }
    const code = cleaned(lines.join('\n'));
    if (code.trim()) return code.slice(0, 20000);
  }

  for (const element of allElements(doc)) {
    if (!hasAnyClassOrId(element, ['code-template', 'codetemplate', 'template-code', 'templatecode'])) continue;
    const code = cleaned((element.querySelector('pre') ?? element).textContent ?? '');
    if (code.trim()) return code.slice(0, 20000);
  }
  return '';
}

export function detectRequiredLanguage(
  doc: HTMLElement,
  contentText: string,
  title: string,
  codeTemplate: string,
  type: QuestionType
): string | undefined {
  if (!isCodeType(type)) {
    // Choice/fill questions sometimes ask about C++/Python; do not force a code language.
    const text = `${title}\n${contentText}`.slice(0, 3000);
    if (!/(编程语言|语言要求|编写程序|使用\s*(?:C\+\+|Python|Java))/i.test(text)) return undefined;
  }
  const labelText = allElements(doc)
    .filter((element) => ['label', 'legend', 'strong', 'span', 'div', 'option', 'p'].includes(tagOf(element)))
    .map((element) => normalizeInlineText(element.textContent ?? ''))
    .filter((text) => text.length > 0 && text.length <= 200 && /(语言|language|compiler|编译器|C\+\+|Python|Java|C#|C语言)/i.test(text))
    .slice(0, 80)
    .join('\n');
  const haystack = `${labelText}\n${title}\n${contentText.slice(0, 1500)}`;
  const toLang = (raw: string): string | undefined => {
    const value = raw.trim().toLowerCase();
    if (value === 'c++' || value === 'cpp' || value === 'g++' || value === 'c＋＋') return 'cpp';
    if (value === 'c#') return 'csharp';
    if (value === 'c' || value === 'c语言') return 'c';
    if (value.startsWith('java') && !value.startsWith('javascript')) return 'java';
    if (value.startsWith('javascript')) return 'javascript';
    if (value.startsWith('python')) return 'python';
    if (value.startsWith('go') || value === 'golang') return 'go';
    if (value.startsWith('rust')) return 'rust';
    return undefined;
  };
  const tokens = '(C\\+\\+|C＋＋|CPP|G\\+\\+|C\\s*语言|C#|Java(?:Script)?|Python|Go(?:lang)?|Rust)';
  const patterns = [
    new RegExp(`(?:编程语言|语言要求|语言|language|编译器|compiler)\\s*[：:]?\\s*${tokens}`, 'i'),
    new RegExp(`(?:使用|用|采用)\\s*${tokens}\\s*(?:语言|编写|实现|完成|编程)`, 'i'),
    new RegExp(`${tokens}\\s*(?:语言|程序|代码|实现|编写)`, 'i')
  ];
  for (const pattern of patterns) {
    const match = haystack.match(pattern);
    if (match) {
      const found = toLang(match[1]);
      if (found) return found;
    }
  }
  if (type === 'programming' || type === 'code-fill' || type === 'code-fix') {
    if (/(#include\s*<|int\s+main\s*\(|std::|g\+\+)/.test(codeTemplate) || /(C\+\+|C语言|g\+\+|\.cpp)/i.test(`${title}\n${contentText.slice(0, 800)}`)) {
      return 'cpp';
    }
    if (/^\s*def\s+\w+\s*\(/m.test(codeTemplate)) return 'python';
    if (/#include|int\s+main\s*\(/.test(contentText)) return 'cpp';
  }
  return undefined;
}

export function isCodeType(type: QuestionType): boolean {
  return type === 'programming' || type === 'code-fill' || type === 'code-fix';
}

export function inferQuestionType(
  category: string | undefined,
  title: string,
  contentText: string,
  options: QuestionOption[],
  doc: HTMLElement
): QuestionType {
  const haystack = `${category ?? ''} ${title}`;
  if (/文件上传|附件上传|上传文件|文件提交|附件题/.test(haystack)) return 'file-upload';
  if (/程序填空|代码填空|程序补全|代码补全|补全程序|补全代码|完成程序|程序片段|填空编程/.test(haystack)) return 'code-fill';
  if (/程序改错|代码改错|改错题|纠错|找错/.test(haystack)) return 'code-fix';
  if (/单项选择|单选题|单选|单项选择题/.test(haystack)) return 'single-choice';
  if (/多项选择|多选题|多选|不定项/.test(haystack)) return 'multiple-choice';
  if (/判断题|判断|对错题|对错/.test(haystack)) return 'true-false';
  if (/编程题|程序设计|编程实现|编写程序|编程|函数题|算法设计|算法题|接口实现|接口题/.test(haystack)) return 'programming';
  if (/填空题|填空/.test(haystack)) return 'fill-blank';
  if (/计算题|计算分析/.test(haystack)) return 'calculation';
  if (/简答|问答|论述|名词解释|案例分析|分析题/.test(haystack)) return 'short-answer';
  if (/选择题/.test(haystack)) {
    return /多选|多项|不定项/.test(haystack) ? 'multiple-choice' : 'single-choice';
  }

  const hasEditor = allElements(doc).some((element) => hasAnyClassOrId(element, ['codemirror', 'cm-content', 'ace_editor', 'monaco-editor'])) ||
    allElements(doc).some((element) => tagOf(element) === 'textarea' && !hasAnyClassOrId(element, ['search']));
  const radioInputs = allElements(doc).filter((element) => tagOf(element) === 'input' && (element.getAttribute('type') ?? '').toLowerCase() === 'radio');
  const checkInputs = allElements(doc).filter((element) => tagOf(element) === 'input' && (element.getAttribute('type') ?? '').toLowerCase() === 'checkbox');
  if (hasEditor || /(编写程序|完成程序|实现以下功能|输入格式[\s\S]*输出格式|样例输入[\s\S]*样例输出)/.test(contentText)) {
    if (/(编写|实现).{0,12}(程序|函数|算法)|输入格式|输出格式|样例输入|样例输出/.test(contentText)) return 'programming';
  }
  if (checkInputs.length > 0 && options.length >= 2) return 'multiple-choice';
  if (radioInputs.length > 0 && options.length >= 2) return 'single-choice';
  if (options.length >= 2) return 'single-choice';
  if (/_{3,}|＿{3,}|【\s*】|第\s*\d+\s*空/.test(contentText)) return 'fill-blank';
  if (/^\s*(判断|对错)/.test(title)) return 'true-false';
  if (/简答|论述|分析|说明|解释|比较/.test(title)) return 'short-answer';
  return 'unknown';
}

export function extractAssignmentList(html: string, pageUrl: string): ParsedQuestionList {
  const doc = parseHtml(html);
  return parseAssignmentList(doc, pageUrl);
}

export function parseAssignmentList(doc: HTMLElement, pageUrl: string): ParsedQuestionList {
  const pageTitle = rawPageTitle(doc);
  const title = pickAssignmentTitle(doc, pageTitle);
  const courseName = detectCourseName(doc, pageUrl);
  const xijiItems = extractXijiProblemLinks(doc, pageUrl);
  const quizItems = inlineQuizEntriesFromDoc(doc, pageUrl);
  const { items, categories } = extractTableQuestionItems(doc, pageUrl);
  const merged: QuestionListEntry[] = [];
  const seen = new Set<string>();
  const append = (entries: QuestionListEntry[]): void => {
    for (const entry of entries) {
      // Inline quiz forms on one assignment page share the page URL and are separated by the
      // `#cg-quiz-<pid>` fragment, which urlKey() intentionally drops. Keep that fragment so
      // separate inline questions are never merged into one.
      const key = entry.questionUrl
        ? entry.questionUrl.includes('#cg-quiz-')
          ? entry.questionUrl
          : urlKey(entry.questionUrl)
        : `${entry.title}|${entry.number ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(entry);
    }
  };
  append(xijiItems);
  append(quizItems);
  append(items);
  let finalItems = merged;
  const warnings: string[] = [];
  if (finalItems.length === 0) {
    finalItems = fallbackQuestionLinks(doc, pageUrl);
    if (finalItems.length === 0) {
      warnings.push('未在页面中识别到题目列表。');
    }
  } else if (xijiItems.length === 0 && quizItems.length === 0 && categories.length === 0) {
    warnings.push('未识别到题型分组标题，已根据题目内容推断题型。');
  }
  return { title, courseName, items: finalItems, warnings };
}

export function extractPageClassification(html: string, pageUrl: string, siteOrigin = 'https://cg.hnu.edu.cn'): PageClassification {
  const doc = parseHtml(html);
  const title = rawPageTitle(doc);
  const warnings: string[] = [];
  if (!isMeaningfulPage(doc)) return { kind: 'empty', login: false, title, warnings: ['页面内容为空'] };
  if (isLoginPage(doc, pageUrl)) return { kind: 'login', login: true, title, warnings: [] };

  const list = parseAssignmentList(doc, pageUrl);
  const detailMarkers = hasQuestionDetailMarkers(doc);
  const questionUrl = isKnownQuestionUrl(pageUrl);
  const xijiAssignmentPage = isXijiAssignmentEntryUrl(pageUrl) && Boolean(xijiAssignId(pageUrl));
  const hasInlineQuiz = inlineQuizEntriesFromDoc(doc, pageUrl).length > 0;
  const hasXijiProblems = extractXijiProblemLinks(doc, pageUrl).length > 0;
  if (!questionUrl && (xijiAssignmentPage || hasInlineQuiz || hasXijiProblems)) {
    return {
      kind: 'assignment-list',
      login: false,
      title: list.title,
      courseName: list.courseName ?? detectCourseName(doc, pageUrl),
      questionItems: list.items,
      warnings: list.warnings
    };
  }
  const knownContent = knownContentCandidates(doc).length > 0;
  const tableRows = extractTableQuestionItems(doc, pageUrl).items.length;
  const tableHasDetailRows = tableRows > 0 && list.items.some((item) => item.detailUrl || item.category);
  if (!questionUrl && tableRows > 0 && (tableHasDetailRows || list.items.length >= 2 || detailMarkers === true)) {
    return {
      kind: 'assignment-list',
      login: false,
      title: list.title,
      courseName: list.courseName ?? detectCourseName(doc, pageUrl),
      questionItems: list.items,
      warnings: list.warnings
    };
  }
  if (questionUrl || (knownContent && (detailMarkers || knownContent)) || (detailMarkers && list.items.length === 1)) {
    return { kind: 'question', login: false, title, courseName: detectCourseName(doc, pageUrl), warnings: [] };
  }
  if (!questionUrl && tableRows > 0) {
    return {
      kind: 'assignment-list',
      login: false,
      title: list.title,
      courseName: list.courseName ?? detectCourseName(doc, pageUrl),
      questionItems: list.items,
      warnings: list.warnings
    };
  }
  if (extractNavigationLinks(doc, pageUrl, siteOrigin).length > 0) {
    return { kind: 'index', login: false, title, courseName: detectCourseName(doc, pageUrl), warnings: [] };
  }
  return { kind: 'unknown', login: false, title, warnings: ['无法识别页面类型'] };
}

export function findNextPageUrl(html: string, pageUrl: string): string | null {
  const doc = parseHtml(html);
  for (const element of allElements(doc)) {
    if (tagOf(element) !== 'a') continue;
    const text = normalizeInlineText(element.textContent ?? '');
    const cls = classNameOf(element);
    const aria = (element.getAttribute('aria-label') ?? '').toLowerCase();
    const rel = (element.getAttribute('rel') ?? '').toLowerCase();
    const looksNext = text === '下一页' || text === '下页' || text === '>' || text === '»' || text === '›' || /next/.test(cls) || /next|下一页/.test(aria) || rel === 'next';
    if (!looksNext) continue;
    const href = element.getAttribute('href');
    if (!href || /^javascript:|#$/.test(href.trim())) continue;
    const url = normalizeUrl(href, pageUrl);
    if (!url || urlKey(url) === urlKey(pageUrl)) continue;
    if (isAttachmentUrl(url) || hasActionUrl(url)) continue;
    return url;
  }
  return null;
}

function extractAttachmentLinks(doc: HTMLElement, contentRoot: HTMLElement | null, pageUrl: string): AttachmentLink[] {
  const result: AttachmentLink[] = [];
  const seen = new Set<string>();
  const scopes = [contentRoot, doc].filter((value): value is HTMLElement => Boolean(value));
  for (const scope of scopes) {
    for (const element of allElements(scope)) {
      if (tagOf(element) !== 'a') continue;
      const href = element.getAttribute('href');
      if (!href || /^javascript:/i.test(href.trim())) continue;
      const url = normalizeUrl(href, pageUrl);
      if (!url) continue;
      if (!/^https?:/i.test(url)) continue;
      if (!isSameSiteUrl(url)) continue;
      const text = normalizeInlineText(element.textContent ?? '');
      const parsed = parseUrlSafe(url);
      if (!parsed) continue;
      const isFile = FILE_EXT_RE.test(parsed.pathname);
      const isDownloadRoute = /\/download|\/attach|\/file\//i.test(parsed.pathname);
      const labelSaysAttachment = /附件|下载|资料|文件/.test(text) && !/提交|详细|题目/.test(text);
      if (!isFile && !(isDownloadRoute && (labelSaysAttachment || text.length <= 60)) && !labelSaysAttachment) continue;
      if (isFile && /\.(jsp|html?|asp|aspx|php)$/i.test(parsed.pathname)) continue;
      if (urlKey(url) === urlKey(pageUrl)) continue;
      const key = urlKey(url);
      if (seen.has(key)) continue;
      // Avoid collecting ordinary page navigation anchors just because their label contains "文件".
      if (!isFile && !isDownloadRoute) continue;
      seen.add(key);
      let name = text.replace(/^(下载|附件|资料|文件)\s*[：:]\s*/g, '').replace(/\s*(下载|查看|点击下载)\s*$/g, '').trim();
      if (!name || name.length > 80) {
        name = decodeURIComponent(parsed.pathname.split('/').pop() || `附件-${result.length + 1}`);
      }
      result.push({ url, name });
      if (result.length >= 10) break;
    }
    if (result.length >= 10) break;
  }
  return result;
}

function optionSignature(options: QuestionOption[]): string {
  return options.map((option) => `${option.key}:${option.text}`).join('|');
}

export function buildContentHash(detail: Omit<ExtractedQuestionDetail, 'sourceUrl'> | ExtractedQuestionDetail): string {
  return sha256(
    JSON.stringify({
      title: detail.title,
      number: detail.number ?? '',
      type: detail.type,
      content: detail.contentText,
      options: detail.options,
      blankCount: detail.blankCount,
      codeTemplate: detail.codeTemplate,
      requiredLanguage: detail.requiredLanguage ?? '',
      attachments: detail.attachmentLinks,
      images: detail.images.map((image) => ({ url: image.url, alt: image.alt ?? '' }))
    })
  );
}

export function buildAssignmentHash(questions: Array<{ contentHash: string }>): string {
  return sha256(questions.map((question) => question.contentHash).join('|'));
}

export function makeQuestionId(assignmentUrl: string, questionUrl: string, title: string, number?: string): string {
  return `q_${shortHash(`${urlKey(assignmentUrl)}|${urlKey(questionUrl)}|${number ?? ''}|${title}`, 16)}`;
}

export function makeAssignmentId(assignmentUrl: string): string {
  return `a_${shortHash(urlKey(assignmentUrl), 16)}`;
}

export function optionsDigest(options: QuestionOption[]): string {
  return optionSignature(options);
}

// Expose plain text helpers for tests and debugging.
export { plainText };
