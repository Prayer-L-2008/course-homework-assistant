import type { Session } from 'electron';
import type { Assignment, Course, Question, QuestionAttachment, QuestionImage } from '../../shared/types';
import { isAbortError, nowIso, shortHash, sleep, urlKey } from '../util';
import {
  AttachmentBudget,
  downloadAttachment as realDownloadAttachment,
  downloadImage as realDownloadImage
} from './attachments';
import { ACTIVE_ASSIGNS_URL, ASSIGNMENT_INDEX_URL, COURSE_LIST_URL, SITE_ORIGIN, coursePageUrl, isAllowedSiteUrl } from './constants';
import {
  assignmentRemoteId,
  parseCourseAssignmentSeeds,
  parseCourseSeeds,
  type AssignmentSeed
} from './catalog';
import {
  buildAssignmentHash,
  buildContentHash,
  extractAssignmentList,
  extractInlineQuizQuestion,
  extractNavigationLinks,
  extractPageClassification,
  extractQuestionDetailFromDoc,
  findNextPageUrl,
  inferQuestionType,
  isCodeType,
  isMeaningfulPage,
  makeAssignmentId,
  makeQuestionId,
  parseAssignmentList,
  rawPageTitle
} from './extract';
import { allElements, cleanText, parseHtml } from './html';
import type { ExtractedQuestionDetail, ParsedQuestionList, PageClassification, QuestionListEntry } from './extract';
import type { HTMLElement } from 'node-html-parser';

export class AuthExpiredError extends Error {
  constructor(message = '课程平台登录已失效，请重新登录') {
    super(message);
    this.name = 'AuthExpiredError';
  }
}

export interface ScrapePage {
  finalUrl: string;
  title: string;
  html: string;
  frames?: Array<{ url: string; html: string }>;
}

export interface PageLoader {
  loadPage(url: string, options?: { settleMs?: number; signal?: AbortSignal; timeoutMs?: number }): Promise<ScrapePage>;
}

export interface ScrapeProgress {
  phase: 'checking-auth' | 'discovering' | 'extracting' | 'downloading' | 'courses' | 'assignments' | 'questions';
  message: string;
  currentUrl?: string;
  pagesScanned: number;
  assignmentsFound: number;
  questionsFound: number;
}

export interface ScrapeDeps {
  loader: PageLoader;
  session?: Session | null;
  attachmentsDir: string;
  downloadAttachment?: (args: {
    link: { url: string; name: string };
    pageUrl: string;
    budget: AttachmentBudget;
    signal?: AbortSignal;
  }) => Promise<{ attachment: QuestionAttachment; warnings: string[] }>;
  downloadImage?: (args: {
    image: QuestionImage;
    pageUrl: string;
    signal?: AbortSignal;
  }) => Promise<{ image: QuestionImage; warning?: string }>;
}

export interface ScrapeOptions {
  signal?: AbortSignal;
  startUrls?: string[];
  resumeAssignments?: Assignment[];
  onAssignment?: (assignment: Assignment) => Promise<void> | void;
  onProgress?: (progress: ScrapeProgress) => void;
  maxPages?: number;
  maxAssignments?: number;
  politeDelayMs?: number;
  /** When set, only this assignment page is parsed: no index crawl, no pagination discovery outside it, no navigation. */
  onlyAssignmentUrl?: string;
  /** Trusted title from the course's assignment list. Only applied when scraping `onlyAssignmentUrl`. */
  fixedAssignmentTitle?: string;
  /** Trusted course identity from the course directory. Only applied when scraping `onlyAssignmentUrl`. */
  fixedCourse?: { id: string; name: string };
}

export interface ScrapeResult {
  assignments: Assignment[];
  courses: Course[];
  warnings: string[];
  pagesScanned: number;
}

export interface AuthCheckResult {
  authenticated: boolean;
  checkedAt: string;
  landingUrl?: string;
  error?: string;
}

export async function checkAuthentication(
  loader: PageLoader,
  options: { signal?: AbortSignal } = {}
): Promise<AuthCheckResult> {
  const checkedAt = nowIso();
  let landingUrl: string | undefined;
  let sawNonEmpty = false;
  let lastError: unknown;
  for (const target of [ACTIVE_ASSIGNS_URL, ASSIGNMENT_INDEX_URL]) {
    try {
      const page = await loader.loadPage(target, { signal: options.signal, settleMs: 600, timeoutMs: 30000 });
      if (!landingUrl) landingUrl = page.finalUrl;
      const candidates = pageCandidates(page);
      if (candidates.some((candidate) => candidate.classification.kind === 'login')) {
        return { authenticated: false, checkedAt, error: '尚未登录课程平台', landingUrl: page.finalUrl };
      }
      if (candidates.some((candidate) => ['index', 'assignment-list', 'question'].includes(candidate.classification.kind))) {
        return { authenticated: true, checkedAt, landingUrl: page.finalUrl };
      }
      if (candidates.some((candidate) => candidate.classification.kind !== 'empty')) {
        sawNonEmpty = true;
      }
    } catch (error) {
      if (isAbortError(error)) throw error;
      lastError = error;
    }
  }
  if (sawNonEmpty) {
    return {
      authenticated: false,
      checkedAt,
      landingUrl,
      error: '无法确认登录状态：作业页面结构未识别，可能登录未成功或页面发生变化'
    };
  }
  if (lastError) {
    return {
      authenticated: false,
      checkedAt,
      landingUrl,
      error: lastError instanceof Error ? `检查登录状态失败：${lastError.message}` : '检查登录状态失败'
    };
  }
  return { authenticated: false, checkedAt, landingUrl, error: '登录状态已失效（作业页面为空）' };
}

interface CandidatePage {
  url: string;
  html: string;
  doc: HTMLElement;
  classification: PageClassification;
}

function pageCandidates(page: ScrapePage): CandidatePage[] {
  const sources: Array<{ url: string; html: string }> = [];
  const frames = page.frames ?? [];
  // The hidden browser's main frame is usually the page chrome; child frames can hold the real content.
  sources.push({ url: page.finalUrl, html: page.html });
  for (const frame of frames) {
    if (!frame.html || !frame.html.trim()) continue;
    const frameUrl = frame.url && /^https?:/i.test(frame.url) && isAllowedSiteUrl(frame.url) ? frame.url : page.finalUrl;
    sources.push({ url: frameUrl, html: frame.html });
  }
  return sources.map((source) => {
    const doc = parseHtml(source.html);
    let classification: PageClassification;
    try {
      classification = extractPageClassification(source.html, source.url, SITE_ORIGIN);
    } catch {
      classification = { kind: 'unknown', login: false, title: '', warnings: ['页面解析异常'] };
    }
    return { ...source, doc, classification };
  });
}

function isLoginResult(page: ScrapePage, candidates: CandidatePage[]): boolean {
  if (/\/indexcs\/simple\.jsp/i.test(page.finalUrl) || /\/login(\/|$)/i.test(safePath(page.finalUrl))) return true;
  return candidates.some((candidate) => candidate.classification.kind === 'login');
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

function courseIdFromUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    for (const key of ['courseID', 'courseId', 'courseid', 'course']) {
      const value = parsed.searchParams.get(key);
      if (value && /^[a-zA-Z0-9_-]{1,32}$/.test(value)) return value;
    }
  } catch {
    // ignore
  }
  return undefined;
}

function resolveCourse(url: string, detected?: string): { id: string; name: string } {
  const id = courseIdFromUrl(url);
  if (detected && detected.trim()) {
    const name = detected.trim().slice(0, 80);
    return { id: id ? `c_${id}` : `c_${shortHash(name, 10)}`, name };
  }
  if (id) return { id: `c_${id}`, name: `课程 ${id}` };
  return { id: 'c_default', name: '未命名课程' };
}

interface QueueItem {
  url: string;
  label: string;
  depth: number;
  courseName?: string;
}

export async function scrapeAll(deps: ScrapeDeps, options: ScrapeOptions = {}): Promise<ScrapeResult> {
  const signal = options.signal;
  const maxPages = options.maxPages ?? 600;
  const maxAssignments = options.maxAssignments ?? 150;
  const politeDelayMs = options.politeDelayMs ?? 80;
  const warnings: string[] = [];
  const resume = new Map<string, Assignment>();
  for (const assignment of options.resumeAssignments ?? []) resume.set(urlKey(assignment.url), assignment);
  const result = new Map<string, Assignment>();
  let pagesScanned = 0;
  let questionsFound = 0;
  let lastLoadAt = 0;

  const emit = (progress: ScrapeProgress) => options.onProgress?.(progress);

  const load = async (url: string, settleMs = 400): Promise<ScrapePage> => {
    throwIfAborted(signal);
    const elapsed = Date.now() - lastLoadAt;
    if (politeDelayMs > 0 && elapsed < politeDelayMs) await sleep(politeDelayMs - elapsed, signal);
    emit({
      phase: 'discovering',
      message: '正在读取页面…',
      currentUrl: url,
      pagesScanned,
      assignmentsFound: result.size,
      questionsFound
    });
    const page = await deps.loader.loadPage(url, { signal, settleMs });
    lastLoadAt = Date.now();
    pagesScanned += 1;
    return page;
  };

  const downloadAttachmentFn =
    deps.downloadAttachment ??
    (deps.session
      ? (args: { link: { url: string; name: string }; pageUrl: string; budget: AttachmentBudget; signal?: AbortSignal }) =>
          realDownloadAttachment(deps.session as Session, { attachmentsDir: deps.attachmentsDir }, args.link, args.pageUrl, args.budget, args.signal)
      : undefined);
  const downloadImageFn =
    deps.downloadImage ??
    (deps.session
      ? (args: { image: QuestionImage; pageUrl: string; signal?: AbortSignal }) =>
          realDownloadImage(deps.session as Session, { attachmentsDir: deps.attachmentsDir }, args.image, args.pageUrl, args.signal)
      : undefined);

  const processQuestion = async (
    sourceUrl: string,
    fallbackTitle: string,
    category: string | undefined,
    fallbackNumber: string | undefined,
    assignmentUrl: string,
    budget: AttachmentBudget
  ): Promise<Question> => {
    let page: ScrapePage | null = null;
    let candidates: CandidatePage[] = [];
    let loadError = '';
    try {
      page = await load(sourceUrl, 550);
      candidates = pageCandidates(page);
      if (isLoginResult(page, candidates)) throw new AuthExpiredError();
    } catch (error) {
      if (error instanceof AuthExpiredError || isAbortError(error) || error instanceof Error && error.name === 'AbortError') throw error;
      loadError = error instanceof Error ? error.message : String(error);
    }

    if (!page || loadError) {
      return stubQuestion(sourceUrl, fallbackTitle, fallbackNumber, category, assignmentUrl, `题目页面加载失败：${loadError}`);
    }

    const ordered = [
      ...candidates.filter((candidate) => candidate.classification.kind === 'question'),
      ...candidates.filter((candidate) => candidate.classification.kind !== 'question' && candidate.classification.kind !== 'login')
    ];
    const chosen = ordered.find((candidate) => candidate.classification.kind === 'question') ?? ordered[0];
    if (!chosen) {
      return stubQuestion(sourceUrl, fallbackTitle, fallbackNumber, category, assignmentUrl, '题目页面没有可用内容');
    }
    if (chosen.classification.kind === 'assignment-list') {
      const summary = parseAssignmentList(chosen.doc, chosen.url);
      if (summary.items.length > 1 || (summary.items.length === 1 && summary.items[0].detailUrl)) {
        return stubQuestion(sourceUrl, fallbackTitle, fallbackNumber, category, assignmentUrl, '题目链接指向了题目列表而不是题目详情页');
      }
    }

    const detail = extractQuestionDetailFromDoc(chosen.doc, chosen.url, fallbackTitle, category);
    if (!detail.number && fallbackNumber) detail.number = fallbackNumber;
    return finalizeQuestion(detail, chosen.url, page.finalUrl || chosen.url, sourceUrl, assignmentUrl, budget);
  };

  const finalizeQuestion = async (
    detail: ExtractedQuestionDetail,
    baseUrl: string,
    pageUrl: string,
    requestedUrl: string,
    assignmentUrl: string,
    budget: AttachmentBudget
  ): Promise<Question> => {
    const warnings = [...detail.warnings];
    const type = detail.type;
    const delivery = isCodeType(type) ? 'cpp' : detail.delivery;
    const attachments: QuestionAttachment[] = [];
    let images: QuestionImage[] = detail.images.map((image) => ({ ...image }));

    if (detail.attachmentLinks.length > 0) {
      emit({
        phase: 'downloading',
        message: `正在下载附件（共 ${detail.attachmentLinks.length} 个）…`,
        currentUrl: requestedUrl,
        pagesScanned,
        assignmentsFound: result.size,
        questionsFound
      });
    }
    for (const link of detail.attachmentLinks) {
      throwIfAborted(signal);
      if (!downloadAttachmentFn) {
        warnings.push(`附件「${link.name}」未下载：当前环境缺少会话。`);
        attachments.push({ id: `att_${shortHash(link.url, 14)}`, name: link.name, url: link.url, kind: 'other' });
        continue;
      }
      assertSiteUrl(link.url, '附件地址');
      const { attachment, warnings: attachmentWarnings } = await downloadAttachmentFn({ link, pageUrl, budget, signal });
      attachments.push(attachment);
      warnings.push(...attachmentWarnings);
      if (attachment.kind === 'image' && attachment.localPath) {
        if (!images.some((image) => image.url === attachment.url)) {
          images.push({ url: attachment.url, alt: attachment.name, localPath: attachment.localPath });
        }
      }
    }

    if (images.length > 0 && downloadImageFn) {
      emit({
        phase: 'downloading',
        message: `正在获取题目图片（共 ${images.length} 张）…`,
        currentUrl: requestedUrl,
        pagesScanned,
        assignmentsFound: result.size,
        questionsFound
      });
      const updated: QuestionImage[] = [];
      for (const image of images) {
        throwIfAborted(signal);
        if (image.localPath) {
          updated.push(image);
          continue;
        }
        const { image: downloaded, warning } = await downloadImageFn({ image, pageUrl, signal });
        updated.push(downloaded);
        if (warning) warnings.push(warning);
      }
      images = updated;
    }

    const title = detail.title || '未命名题目';
    const sourceUrl = pageUrl || baseUrl || requestedUrl;
    const contentHash = buildContentHash(detail);
    const question: Question = {
      id: makeQuestionId(assignmentUrl, requestedUrl, title, detail.number),
      number: detail.number,
      title,
      type,
      category: detail.category,
      delivery,
      contentText: detail.contentText,
      options: detail.options,
      blankCount: detail.blankCount,
      codeTemplate: detail.codeTemplate,
      requiredLanguage: detail.requiredLanguage,
      attachments,
      images,
      sourceUrl,
      warnings: dedupeStrings(warnings),
      contentHash
    };
    return question;
  };

  const discoverAssignment = async (
    queueItem: QueueItem,
    chosen: CandidatePage,
    list: ParsedQuestionList
  ): Promise<Assignment | null> => {
    const assignmentUrl = chosen.url;
    const resumeKey = urlKey(queueItem.url);
    const cached = resume.get(resumeKey) ?? resume.get(urlKey(assignmentUrl));
    if (cached) {
      result.set(cached.id, cached);
      return cached;
    }

    // Follow pagination inside the same assignment and collect all question rows.
    let items = [...list.items];
    let pageUrlForNext = chosen.url;
    let pageHtml = chosen.html;
    let listWarnings = [...list.warnings];
    const seenPagination = new Set<string>([urlKey(chosen.url)]);
    for (let pageNo = 0; pageNo < 30; pageNo += 1) {
      const nextUrl = findNextPageUrl(pageHtml, pageUrlForNext);
      if (!nextUrl || seenPagination.has(urlKey(nextUrl))) break;
      seenPagination.add(urlKey(nextUrl));
      throwIfAborted(signal);
      if (pagesScanned >= maxPages) {
        listWarnings.push('已达到单次同步页面上限，分页未完全读取。');
        break;
      }
      const nextPage = await load(nextUrl, 400);
      const nextCandidates = pageCandidates(nextPage);
      if (isLoginResult(nextPage, nextCandidates)) throw new AuthExpiredError();
      const nextSource = nextCandidates.find((candidate) => candidate.classification.kind === 'assignment-list') ?? nextCandidates[0];
      if (!nextSource) break;
      const parsed = parseAssignmentList(nextSource.doc, nextSource.url);
      if (parsed.items.length === 0) break;
      const existingKeys = new Set(items.map((item) => `${urlKey(item.questionUrl)}|${item.title}`));
      for (const item of parsed.items) {
        const key = `${urlKey(item.questionUrl)}|${item.title}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        items.push(item);
      }
      listWarnings.push(...parsed.warnings);
      pageHtml = nextSource.html;
      pageUrlForNext = nextSource.url;
    }

    const singleOverride = singleTarget !== null && urlKey(queueItem.url) === singleTarget;
    const trustedTitle = singleOverride ? cleanText(options.fixedAssignmentTitle ?? '').slice(0, 150) : '';
    const rawTitle = trustedTitle || list.title || rawPageTitle(chosen.doc) || queueItem.label || '未命名作业';
    const title = cleanText(rawTitle).slice(0, 150) || '未命名作业';
    const detectedCourse = list.courseName ?? chosen.classification.courseName ?? queueItem.courseName;
    const course = singleOverride && options.fixedCourse ? options.fixedCourse : resolveCourse(queueItem.url, detectedCourse);
    if (items.length > 300) {
      listWarnings.push(`题目数量超过 300，仅保留前 300 题。`);
      items = items.slice(0, 300);
    }

    const questions: Question[] = [];
    const budget = new AttachmentBudget();
    const seenQuestionIds = new Set<string>();
    for (let index = 0; index < items.length; index += 1) {
      throwIfAborted(signal);
      const item = items[index];
      emit({
        phase: 'extracting',
        message: `正在解析《${title}》：第 ${index + 1}/${items.length} 题`,
        currentUrl: item.questionUrl,
        pagesScanned,
        assignmentsFound: result.size,
        questionsFound
      });
      let question: Question;
      if (item.inlineQuiz) {
        const detail = extractInlineQuizQuestion(chosen.doc, chosen.url, item.inlineQuiz.index, item.inlineQuiz.pid, item.title);
        if (detail) {
          question = await finalizeQuestion(detail, chosen.url, chosen.url, item.questionUrl, assignmentUrl, budget);
        } else {
          question = stubQuestion(item.questionUrl, item.title, item.number, item.category, assignmentUrl, '内联题目解析失败');
        }
      } else {
        try {
          question = await processQuestion(
            item.detailUrl ?? item.questionUrl,
            item.title,
            item.category,
            item.number,
            assignmentUrl,
            budget
          );
        } catch (error) {
          if (error instanceof AuthExpiredError || isAbortError(error)) throw error;
          question = stubQuestion(item.detailUrl ?? item.questionUrl, item.title, item.number, item.category, assignmentUrl, `题目解析失败：${error instanceof Error ? error.message : String(error)}`);
        }
      }
      // A detail link can point to a list wrapper; fall back once to the primary question URL.
      if (item.detailUrl && question.warnings.some((warning) => warning.includes('指向了题目列表')) && urlKey(item.detailUrl) !== urlKey(item.questionUrl)) {
        try {
          const retry = await processQuestion(item.questionUrl, item.title, item.category, item.number, assignmentUrl, budget);
          if (!retry.warnings.some((warning) => warning.includes('指向了题目列表'))) question = retry;
        } catch (error) {
          if (error instanceof AuthExpiredError || isAbortError(error)) throw error;
        }
      }
      let questionId = question.id;
      let suffix = 1;
      while (seenQuestionIds.has(questionId)) {
        questionId = `${question.id}_${suffix}`;
        suffix += 1;
      }
      if (questionId !== question.id) question = { ...question, id: questionId };
      seenQuestionIds.add(question.id);
      questions.push(question);
      questionsFound += 1;
    }

    const assignmentId = makeAssignmentId(assignmentUrl);
    const assignment: Assignment = {
      id: assignmentId,
      remoteId: assignmentRemoteId(assignmentUrl) || undefined,
      courseId: course.id,
      courseName: course.name,
      title,
      url: assignmentUrl,
      questionCount: questions.length,
      questions,
      syncedAt: nowIso(),
      questionsLoaded: true,
      questionsSyncedAt: nowIso(),
      contentHash: buildAssignmentHash(questions),
      warnings: dedupeStrings(listWarnings.length ? listWarnings : list.warnings)
    };
    if (questions.length === 0) assignment.warnings.push('该作业没有解析到题目，可能为空作业或页面结构发生变化。');
    return assignment;
  };

  const queue: QueueItem[] = [];
  const seed = new Set<string>();
  const pushQueue = (url: string, label: string, depth: number, courseName?: string) => {
    if (!isAllowedSiteUrl(url)) return;
    if (!/^\/assignment(\/|$)/i.test(safePath(url))) return;
    const key = urlKey(url);
    if (seed.has(key) && depth > 0) return;
    if (depth > 0) seed.add(key);
    queue.push({ url, label, depth, courseName });
  };

  const singleTarget = options.onlyAssignmentUrl ? urlKey(options.onlyAssignmentUrl) : null;
  if (singleTarget && options.onlyAssignmentUrl) {
    queue.push({ url: options.onlyAssignmentUrl, label: '作业', depth: 0 });
  } else {
    const extraStarts = [ASSIGNMENT_INDEX_URL, ACTIVE_ASSIGNS_URL, ...(options.startUrls ?? [])];
    for (const url of extraStarts) pushQueue(url, '作业列表', 0, undefined);
    if (queue.length === 0) {
      queue.push({ url: ASSIGNMENT_INDEX_URL, label: '作业列表', depth: 0 });
      queue.push({ url: ACTIVE_ASSIGNS_URL, label: '进行中的作业', depth: 0 });
    }
  }
  // Mark seeds as visited-by-dedupe only once they are queued more than once.
  const initialUrlCounts = new Map<string, number>();
  for (const item of queue) initialUrlCounts.set(urlKey(item.url), (initialUrlCounts.get(urlKey(item.url)) ?? 0) + 1);
  for (const [key, count] of initialUrlCounts) if (count > 1) seed.add(key);

  const visited = new Set<string>();
  let queueIndex = 0;
  while (queueIndex < queue.length && queue.length > 0) {
    throwIfAborted(signal);
    if (result.size >= maxAssignments) {
      warnings.push(`已达到单次同步作业数量上限（${maxAssignments}），其余作业未抓取。`);
      break;
    }
    if (pagesScanned >= maxPages) {
      warnings.push(`已达到单次同步页面上限（${maxPages}），其余页面未抓取。`);
      break;
    }
    const queueItem = queue[queueIndex];
    queueIndex += 1;
    if (!queueItem) break;
    const key = urlKey(queueItem.url);
    if (visited.has(key)) continue;
    visited.add(key);

    let page: ScrapePage;
    try {
      page = await load(queueItem.url, 450);
    } catch (error) {
      if (error instanceof AuthExpiredError || isAbortError(error) || (error instanceof Error && error.name === 'AbortError')) throw error;
      const message = error instanceof Error ? error.message : String(error);
      if (urlKey(queueItem.url) === urlKey(ASSIGNMENT_INDEX_URL)) {
        // Retry once for flaky campus network; still failing means surface the error.
        try {
          page = await load(queueItem.url, 700);
        } catch (retryError) {
          if (retryError instanceof AuthExpiredError || isAbortError(retryError) || (retryError instanceof Error && retryError.name === 'AbortError')) throw retryError;
          throw new Error(`无法打开作业列表页：${retryError instanceof Error ? retryError.message : String(retryError)}`);
        }
      } else {
        warnings.push(`页面加载失败（${queueItem.url}）：${message}`);
        continue;
      }
    }

    const candidates = pageCandidates(page);
    if (isLoginResult(page, candidates)) throw new AuthExpiredError();

    const emptyPage = candidates.every((candidate) => candidate.classification.kind === 'empty');
    if (emptyPage) {
      if (urlKey(queueItem.url) === urlKey(ASSIGNMENT_INDEX_URL)) {
        throw new AuthExpiredError('作业页面为空，可能登录已失效');
      }
      warnings.push(`页面为空：${queueItem.url}`);
      continue;
    }

    const listCandidate = candidates.find((candidate) => candidate.classification.kind === 'assignment-list' && (candidate.classification.questionItems?.length ?? 0) > 0);
    const effectiveCourseName = candidates.find((candidate) => candidate.classification.courseName)?.classification.courseName ?? queueItem.courseName;

    if (listCandidate) {
      const list = parseAssignmentList(listCandidate.doc, listCandidate.url);
      if (list.courseName === undefined && effectiveCourseName) list.courseName = effectiveCourseName;
      if (list.items.length > 0) {
        emit({
          phase: 'extracting',
          message: `发现作业《${list.title}》，共 ${list.items.length} 道题`,
          currentUrl: listCandidate.url,
          pagesScanned,
          assignmentsFound: result.size,
          questionsFound
        });
        const assignment = await discoverAssignment(
          { ...queueItem, courseName: effectiveCourseName },
          listCandidate,
          list
        );
        if (assignment) {
          result.set(assignment.id, assignment);
          try {
            await options.onAssignment?.(assignment);
          } catch (error) {
            warnings.push(`保存作业「${assignment.title}」失败：${error instanceof Error ? error.message : String(error)}`);
          }
          emit({
            phase: 'extracting',
            message: `已解析《${assignment.title}》（${assignment.questions.length} 题）`,
            currentUrl: listCandidate.url,
            pagesScanned,
            assignmentsFound: result.size,
            questionsFound
          });
        }
      }
    }

    // Discover more assignment pages from navigation links (never from question tables).
    if (!singleTarget && queueItem.depth < 6 && pagesScanned < maxPages) {
      const navLinks = new Map<string, { url: string; label: string }>();
      for (const candidate of candidates) {
        if (candidate.classification.kind === 'question') continue;
        for (const link of extractNavigationLinks(candidate.doc, candidate.url, SITE_ORIGIN)) {
          if (!navLinks.has(urlKey(link.url))) navLinks.set(urlKey(link.url), link);
        }
      }
      for (const link of navLinks.values()) {
        const linkKey = urlKey(link.url);
        if (visited.has(linkKey) || seed.has(linkKey)) continue;
        if (queue.some((item) => urlKey(item.url) === linkKey)) continue;
        seed.add(linkKey);
        queue.push({
          url: link.url,
          label: link.label,
          depth: queueItem.depth + 1,
          courseName: effectiveCourseName
        });
      }
    }
  }

  if (result.size === 0 && warnings.length === 0) {
    warnings.push('未发现任何作业，可能当前账号没有可见作业，或课程平台页面结构发生了变化。');
  }

  const coursesMap = new Map<string, Course>();
  for (const assignment of result.values()) {
    if (!coursesMap.has(assignment.courseId)) coursesMap.set(assignment.courseId, { id: assignment.courseId, name: assignment.courseName });
  }
  return {
    assignments: [...result.values()],
    courses: [...coursesMap.values()],
    warnings: dedupeStrings(warnings),
    pagesScanned
  };
}

export interface ScrapeAssignmentOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ScrapeProgress) => void;
  politeDelayMs?: number;
  maxPages?: number;
  /** Trusted title from the course assignment list; prevents breadcrumb/page-title noise from naming the assignment. */
  titleOverride?: string;
  /** Trusted course identity from the course directory. */
  courseOverride?: { id: string; name: string };
}

/** Re-scrape one cached assignment (used when a cached assignment has no parsed questions or needs deeper calibration). */
export async function scrapeAssignment(
  deps: ScrapeDeps,
  assignment: Assignment,
  options: ScrapeAssignmentOptions = {}
): Promise<Assignment> {
  if (!isAllowedSiteUrl(assignment.url)) throw new Error('该作业地址不属于课程平台，无法重新抓取');
  const scraped = await scrapeAll(deps, {
    signal: options.signal,
    onProgress: options.onProgress,
    startUrls: [assignment.url],
    onlyAssignmentUrl: assignment.url,
    fixedAssignmentTitle: options.titleOverride,
    fixedCourse: options.courseOverride,
    maxAssignments: 1,
    maxPages: options.maxPages ?? 160,
    politeDelayMs: options.politeDelayMs ?? 80
  });
  const fresh = scraped.assignments.find((item) => urlKey(item.url) === urlKey(assignment.url)) ?? scraped.assignments[0];
  if (!fresh) throw new Error(scraped.warnings[0] ?? '未能抓取到该作业，请确认登录状态和作业是否仍然存在');
  if (fresh.questions.length === 0) {
    throw new Error(fresh.warnings[0] ?? '未能解析到该作业的题目，页面结构可能已变化');
  }
  const trustedTitle = cleanText(options.titleOverride ?? '').slice(0, 150);
  return {
    ...fresh,
    id: assignment.id,
    remoteId: assignment.remoteId || assignmentRemoteId(assignment.url) || fresh.remoteId,
    courseId: assignment.courseId,
    courseName: assignment.courseName || fresh.courseName,
    title: trustedTitle || fresh.title || assignment.title,
    url: assignment.url,
    questionsLoaded: true,
    questionsSyncedAt: nowIso()
  };
}

export interface SiteStepOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ScrapeProgress) => void;
}

export interface CourseScanResult {
  courses: Course[];
  pagesScanned: number;
  warnings: string[];
}

export interface CourseAssignmentsResult {
  seeds: AssignmentSeed[];
  pagesScanned: number;
  warnings: string[];
}

function isLoginPath(url: string): boolean {
  const path = safePath(url);
  return /\/indexcs\/simple\.jsp$/i.test(path) || /\/login(\/|$)/i.test(path);
}

/** Select usable non-login candidates, throwing AuthExpiredError when the session is clearly gone. */
function assertLoggedIn(page: ScrapePage, candidates: CandidatePage[], emptyMessage?: string): CandidatePage[] {
  if (isLoginPath(page.finalUrl)) throw new AuthExpiredError();
  const usable = candidates.filter((candidate) => candidate.classification.kind !== 'login');
  if (usable.length === 0) throw new AuthExpiredError();
  if (emptyMessage && usable.every((candidate) => candidate.classification.kind === 'empty')) {
    throw new AuthExpiredError(emptyMessage);
  }
  return usable;
}

function courseRemoteId(course: Course): string | undefined {
  if (course.remoteId) return course.remoteId;
  if (course.url) {
    try {
      return new URL(course.url).searchParams.get('courseID') ?? undefined;
    } catch {
      // fall through
    }
  }
  return course.id.startsWith('c_') ? course.id.slice(2) : undefined;
}

/**
 * Step 1 of course-first sync: read the course directory only. No assignment or question pages are opened here.
 */
export async function scanCourses(deps: ScrapeDeps, options: SiteStepOptions = {}): Promise<CourseScanResult> {
  const signal = options.signal;
  const warnings: string[] = [];
  let pagesScanned = 0;
  const emit = (progress: ScrapeProgress) => options.onProgress?.(progress);
  throwIfAborted(signal);
  emit({ phase: 'courses', message: '正在读取课程列表…', currentUrl: COURSE_LIST_URL, pagesScanned, assignmentsFound: 0, questionsFound: 0 });

  const page = await deps.loader.loadPage(COURSE_LIST_URL, { signal, settleMs: 800, timeoutMs: 30000 });
  pagesScanned += 1;
  const candidates = pageCandidates(page);
  const usable = assertLoggedIn(page, candidates);

  const seedMap = new Map<string, { remoteId: string; name: string; url: string }>();
  for (const candidate of usable) {
    for (const seed of parseCourseSeeds(candidate.doc, candidate.url)) {
      const existing = seedMap.get(seed.remoteId);
      const existingFallback = existing ? existing.name === `课程 ${existing.remoteId}` : false;
      const nextFallback = seed.name === `课程 ${seed.remoteId}`;
      if (!existing || (existingFallback && !nextFallback)) seedMap.set(seed.remoteId, seed);
    }
  }

  const courses: Course[] = [...seedMap.values()].map((seed) => {
    const nameFallback = seed.name === `课程 ${seed.remoteId}`;
    return {
      id: `c_${seed.remoteId}`,
      remoteId: seed.remoteId,
      name: seed.name,
      url: seed.url,
      assignmentsLoaded: false,
      warnings: nameFallback ? ['未能读取课程名称'] : undefined
    };
  });
  if (courses.length === 0) {
    warnings.push('未发现任何课程，可能当前账号没有课程，或课程列表页面结构发生了变化。');
  }
  emit({
    phase: 'courses',
    message: courses.length > 0 ? `已读取 ${courses.length} 门课程` : '未发现课程',
    currentUrl: page.finalUrl,
    pagesScanned,
    assignmentsFound: 0,
    questionsFound: 0
  });
  return { courses, pagesScanned, warnings };
}

/**
 * Switch the platform's current course context so `/assignment/index.jsp` shows that course's assignments.
 * Caller is responsible for serializing site operations.
 */
export async function selectCourseContext(
  deps: ScrapeDeps,
  course: Course,
  options: SiteStepOptions = {}
): Promise<{ pagesScanned: number }> {
  const signal = options.signal;
  const emit = (progress: ScrapeProgress) => options.onProgress?.(progress);
  const remoteId = courseRemoteId(course);
  if (!remoteId) throw new Error('课程信息不完整，无法切换课程，请重新扫描课程列表');
  throwIfAborted(signal);
  emit({
    phase: 'assignments',
    message: `正在进入课程《${course.name}》…`,
    currentUrl: coursePageUrl(remoteId),
    pagesScanned: 0,
    assignmentsFound: 0,
    questionsFound: 0
  });
  const page = await deps.loader.loadPage(coursePageUrl(remoteId), { signal, settleMs: 750, timeoutMs: 30000 });
  assertLoggedIn(page, pageCandidates(page), '切换课程失败：课程页面为空，可能登录已失效');
  return { pagesScanned: 1 };
}

function collectAssignmentSeeds(candidates: CandidatePage[]): AssignmentSeed[] {
  const seedMap = new Map<string, AssignmentSeed>();
  for (const candidate of candidates) {
    for (const seed of parseCourseAssignmentSeeds(candidate.doc, candidate.url)) {
      const existing = seedMap.get(seed.remoteId);
      const existingFallback = existing ? existing.warnings.length > 0 : false;
      const nextFallback = seed.warnings.length > 0;
      if (!existing || (existingFallback && !nextFallback)) seedMap.set(seed.remoteId, seed);
    }
  }
  return [...seedMap.values()];
}

/**
 * Step 2 of course-first sync: select a course, then read its assignment list only.
 * Question pages are not opened; each assignment is returned as a seed for on-demand loading.
 */
export async function loadCourseAssignments(
  deps: ScrapeDeps,
  course: Course,
  options: SiteStepOptions = {}
): Promise<CourseAssignmentsResult> {
  const signal = options.signal;
  const emit = (progress: ScrapeProgress) => options.onProgress?.(progress);
  const warnings: string[] = [];
  let pagesScanned = 0;

  const selected = await selectCourseContext(deps, course, options);
  pagesScanned += selected.pagesScanned;
  throwIfAborted(signal);
  emit({
    phase: 'assignments',
    message: `正在读取《${course.name}》的作业列表…`,
    currentUrl: ASSIGNMENT_INDEX_URL,
    pagesScanned,
    assignmentsFound: 0,
    questionsFound: 0
  });

  const loadIndex = async (settleMs: number) => {
    const page = await deps.loader.loadPage(ASSIGNMENT_INDEX_URL, { signal, settleMs, timeoutMs: 30000 });
    pagesScanned += 1;
    const usable = assertLoggedIn(page, pageCandidates(page));
    return { page, usable, seeds: collectAssignmentSeeds(usable) };
  };

  let result = await loadIndex(800);
  // Slow campus pages occasionally render the list after first paint; retry once only when the page is completely empty.
  if (result.seeds.length === 0 && result.usable.every((candidate) => candidate.classification.kind === 'empty')) {
    await sleep(500);
    throwIfAborted(signal);
    result = await loadIndex(1100);
  }

  if (result.seeds.length === 0) {
    warnings.push('该课程下没有找到作业，可能当前账号没有该课程的作业，或作业列表页面结构发生了变化。');
  }
  for (const seed of result.seeds) {
    if (seed.warnings.length > 0) warnings.push(`作业 ${seed.remoteId}：${seed.warnings.join('；')}`);
  }
  emit({
    phase: 'assignments',
    message: result.seeds.length > 0 ? `《${course.name}》共有 ${result.seeds.length} 个作业` : `《${course.name}》未发现作业`,
    currentUrl: result.page.finalUrl,
    pagesScanned,
    assignmentsFound: result.seeds.length,
    questionsFound: 0
  });
  return { seeds: result.seeds, pagesScanned, warnings: dedupeStrings(warnings) };
}

function stubQuestion(
  sourceUrl: string,
  fallbackTitle: string,
  fallbackNumber: string | undefined,
  category: string | undefined,
  assignmentUrl: string,
  warning: string
): Question {
  const emptyDoc = parseHtml('<div></div>');
  const type = inferQuestionType(category, fallbackTitle, '', [], emptyDoc);
  const detail: ExtractedQuestionDetail = {
    title: fallbackTitle || '未命名题目',
    number: fallbackNumber,
    type,
    category,
    delivery: isCodeType(type) ? 'cpp' : 'txt',
    contentText: '',
    options: [],
    blankCount: 0,
    codeTemplate: '',
    requiredLanguage: undefined,
    attachmentLinks: [],
    images: [],
    warnings: [warning],
    sourceUrl
  };
  return {
    id: makeQuestionId(assignmentUrl, sourceUrl, detail.title, detail.number),
    number: detail.number,
    title: detail.title.slice(0, 240),
    type,
    category,
    delivery: detail.delivery,
    contentText: '',
    options: [],
    blankCount: 0,
    codeTemplate: '',
    attachments: [],
    images: [],
    sourceUrl,
    warnings: [warning],
    contentHash: buildContentHash(detail)
  };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw Object.assign(new Error('同步已取消'), { name: 'AbortError' });
  }
}

function assertSiteUrl(url: string, label: string): void {
  if (!isAllowedSiteUrl(url)) throw new Error(`${label}不属于湖南大学课程平台域名，已跳过`);
}

function dedupeStrings(values: string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

// Keep these imports referenced for adapter diagnostics/tests.
export { extractAssignmentList, allElements };
