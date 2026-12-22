import type { HTMLElement, Node } from 'node-html-parser';
import type { Assignment, Course } from '../../shared/types';
import { normalizeInlineText, allElements, classNameOf, idOf, tagOf } from './html';
import { SITE_ORIGIN, coursePageUrl, isAllowedSiteUrl } from './constants';
import { makeAssignmentId } from './extract';
import { normalizeUrl, nowIso, urlKey } from '../util';

export interface CourseSeed {
  remoteId: string;
  name: string;
  url: string;
}

export interface AssignmentSeed {
  remoteId: string;
  title: string;
  url: string;
  dueText?: string;
  statusText?: string;
  warnings: string[];
}

const COURSE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const GENERIC_COURSE_NAME_RE = /^(?:课程|课程列表|我的课程|全部课程|当前课程|进入|进入课程|查看|查看课程|选择|选择课程|选课|详情|详细|更多|展开|返回|首页|上一条|下一条|view|enter|open|details?|courses?)$/i;

// “查看 / 进入 / 提交”一类动作文字，以及单独的状态文字，都不能当作作业名称。
const GENERIC_ASSIGNMENT_LABEL_RE =
  /^(?:(?:查看|进入|打开|提交|开始|去|去做|开始作答|开始答题)?\s*(?:作业|作业详情|作业题目|作业列表|题目|答题|作答|完成)?\s*(?:详情|列表)?|详细|详情|未提交|已提交|未完成|已完成|进行中|未开始|已截止|待完成|待批阅|已批阅|view|enter|open|details?|submit|start)$/i;

/** Visible text without control characters and collapsed whitespace. */
function cleanLabel(raw: string | null | undefined, maxLength = 160): string {
  const text = normalizeInlineText(String(raw ?? '').replace(/[\u200b-\u200d\ufeff]/g, ''))
    .replace(/^[\s·•▪▫◦*\-–—>»›→]+/, '')
    .replace(/[\s>»›→]+$/, '')
    .trim();
  return text.length > maxLength ? text.slice(0, maxLength).trim() : text;
}

/** Clean an assignment label from a link or heading. */
export function cleanAssignmentTitle(raw: string | null | undefined): string {
  let label = cleanLabel(raw, 150);
  // Some themes prefix links with “查看：第一章作业”; remove only an explicit action prefix.
  const stripped = label.replace(/^(?:查看|进入|打开)\s*(?:作业)?\s*[：:\-|·]\s*/, '').trim();
  if (stripped) label = stripped;
  return label;
}

export function isUsableAssignmentTitle(title: string | null | undefined): boolean {
  const label = cleanAssignmentTitle(title);
  if (!label || label.length < 1 || label.length > 150) return false;
  if (GENERIC_ASSIGNMENT_LABEL_RE.test(label.replace(/\s+/g, ''))) return false;
  if (/^(?:https?:\/\/|www\.)/i.test(label)) return false;
  return true;
}

function isUsableCourseName(name: string | null | undefined): boolean {
  const label = cleanLabel(name, 100);
  if (!label || label.length < 1) return false;
  return !GENERIC_COURSE_NAME_RE.test(label.replace(/\s+/g, ''));
}

function paramValue(url: URL, names: string[]): string | null {
  for (const [key, value] of url.searchParams) {
    if (names.includes(key.toLowerCase())) {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return null;
}

function parseSiteUrl(rawHref: string, pageUrl: string): URL | null {
  const raw = rawHref.trim();
  if (!raw || raw.startsWith('#') || /^javascript:/i.test(raw)) return null;
  const normalized = normalizeUrl(raw, pageUrl);
  if (!normalized || !isAllowedSiteUrl(normalized)) return null;
  try {
    return new URL(normalized);
  } catch {
    return null;
  }
}

function parentElement(node: Node | null): HTMLElement | null {
  let current: Node | null = node ? node.parentNode : null;
  while (current) {
    if (current.nodeType === 1) return current as HTMLElement;
    current = current.parentNode;
  }
  return null;
}

function looksLikeTitleNode(element: HTMLElement): boolean {
  if (tagOf(element) === 'a') return false;
  const haystack = `${classNameOf(element)} ${idOf(element)}`;
  return /(title|name|heading|subject|caption)/i.test(haystack);
}

/** Prefer an explicit title/name child inside the link, then the link's own text / title attribute. */
function ownRawLabel(element: HTMLElement): string {
  for (const child of allElements(element)) {
    if (child === element) continue;
    if (tagOf(child) === 'a') continue;
    if (!looksLikeTitleNode(child)) continue;
    const text = cleanLabel(child.textContent, 160);
    if (text) return text;
  }
  const text = cleanLabel(element.textContent, 200);
  if (text) return text;
  const titleAttr = cleanLabel(element.getAttribute('title'), 200);
  if (titleAttr) return titleAttr;
  return cleanLabel(element.getAttribute('aria-label'), 200);
}

/** Look for a nearby heading inside the same row/card when the link text itself is only “查看/进入”. */
function nearbyHeadingLabel(anchor: HTMLElement): string {
  let container = parentElement(anchor);
  for (let depth = 0; depth < 4 && container; depth += 1) {
    const tag = tagOf(container);
    const cls = classNameOf(container);
    const isRow = tag === 'tr' || tag === 'li' || /(item|row|card|assignment|course)/.test(cls);
    for (const candidate of allElements(container)) {
      if (candidate === anchor) continue;
      const candidateTag = tagOf(candidate);
      const isHeading = /^h[1-5]$/.test(candidateTag) || candidateTag === 'strong' || looksLikeTitleNode(candidate);
      if (!isHeading) continue;
      // Ignore wrappers that contain the link itself; their text is usually the whole row.
      if (candidate.textContent.includes(anchor.textContent.trim()) && cleanLabel(anchor.textContent).length > 0) continue;
      const text = cleanLabel(candidate.textContent, 150);
      if (text) return text;
    }
    if (isRow) break;
    container = parentElement(container);
  }
  return '';
}

const CELL_META_LABEL_RE = /^(?:\d{1,3}|查看|进入|打开|提交|详情|详细|操作|状态|未提交|已提交|未完成|已完成|进行中|未开始|已截止|待完成|待批阅|已批阅|截止时间|发布时间|课程名称|作业名称)$/i;

/** In classic table layouts the name sits in a sibling cell while the link says only “查看/进入”. */
function rowCellLabel(anchor: HTMLElement): string {
  let row: HTMLElement | null = parentElement(anchor);
  while (row && tagOf(row) !== 'tr') row = parentElement(row);
  if (!row) return '';
  for (const cell of allElements(row)) {
    const tag = tagOf(cell);
    if (tag !== 'td' && tag !== 'th') continue;
    let node: Node | null = anchor;
    let containsAnchor = false;
    while (node) {
      if (node === cell) {
        containsAnchor = true;
        break;
      }
      node = node.parentNode;
    }
    if (containsAnchor) continue;
    const text = cleanLabel(cell.textContent, 150);
    if (text && !CELL_META_LABEL_RE.test(text.replace(/\s+/g, ''))) return text;
  }
  return '';
}

function closestRow(anchor: HTMLElement): HTMLElement | null {
  let container = parentElement(anchor);
  for (let depth = 0; depth < 5 && container; depth += 1) {
    const tag = tagOf(container);
    const cls = classNameOf(container);
    if (tag === 'tr' || tag === 'li' || /(item|row|card|assignment|course)/.test(cls)) return container;
    container = parentElement(container);
  }
  return parentElement(anchor);
}

function rowMeta(anchor: HTMLElement): { dueText?: string; statusText?: string } {
  const row = closestRow(anchor);
  if (!row) return {};
  const text = normalizeInlineText(row.textContent ?? '');
  if (!text) return {};
  const status = text.match(/(未提交|已提交|未完成|已完成|进行中|未开始|已截止|待批阅|已批阅|待完成|未开始|已发布|未发布)/)?.[1];
  let dueText: string | undefined;
  if (/截止/.test(text)) {
    const match = text.match(/(20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?)/);
    if (match) dueText = match[1].trim();
  }
  return { dueText, statusText: status };
}

function pushUniqueSeed<T extends { remoteId: string }>(map: Map<string, T>, seed: T, isBetter: (existing: T, next: T) => boolean): void {
  const existing = map.get(seed.remoteId);
  if (!existing || isBetter(existing, seed)) map.set(seed.remoteId, seed);
}

/**
 * Parse the platform's course directory (courselist.jsp?courseID=0).
 * Each distinct non-zero courseID/课程列表 link becomes one course.
 */
export function parseCourseSeeds(doc: HTMLElement, pageUrl: string): CourseSeed[] {
  const seeds = new Map<string, CourseSeed>();
  const consider = (url: URL, element: HTMLElement) => {
    if (!/\/courselist\.jsp$/i.test(url.pathname)) return;
    const remoteId = paramValue(url, ['courseid']);
    if (!remoteId || remoteId === '0' || !COURSE_ID_RE.test(remoteId)) return;
    const own = ownRawLabel(element);
    const fromOwn = cleanLabel(own, 100);
    const fromNearby = nearbyHeadingLabel(element);
    let name = isUsableCourseName(fromOwn) ? fromOwn : '';
    if (!name && isUsableCourseName(fromNearby)) name = cleanLabel(fromNearby, 100);
    if (!name) {
      const fromCell = cleanLabel(rowCellLabel(element), 100);
      if (isUsableCourseName(fromCell)) name = fromCell;
    }
    const warnings: string[] = [];
    if (!name) {
      name = `课程 ${remoteId}`;
      warnings.push(`未能读取课程 ${remoteId} 的名称`);
    }
    const seed: CourseSeed = { remoteId, name, url: coursePageUrl(remoteId) };
    pushUniqueSeed(seeds, seed, (existing, next) => {
      const existingFallback = existing.name === `课程 ${existing.remoteId}`;
      const nextFallback = next.name === `课程 ${next.remoteId}`;
      return existingFallback && !nextFallback;
    });
  };

  for (const element of allElements(doc)) {
    const href = element.getAttribute('href');
    if (href) {
      const url = parseSiteUrl(href, pageUrl);
      if (url) consider(url, element);
    }
    const onclick = `${element.getAttribute('onclick') ?? ''} ${element.getAttribute('data-href') ?? ''}`;
    if (onclick.trim() && tagOf(element) !== 'a') {
      const match = onclick.match(/courseid\s*=\s*['"]?([A-Za-z0-9_-]+)/i);
      if (match && match[1] && match[1] !== '0') {
        consider(new URL(coursePageUrl(match[1])), element);
      }
    }
  }
  return [...seeds.values()];
}

/**
 * Parse the course's assignment list (`/assignment/index.jsp` after selecting the course).
 * Only links carrying an assignID are used; question links (problemContent/judgeDetails) are ignored.
 */
export function parseCourseAssignmentSeeds(doc: HTMLElement, pageUrl: string): AssignmentSeed[] {
  const seeds = new Map<string, AssignmentSeed>();

  const isAssignmentLink = (url: URL): string | null => {
    const assignID = paramValue(url, ['assignid']);
    if (!assignID || !COURSE_ID_RE.test(assignID)) return null;
    const href = url.href;
    if (/problemContent|judgeDetails|programList|programFillGap|programWithInterface|cgcode|codeSubmit/i.test(href)) return null;
    return assignID;
  };

  const consider = (url: URL, element: HTMLElement, assignID: string) => {
    const own = cleanAssignmentTitle(ownRawLabel(element));
    const fromNearby = cleanAssignmentTitle(nearbyHeadingLabel(element));
    let title = '';
    const warnings: string[] = [];
    if (isUsableAssignmentTitle(own)) title = own;
    else if (isUsableAssignmentTitle(fromNearby)) title = fromNearby;
    else {
      const fromCell = cleanAssignmentTitle(rowCellLabel(element));
      if (isUsableAssignmentTitle(fromCell)) title = fromCell;
      else {
        title = `作业 ${assignID}`;
        warnings.push('未能从列表页读取该作业的名称，请打开后确认');
      }
    }
    const meta = rowMeta(element);
    const seed: AssignmentSeed = {
      remoteId: assignID,
      title,
      url: url.href,
      dueText: meta.dueText,
      statusText: meta.statusText,
      warnings
    };
    pushUniqueSeed(seeds, seed, (existing, next) => {
      const existingFallback = existing.warnings.length > 0;
      const nextFallback = next.warnings.length > 0;
      return existingFallback && !nextFallback;
    });
  };

  for (const element of allElements(doc)) {
    const href = element.getAttribute('href');
    if (href) {
      const url = parseSiteUrl(href, pageUrl);
      if (url) {
        const assignID = isAssignmentLink(url);
        if (assignID) consider(url, element, assignID);
      }
    }
    const onclick = `${element.getAttribute('onclick') ?? ''} ${element.getAttribute('data-href') ?? ''}`;
    if (onclick.trim() && tagOf(element) !== 'a') {
      const match = onclick.match(/assignid\s*=\s*['"]?([A-Za-z0-9_-]+)/i);
      if (match && match[1] && !/problemContent|judgeDetails/i.test(onclick)) {
        consider(new URL(`${SITE_ORIGIN}/assignment/index.jsp?assignID=${encodeURIComponent(match[1])}`), element, match[1]);
      }
    }
  }
  return [...seeds.values()];
}

/** Extract assignID from an assignment URL. */
export function assignmentRemoteId(url: string): string {
  try {
    return paramValue(new URL(url), ['assignid']) ?? '';
  } catch {
    return '';
  }
}

function isLoadedAssignment(assignment: Assignment): boolean {
  return assignment.questionsLoaded === true || assignment.questions.length > 0;
}

function chooseTitle(seed: AssignmentSeed, existing?: Assignment): string {
  const seedUsable = seed.warnings.length === 0 && isUsableAssignmentTitle(seed.title);
  if (seedUsable) return seed.title;
  if (existing && isUsableAssignmentTitle(existing.title)) return existing.title;
  return seed.title;
}

/**
 * Combine newly discovered assignment seeds with already-cached assignments.
 * Loaded questions, stable ids and generation-associated metadata are preserved for assignments
 * that still exist under the course.
 */
export function materializeAssignments(course: Course, seeds: AssignmentSeed[], existing: Assignment[]): Assignment[] {
  const byRemote = new Map<string, Assignment>();
  const byUrl = new Map<string, Assignment>();
  for (const assignment of existing) {
    const remote = assignment.remoteId || assignmentRemoteId(assignment.url);
    if (remote) byRemote.set(remote, assignment);
    byUrl.set(urlKey(assignment.url), assignment);
  }
  const at = nowIso();
  return seeds.map((seed) => {
    const old = byRemote.get(seed.remoteId) ?? byUrl.get(urlKey(seed.url));
    const title = chooseTitle(seed, old);
    const loaded = old ? isLoadedAssignment(old) : false;
    if (old) {
      return {
        ...old,
        remoteId: seed.remoteId,
        courseId: course.id,
        courseName: course.name,
        title,
        url: seed.url || old.url,
        dueText: seed.dueText ?? old.dueText,
        statusText: seed.statusText ?? old.statusText,
        questionsLoaded: loaded,
        questions: loaded ? old.questions : [],
        questionCount: loaded ? old.questionCount : 0,
        warnings: loaded ? old.warnings : seed.warnings
      };
    }
    return {
      id: makeAssignmentId(seed.url),
      remoteId: seed.remoteId,
      courseId: course.id,
      courseName: course.name,
      title,
      url: seed.url,
      dueText: seed.dueText,
      statusText: seed.statusText,
      questionCount: 0,
      questions: [],
      syncedAt: at,
      contentHash: '',
      warnings: seed.warnings,
      questionsLoaded: false
    };
  });
}
