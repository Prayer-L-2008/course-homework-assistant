import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  shell,
  type MenuItemConstructorOptions,
  type OpenDialogOptions
} from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { IPC } from '../shared/ipc';
import type {
  ApiConfig,
  ApiState,
  ApiTestResult,
  AppSettingsState,
  Assignment,
  AuthState,
  BootstrapState,
  CompilerInfo,
  Course,
  DeliveryType,
  GenerationEvent,
  GenerationRecord,
  ImportSitePageResult,
  Library,
  Question,
  QuestionType,
  ResumeGenerationRequest,
  RunGenerationRequest,
  SyncProgress,
  UpdateQuestionRequest
} from '../shared/types';
import { hasStaleQuestionCache } from '../shared/types';
import type {
  ListModelsPayload,
  LoadAssignmentQuestionsRequest,
  LoadCourseAssignmentsRequest,
  SaveApiPayload,
  TestApiPayload
} from '../shared/api';
import {
  ApiError,
  listModels,
  testApiConnection
} from './ai/client';
import { clearCompilerCache, locateCompiler } from './compiler';
import { handleMainWindowClosed, handleSecondInstance } from './lifecycle';
import { publishGeneration } from './deliver/writer';
import { GenerationService } from './generation/service';
import { SiteBrowser, isAllowedSiteUrl, type LoadedPage } from './site/browser';
import { SITE_PARTITION } from './site/constants';
import { attachmentKind } from './site/attachments';
import {
  buildAssignmentHash,
  buildContentHash,
  detectCourseName,
  extractPageClassification,
  extractQuestionDetailFromDoc,
  makeAssignmentId,
  makeQuestionId,
  parseAssignmentList,
  type PageClassification
} from './site/extract';
import { parseHtml } from './site/html';
import { assignmentRemoteId, isUsableAssignmentTitle, materializeAssignments } from './site/catalog';
import {
  AuthExpiredError,
  checkAuthentication,
  loadCourseAssignments,
  scanCourses,
  scrapeAssignment,
  selectCourseContext,
  type ScrapeDeps,
  type ScrapeProgress
} from './site/scraper';
import {
  GenerationStore,
  LibraryStore,
  SettingsStore,
  buildPaths,
  idleSyncProgress,
  type AppPaths
} from './stores';
import {
  errorMessage,
  isAbortError,
  nowIso,
  shortHash,
  truncate
} from './util';

const APP_ID = 'local.course.homework.assistant';
const DEFAULT_OUTPUT_FOLDER = '作业助手输出';
const AUTH_POLL_MS = 2500;

// Test / development isolation: allows running the app with a temporary data directory.
if (process.env.CG_APP_USER_DATA) {
  app.setPath('userData', path.resolve(process.env.CG_APP_USER_DATA));
}

let mainWindow: BrowserWindow | null = null;
let paths: AppPaths;
let settingsStore: SettingsStore;
let libraryStore: LibraryStore;
let generationStore: GenerationStore;
let siteBrowser: SiteBrowser;
let generationService: GenerationService;
let compilerInfo: CompilerInfo = { available: false, error: '尚未检测编译器' };

let syncState: SyncProgress = idleSyncProgress();
let syncController: AbortController | null = null;
let authState: AuthState = { authenticated: false, loginWindowOpen: false };
let authCheckInFlight: Promise<AuthState> | null = null;

let loginAutoCheck = false;
let loginPollTimer: NodeJS.Timeout | null = null;
let loginCheckBusy = false;
let suppressLoginCloseEvents = 0;

let shuttingDown = false;
let lastLibraryBroadcastGenerationId: string | null = null;
let initialized = false;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sendToRenderer(channel: string, payload: unknown): void {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isDestroyed()) return;
  try {
    mainWindow.webContents.send(channel, payload);
  } catch {
    // The window may be closing; persisted state remains authoritative.
  }
}

function emitAuth(): void {
  sendToRenderer(IPC.eventAuth, authState);
}

function emitLibrary(): void {
  sendToRenderer(IPC.eventLibrary, libraryStore.get());
}

function setSyncState(patch: Partial<SyncProgress>): SyncProgress {
  syncState = { ...syncState, ...patch };
  sendToRenderer(IPC.eventSync, syncState);
  return syncState;
}

function scrapeDeps(): ScrapeDeps {
  return {
    loader: siteBrowser,
    session: siteBrowser.getSession(),
    attachmentsDir: paths.attachmentsDir
  };
}

function getSettingsState(): AppSettingsState {
  return {
    outputDir: settingsStore.getOutputDir(),
    compiler: compilerInfo,
    userDataDir: paths.root,
    sitePartition: SITE_PARTITION,
    appVersion: app.getVersion()
  };
}

function requireObject(value: unknown, label = '请求参数'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`);
  return value as Record<string, unknown>;
}

function optionalString(value: unknown, maxLength = 4096, label = '参数'): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new Error(`${label}必须是文本`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) throw new Error(`${label}过长（最多 ${maxLength} 个字符）`);
  return trimmed;
}

function requiredString(value: unknown, maxLength = 512, label = '参数'): string {
  const parsed = optionalString(value, maxLength, label);
  if (!parsed) throw new Error(`缺少${label}`);
  return parsed;
}

function isPathInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Only files downloaded by the app into its own attachments directory may be read or opened via IPC. */
function resolveAttachmentFile(localPath: string): string {
  const resolved = path.resolve(localPath);
  if (!isPathInside(paths.attachmentsDir, resolved)) {
    throw new Error('只能访问应用下载的题目附件');
  }
  return resolved;
}

function imageMimeFromPath(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.svg') return 'image/svg+xml';
  return undefined;
}

function friendlyError(error: unknown): Error {
  if (error instanceof ApiError) return new Error(error.message);
  if (error instanceof Error) return new Error(error.message);
  return new Error(String(error));
}

// ---------------------------------------------------------------------------
// Authentication / login window orchestration
// ---------------------------------------------------------------------------

function clearLoginPoll(): void {
  if (loginPollTimer) {
    clearTimeout(loginPollTimer);
    loginPollTimer = null;
  }
}

async function refreshAuth(): Promise<AuthState> {
  if (authCheckInFlight) return authCheckInFlight;
  const run = (async () => {
    try {
      const result = await checkAuthentication(siteBrowser);
      authState = {
        authenticated: result.authenticated,
        checkedAt: result.checkedAt,
        error: result.error,
        loginWindowOpen: Boolean(siteBrowser.getLoginWindow())
      };
    } catch (error) {
      authState = {
        authenticated: false,
        checkedAt: nowIso(),
        error: isAbortError(error) ? '检查登录状态已取消' : `检查登录状态失败：${errorMessage(error)}`,
        loginWindowOpen: Boolean(siteBrowser.getLoginWindow())
      };
    }
    emitAuth();
    return authState;
  })();
  authCheckInFlight = run;
  try {
    return await run;
  } finally {
    if (authCheckInFlight === run) authCheckInFlight = null;
  }
}

function scheduleLoginPoll(): void {
  clearLoginPoll();
  if (!loginAutoCheck || shuttingDown) return;
  loginPollTimer = setTimeout(() => {
    loginPollTimer = null;
    void pollLoginWindow();
  }, AUTH_POLL_MS);
  loginPollTimer.unref?.();
}

async function pollLoginWindow(): Promise<void> {
  if (!loginAutoCheck || shuttingDown) return;
  if (!siteBrowser.getLoginWindow()) {
    loginAutoCheck = false;
    return;
  }
  if (loginCheckBusy || syncState.running || generationService?.activeGenerationId) {
    scheduleLoginPoll();
    return;
  }
  loginCheckBusy = true;
  try {
    const next = await refreshAuth();
    if (next.authenticated && siteBrowser.getLoginWindow()) {
      loginAutoCheck = false;
      siteBrowser.closeLoginWindow();
      maybeAutoSync();
      return;
    }
  } finally {
    loginCheckBusy = false;
    if (loginAutoCheck && siteBrowser.getLoginWindow()) scheduleLoginPoll();
  }
}

function onLoginWindowNavigated(): void {
  if (!loginAutoCheck) return;
  scheduleLoginPoll();
}

function onLoginWindowClosed(): void {
  if (suppressLoginCloseEvents > 0) {
    suppressLoginCloseEvents -= 1;
    return;
  }
  const wasAuthenticated = authState.authenticated;
  loginAutoCheck = false;
  clearLoginPoll();
  if (shuttingDown) return;
  void (async () => {
    const next = await refreshAuth();
    if (!wasAuthenticated && next.authenticated) maybeAutoSync();
  })();
}

function authLoginErrorState(message: string): AuthState {
  authState = {
    authenticated: false,
    checkedAt: nowIso(),
    error: message,
    loginWindowOpen: Boolean(siteBrowser.getLoginWindow())
  };
  emitAuth();
  return authState;
}

// ---------------------------------------------------------------------------
// Site reading orchestration (course-first, on-demand loading)
// ---------------------------------------------------------------------------

function maybeAutoSync(): void {
  if (shuttingDown) return;
  if (syncState.running) return;
  if (generationService?.activeGenerationId) return;
  void runSync();
}

function beginSiteOperation(
  phase: SyncProgress['phase'],
  message: string,
  patch: Partial<SyncProgress> = {}
): AbortController {
  if (syncState.running) throw new Error('正在读取课程平台，请等待当前操作完成');
  if (generationService?.activeGenerationId) {
    throw new Error('已有答案生成任务正在运行，请等待完成或取消后再读取作业');
  }
  const controller = new AbortController();
  syncController = controller;
  setSyncState({
    running: true,
    phase,
    message,
    currentUrl: undefined,
    pagesScanned: 0,
    coursesFound: libraryStore.get().courses.length,
    assignmentsFound: 0,
    questionsFound: 0,
    error: undefined,
    ...patch
  });
  return controller;
}

function isAuthExpiredError(error: unknown): boolean {
  return error instanceof AuthExpiredError || (error instanceof Error && error.name === 'AuthExpiredError');
}

/** Settles a failed site operation into sync / auth state and returns the user-facing message. */
function settleSiteError(controller: AbortController, error: unknown, prefix: string): string {
  if (isAbortError(error) || controller.signal.aborted) {
    setSyncState({
      running: false,
      phase: 'cancelled',
      message: '读取已取消',
      currentUrl: undefined,
      error: undefined
    });
    return '读取已取消';
  }
  if (isAuthExpiredError(error)) {
    const message = error instanceof Error && error.message ? error.message : '登录状态已失效，请重新登录课程平台';
    authLoginErrorState(message);
    setSyncState({
      running: false,
      phase: 'error',
      message,
      currentUrl: undefined,
      error: message
    });
    return message;
  }
  const message = errorMessage(error);
  setSyncState({
    running: false,
    phase: 'error',
    message: `${prefix}：${message}`,
    currentUrl: undefined,
    error: message
  });
  return message;
}

/** Step 1 (global sync): refresh login state and read only the course directory. */
async function runSync(): Promise<void> {
  if (shuttingDown) return;
  if (syncState.running) return;
  if (generationService?.activeGenerationId) return;
  let controller: AbortController;
  try {
    controller = beginSiteOperation('checking-auth', '正在检查登录状态…');
  } catch {
    return;
  }

  try {
    const auth = await checkAuthentication(siteBrowser, { signal: controller.signal });
    authState = {
      authenticated: auth.authenticated,
      checkedAt: auth.checkedAt,
      error: auth.error,
      loginWindowOpen: Boolean(siteBrowser.getLoginWindow())
    };
    emitAuth();

    if (!auth.authenticated) {
      const message = auth.error || '尚未登录课程平台，请先完成登录';
      setSyncState({
        running: false,
        phase: 'error',
        message,
        error: message,
        currentUrl: undefined
      });
      return;
    }

    setSyncState({ phase: 'courses', message: '正在读取课程列表…', currentUrl: undefined, pagesScanned: 0 });
    const result = await scanCourses(scrapeDeps(), {
      signal: controller.signal,
      onProgress: (progress) => {
        if (controller.signal.aborted) return;
        setSyncState({
          phase: 'courses',
          message: progress.message,
          currentUrl: progress.currentUrl,
          pagesScanned: progress.pagesScanned,
          coursesFound: 0,
          assignmentsFound: 0,
          questionsFound: 0
        });
      }
    });
    await libraryStore.replaceCourses(result.courses);
    emitLibrary();
    const warning = result.warnings.length ? `；${truncate(result.warnings[0], 160)}` : '';
    setSyncState({
      running: false,
      phase: 'done',
      message: result.courses.length
        ? `课程列表已更新：共 ${result.courses.length} 门课程，点击课程读取作业${warning}`
        : `未发现课程，请确认当前账号已选课或刷新课程列表${warning}`,
      currentUrl: undefined,
      pagesScanned: result.pagesScanned,
      coursesFound: result.courses.length,
      assignmentsFound: 0,
      questionsFound: 0,
      error: undefined
    });
  } catch (error) {
    settleSiteError(controller, error, '同步失败');
  } finally {
    if (syncController === controller) syncController = null;
  }
}

function trustedAssignmentTitle(assignment: Assignment): string | undefined {
  if (!isUsableAssignmentTitle(assignment.title)) return undefined;
  const fallback = `作业 ${assignment.remoteId ?? assignmentRemoteId(assignment.url)}`;
  if (assignment.title.trim() === fallback) return undefined;
  if (assignment.warnings.some((warning) => warning.includes('未能从列表页读取'))) return undefined;
  return assignment.title;
}

/** Step 2: load the assignment stubs for one course (does not open any question pages). */
async function loadAssignmentsForCourse(courseId: string, force: boolean): Promise<Library> {
  if (syncState.running) throw new Error('正在读取课程平台，请稍候完成后再试');
  if (generationService?.activeGenerationId) {
    throw new Error('已有答案生成任务正在运行，请等待完成或取消后再读取作业');
  }
  const course = libraryStore.get().courses.find((item) => item.id === courseId);
  if (!course) throw new Error('课程不存在，请先刷新课程列表');
  if (course.assignmentsLoaded && !force) return libraryStore.get();

  const controller = beginSiteOperation('assignments', `正在进入课程《${course.name}》…`);
  try {
    const result = await loadCourseAssignments(scrapeDeps(), course, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (controller.signal.aborted) return;
        setSyncState({
          phase: 'assignments',
          message: progress.message,
          currentUrl: progress.currentUrl,
          pagesScanned: progress.pagesScanned,
          coursesFound: libraryStore.get().courses.length,
          assignmentsFound: progress.assignmentsFound,
          questionsFound: 0
        });
      }
    });
    const existing = libraryStore.get().assignments.filter((item) => item.courseId === course.id);
    const stubs = materializeAssignments(course, result.seeds, existing);
    const library = await libraryStore.replaceCourseAssignments(course.id, stubs);
    emitLibrary();
    const warning = result.warnings.length ? `；${truncate(result.warnings[0], 160)}` : '';
    const loadedCount = stubs.filter((item) => item.questionsLoaded === true || item.questions.length > 0).length;
    setSyncState({
      running: false,
      phase: 'done',
      message: stubs.length
        ? `《${course.name}》共有 ${stubs.length} 个作业${loadedCount ? `（${loadedCount} 个已有缓存题目）` : ''}，点击作业读取题目${warning}`
        : `《${course.name}》下没有找到作业${warning}`,
      currentUrl: undefined,
      pagesScanned: result.pagesScanned,
      coursesFound: library.courses.length,
      assignmentsFound: stubs.length,
      questionsFound: stubs.reduce((sum, item) => sum + item.questions.length, 0),
      error: undefined
    });
    return library;
  } catch (error) {
    const message = settleSiteError(controller, error, '读取作业列表失败');
    throw new Error(message);
  } finally {
    if (syncController === controller) syncController = null;
  }
}

/** Step 3: select the course context and scrape one assignment's questions on demand. */
async function loadQuestionsForAssignment(assignmentId: string, force: boolean): Promise<Assignment> {
  if (syncState.running) throw new Error('正在读取课程平台，请稍候完成后再试');
  if (generationService?.activeGenerationId) {
    throw new Error('已有答案生成任务正在运行，请等待完成或取消后再读取题目');
  }
  const snapshot = libraryStore.get();
  const assignment = snapshot.assignments.find((item) => item.id === assignmentId);
  if (!assignment) throw new Error('作业不存在，请重新读取该课程的作业列表');
  const cached = assignment.questionsLoaded === true || assignment.questions.length > 0;
  if (!force && cached && !hasStaleQuestionCache(assignment.questions)) return assignment;
  const course = snapshot.courses.find((item) => item.id === assignment.courseId);
  if (!course) throw new Error('课程信息不存在，请先刷新课程列表');

  const controller = beginSiteOperation('questions', `正在切换课程并读取《${assignment.title}》的题目…`, {
    coursesFound: snapshot.courses.length,
    assignmentsFound: 1
  });
  let selectionPages = 0;
  let questionPages = 0;
  let questionsFound = 0;
  try {
    const selected = await selectCourseContext(scrapeDeps(), course, { signal: controller.signal });
    selectionPages = selected.pagesScanned;
    setSyncState({
      phase: 'questions',
      message: `正在读取《${assignment.title}》的题目…`,
      currentUrl: assignment.url,
      pagesScanned: selectionPages,
      coursesFound: snapshot.courses.length,
      assignmentsFound: 1,
      questionsFound: 0
    });
    const fresh = await scrapeAssignment(scrapeDeps(), assignment, {
      signal: controller.signal,
      titleOverride: trustedAssignmentTitle(assignment),
      courseOverride: { id: course.id, name: course.name },
      maxPages: 160,
      onProgress: (progress: ScrapeProgress) => {
        if (controller.signal.aborted) return;
        questionPages = Math.max(questionPages, progress.pagesScanned);
        questionsFound = Math.max(questionsFound, progress.questionsFound);
        setSyncState({
          phase: 'questions',
          message: progress.message,
          currentUrl: progress.currentUrl,
          pagesScanned: selectionPages + progress.pagesScanned,
          coursesFound: snapshot.courses.length,
          assignmentsFound: 1,
          questionsFound: progress.questionsFound
        });
      }
    });
    const updated = await libraryStore.updateAssignment(assignment.id, (target) => {
      Object.assign(target, fresh);
      target.id = assignment.id;
      target.courseId = course.id;
      target.courseName = course.name;
      target.questionsLoaded = true;
      target.questionsSyncedAt = nowIso();
    });
    emitLibrary();
    setSyncState({
      running: false,
      phase: 'done',
      message: fresh.questions.length > 0
        ? `《${updated.title}》已读取 ${fresh.questions.length} 道题，双击题卡可查看完整题目`
        : `《${updated.title}》没有解析到题目`,
      currentUrl: undefined,
      pagesScanned: selectionPages + questionPages,
      coursesFound: snapshot.courses.length,
      assignmentsFound: 1,
      questionsFound: Math.max(questionsFound, fresh.questions.length),
      error: undefined
    });
    return updated;
  } catch (error) {
    const message = settleSiteError(controller, error, '读取题目失败');
    throw new Error(message);
  } finally {
    if (syncController === controller) syncController = null;
  }
}

// ---------------------------------------------------------------------------
// Site session cleanup / current-page import
// ---------------------------------------------------------------------------

async function clearSiteSession(): Promise<AuthState> {
  loginAutoCheck = false;
  clearLoginPoll();
  syncController?.abort();
  generationService.cancelGeneration();
  const hadLoginWindow = Boolean(siteBrowser.getLoginWindow());
  if (hadLoginWindow) suppressLoginCloseEvents += 1;
  try {
    await siteBrowser.clearSiteData();
  } finally {
    authState = { authenticated: false, checkedAt: nowIso(), error: undefined, loginWindowOpen: false };
    emitAuth();
  }
  return authState;
}

interface VisibleCandidate {
  url: string;
  html: string;
  doc: ReturnType<typeof parseHtml>;
  classification: PageClassification;
}

function visibleCandidates(page: LoadedPage): VisibleCandidate[] {
  const sources: Array<{ url: string; html: string }> = [];
  sources.push({ url: page.finalUrl, html: page.html });
  for (const frame of page.frames ?? []) {
    if (!frame.html || !frame.html.trim()) continue;
    const frameUrl = frame.url && isAllowedSiteUrl(frame.url) ? frame.url : page.finalUrl;
    sources.push({ url: frameUrl, html: frame.html });
  }
  const candidates: VisibleCandidate[] = [];
  for (const source of sources) {
    if (!source.html || !source.html.trim()) continue;
    const doc = parseHtml(source.html);
    let classification: PageClassification;
    try {
      classification = extractPageClassification(source.html, source.url);
    } catch {
      classification = { kind: 'unknown', login: false, title: '', warnings: ['页面解析异常'] };
    }
    candidates.push({ ...source, doc, classification });
  }
  return candidates;
}

function buildImportedSingleQuestion(
  candidate: VisibleCandidate
): Assignment {
  const fallbackTitle = candidate.classification.title || '手动导入的题目';
  const detail = extractQuestionDetailFromDoc(
    candidate.doc,
    candidate.url,
    fallbackTitle,
    candidate.classification.courseName
  );
  const hasContent =
    Boolean(detail.title.trim()) ||
    Boolean(detail.contentText.trim()) ||
    Boolean(detail.codeTemplate.trim()) ||
    detail.options.length > 0 ||
    detail.attachmentLinks.length > 0 ||
    detail.images.length > 0;
  if (!hasContent) throw new Error('未能从当前页面识别到题目内容');

  const title = detail.title.trim() || fallbackTitle;
  const courseName = candidate.classification.courseName || detectCourseName(candidate.doc, candidate.url) || '手动导入';
  const contentHash = buildContentHash(detail);
  const warnings = [
    ...detail.warnings,
    '此题目通过“导入当前页面”手动导入，图片与附件未下载到本地；如答案依赖图片或附件，请改用“同步全部作业”。'
  ];
  const question: Question = {
    id: makeQuestionId(candidate.url, candidate.url, title, detail.number),
    number: detail.number,
    title,
    type: detail.type,
    category: detail.category,
    delivery: detail.delivery,
    contentText: detail.contentText,
    options: detail.options,
    blankCount: detail.blankCount,
    codeTemplate: detail.codeTemplate,
    requiredLanguage: detail.requiredLanguage,
    attachments: detail.attachmentLinks.map((link) => ({
      id: shortHash(`${link.url}|${link.name}`, 12),
      name: link.name,
      url: link.url,
      kind: attachmentKind(link.name),
      note: '手动导入时未下载该附件'
    })),
    images: detail.images.map((image) => ({ url: image.url, alt: image.alt, note: '手动导入时未下载图片' })),
    sourceUrl: candidate.url,
    warnings,
    contentHash
  };
  return {
    id: makeAssignmentId(candidate.url),
    courseId: `manual-${shortHash(courseName, 10)}`,
    courseName,
    title: candidate.classification.title && candidate.classification.title !== fallbackTitle ? candidate.classification.title : title,
    url: candidate.url,
    questionCount: 1,
    questions: [question],
    syncedAt: nowIso(),
    contentHash: buildAssignmentHash([question]),
    warnings: ['此作业通过“导入当前页面”手动导入，图片与附件未下载；如需完整内容请使用“同步全部作业”。']
  };
}

async function importCurrentSitePage(): Promise<ImportSitePageResult> {
  if (syncState.running) {
    return { ok: false, message: '正在同步作业，请等待同步完成后再导入' };
  }
  if (generationService.activeGenerationId) {
    return { ok: false, message: '正在生成答案，请等待生成结束或取消后再导入' };
  }
  let page: LoadedPage;
  try {
    page = await siteBrowser.captureVisiblePage();
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }

  const candidates = visibleCandidates(page);
  const loginCandidate = candidates.find((item) => item.classification.kind === 'login' || item.classification.login);
  const listCandidate = candidates.find((item) => item.classification.kind === 'assignment-list');
  const questionCandidate = candidates.find((item) => item.classification.kind === 'question');
  if (!listCandidate && !questionCandidate) {
    if (loginCandidate) {
      return { ok: false, message: '当前页面是登录页。请先在平台窗口中登录，并打开要导入的作业页面。' };
    }
    return { ok: false, message: '当前页面没有可导入的作业或题目。请在平台窗口中打开某个作业（题目列表页或题目详情页）后再点击“导入当前页面”。' };
  }

  try {
    let imported: Assignment;
    if (listCandidate) {
      const classification = listCandidate.classification;
      const parsed = parseAssignmentList(listCandidate.doc, listCandidate.url);
      const courseName = classification.courseName || parsed.courseName || detectCourseName(listCandidate.doc, listCandidate.url) || '手动导入';
      const title = classification.title || parsed.title || '手动导入的作业';
      const pseudo: Assignment = {
        id: makeAssignmentId(listCandidate.url),
        courseId: `manual-${shortHash(courseName, 10)}`,
        courseName,
        title,
        url: listCandidate.url,
        questionCount: classification.questionItems?.length ?? parsed.items.length,
        questions: [],
        syncedAt: nowIso(),
        contentHash: '',
        warnings: []
      };
      imported = await scrapeAssignment(scrapeDeps(), pseudo, { maxPages: 160 });
      imported.courseId = pseudo.courseId;
      imported.courseName = courseName;
      imported.title = title;
    } else {
      imported = buildImportedSingleQuestion(questionCandidate!);
    }
    const questionCount = imported.questions.length;
    if (questionCount === 0) {
      return { ok: false, message: '当前页面没有识别到题目，无法导入。' };
    }
    await libraryStore.mergeAssignments([imported]);
    emitLibrary();
    return {
      ok: true,
      message: `已导入“${imported.title}”，共 ${questionCount} 道题。`,
      imported: questionCount,
      assignments: [imported.title]
    };
  } catch (error) {
    if (error instanceof AuthExpiredError || (error instanceof Error && error.name === 'AuthExpiredError')) {
      authLoginErrorState('登录状态已失效，请重新登录课程平台');
      return { ok: false, message: '登录状态已失效，请重新登录课程平台后再导入。' };
    }
    return { ok: false, message: `导入失败：${errorMessage(error)}` };
  }
}

// ---------------------------------------------------------------------------
// API configuration helpers
// ---------------------------------------------------------------------------

function resolveApiInput(payload: TestApiPayload | ListModelsPayload): { baseUrl: string; model: string; apiKey: string } {
  const stored = settingsStore.getApiState();
  const baseUrl = optionalString(payload?.baseUrl, 2048, 'Base URL') ?? stored.baseUrl;
  const model = optionalString(payload?.model, 256, '模型名称') ?? stored.model;
  const apiKey = optionalString(payload?.apiKey, 8192, 'API Key') ?? settingsStore.getApiKey() ?? '';
  return { baseUrl, model, apiKey };
}

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------

function validateQuestionUpdate(value: unknown): UpdateQuestionRequest {
  const payload = requireObject(value);
  const assignmentId = requiredString(payload.assignmentId, 256, '作业 ID');
  const questionId = requiredString(payload.questionId, 256, '题目 ID');
  const delivery = payload.delivery === undefined ? undefined : (payload.delivery as DeliveryType);
  if (delivery !== undefined && delivery !== 'txt' && delivery !== 'cpp' && delivery !== 'zip') {
    throw new Error('不支持的交付格式');
  }
  const allowedTypes: QuestionType[] = [
    'single-choice',
    'multiple-choice',
    'true-false',
    'fill-blank',
    'code-fill',
    'code-fix',
    'programming',
    'short-answer',
    'calculation',
    'file-upload',
    'other',
    'unknown'
  ];
  let type: QuestionType | undefined;
  if (payload.type !== undefined) {
    if (typeof payload.type !== 'string' || !allowedTypes.includes(payload.type as QuestionType)) {
      throw new Error('不支持的题型');
    }
    type = payload.type as QuestionType;
  }
  return { assignmentId, questionId, delivery, type };
}

function stringList(value: unknown, label: string, max = 1000): string[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(`${label}无效`);
  const ids = value.map((item) => requiredString(item, 256, label));
  return [...new Set(ids)];
}

function registerIpc(): void {
  ipcMain.handle(IPC.bootstrap, async (): Promise<BootstrapState> => {
    const apiState = settingsStore.getApiState();
    return {
      auth: authState,
      api: apiState,
      sync: syncState,
      library: libraryStore.get(),
      settings: getSettingsState(),
      generations: await generationStore.list()
    };
  });

  ipcMain.handle(IPC.authOpenLogin, async () => {
    loginAutoCheck = !authState.authenticated;
    const win = await siteBrowser.openLoginWindow();
    authState = { ...authState, loginWindowOpen: Boolean(win) };
    emitAuth();
    scheduleLoginPoll();
  });

  ipcMain.handle(IPC.authCheck, async (): Promise<AuthState> => {
    const wasAuthenticated = authState.authenticated;
    const next = await refreshAuth();
    if (!wasAuthenticated && next.authenticated) maybeAutoSync();
    return next;
  });

  ipcMain.handle(IPC.authLogout, async (): Promise<AuthState> => clearSiteSession());

  ipcMain.handle(IPC.syncStart, async (): Promise<void> => {
    if (generationService.activeGenerationId) {
      throw new Error('已有答案生成任务正在运行，请等待完成或取消后再同步作业');
    }
    if (!syncState.running) await runSync();
  });

  ipcMain.handle(IPC.syncCancel, async (): Promise<void> => {
    syncController?.abort();
  });

  ipcMain.handle(IPC.libraryLoadAssignments, async (_event, raw: unknown): Promise<Library> => {
    const payload = requireObject(raw) as Partial<LoadCourseAssignmentsRequest> & Record<string, unknown>;
    const courseId = requiredString(payload.courseId, 256, '课程 ID');
    const force = payload.force === true;
    return loadAssignmentsForCourse(courseId, force);
  });

  ipcMain.handle(IPC.libraryLoadQuestions, async (_event, raw: unknown): Promise<Library> => {
    const payload = requireObject(raw) as Partial<LoadAssignmentQuestionsRequest> & Record<string, unknown>;
    const assignmentId = requiredString(payload.assignmentId, 256, '作业 ID');
    const force = payload.force === true;
    await loadQuestionsForAssignment(assignmentId, force);
    return libraryStore.get();
  });

  ipcMain.handle(IPC.apiSave, async (_event, raw: unknown): Promise<ApiState> => {
    const payload = requireObject(raw) as Partial<SaveApiPayload> & Record<string, unknown>;
    const preset =
      typeof payload.preset === 'string' && payload.preset.trim() ? payload.preset.trim().slice(0, 64) : 'custom';
    const baseUrl = requiredString(payload.baseUrl, 2048, 'Base URL');
    const model = requiredString(payload.model, 256, '模型名称');
    const supportsVision = typeof payload.supportsVision === 'boolean' ? payload.supportsVision : false;
    const apiKey = optionalString(payload.apiKey, 8192, 'API Key');
    try {
      await settingsStore.saveApiConfig({ preset, baseUrl, model, supportsVision });
      if (apiKey) await settingsStore.setApiKey(apiKey);
    } catch (error) {
      throw friendlyError(error);
    }
    return settingsStore.getApiState();
  });

  ipcMain.handle(IPC.apiClearKey, async (): Promise<ApiState> => {
    await settingsStore.clearApiKey();
    return settingsStore.getApiState();
  });

  ipcMain.handle(IPC.apiTest, async (_event, raw: unknown): Promise<ApiTestResult> => {
    const payload = (raw ?? {}) as TestApiPayload;
    let input: { baseUrl: string; model: string; apiKey: string };
    try {
      input = resolveApiInput(payload);
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
    if (!input.apiKey) {
      return { ok: false, message: '请先填写并保存 API Key，或先在输入框中填入 API Key 再测试' };
    }
    const usedStoredKey = !optionalString(payload?.apiKey, 8192, 'API Key');
    try {
      const result = await testApiConnection(input);
      return { ...result, usedStoredKey };
    } catch (error) {
      return { ok: false, message: `连接测试失败：${errorMessage(error)}`, usedStoredKey };
    }
  });

  ipcMain.handle(IPC.apiListModels, async (_event, raw: unknown): Promise<string[]> => {
    const payload = (raw ?? {}) as ListModelsPayload;
    const input = resolveApiInput(payload);
    if (!input.apiKey) throw new Error('请先填写并保存 API Key');
    try {
      return await listModels(input, { timeoutMs: 30000 });
    } catch (error) {
      throw friendlyError(error);
    }
  });

  ipcMain.handle(IPC.generationStart, async (_event, raw: unknown): Promise<GenerationRecord> => {
    const payload = requireObject(raw) as Partial<RunGenerationRequest> & Record<string, unknown>;
    const assignmentId = requiredString(payload.assignmentId, 256, '作业 ID');
    const questionIds = stringList(payload.questionIds, '所选题目');
    if (questionIds.length === 0) throw new Error('请先勾选要生成答案的题目');
    const explainQuestionIds = stringList(payload.explainQuestionIds, '讲解选项');
    if (explainQuestionIds.some((id) => !questionIds.includes(id))) {
      throw new Error('讲解选项只能从已勾选的题目中选择');
    }
    if (syncState.running) throw new Error('正在同步作业，请等待同步完成后再生成答案');
    if (generationService.activeGenerationId) throw new Error('已有生成任务正在运行，请先等待完成或取消');
    try {
      const record = await generationService.startGeneration({ assignmentId, questionIds, explainQuestionIds });
      lastLibraryBroadcastGenerationId = record.id;
      return record;
    } catch (error) {
      if (error instanceof AuthExpiredError || (error instanceof Error && error.name === 'AuthExpiredError')) {
        authLoginErrorState('登录状态已失效，请重新登录课程平台');
        throw new Error('登录状态已失效，请重新登录课程平台后再生成答案');
      }
      throw friendlyError(error);
    }
  });

  ipcMain.handle(IPC.generationResume, async (_event, raw: unknown): Promise<GenerationRecord> => {
    const payload = requireObject(raw) as Partial<ResumeGenerationRequest> & Record<string, unknown>;
    const generationId = requiredString(payload.generationId, 160, '生成记录 ID');
    const questionIds = payload.questionIds === undefined ? undefined : stringList(payload.questionIds, '题目 ID');
    const explainQuestionIds =
      payload.explainQuestionIds === undefined ? undefined : stringList(payload.explainQuestionIds, '讲解选项');
    if (questionIds && explainQuestionIds?.some((id) => !questionIds.includes(id))) {
      throw new Error('讲解选项只能从所选题目中选择');
    }
    if (syncState.running) throw new Error('正在同步作业，请等待同步完成后再生成答案');
    if (generationService.activeGenerationId) throw new Error('已有生成任务正在运行，请先等待完成或取消');
    try {
      const record = await generationService.resumeGeneration({
        generationId,
        questionIds,
        explainQuestionIds
      });
      lastLibraryBroadcastGenerationId = record.id;
      return record;
    } catch (error) {
      if (error instanceof AuthExpiredError || (error instanceof Error && error.name === 'AuthExpiredError')) {
        authLoginErrorState('登录状态已失效，请重新登录课程平台');
        throw new Error('登录状态已失效，请重新登录课程平台后再继续生成');
      }
      throw friendlyError(error);
    }
  });

  ipcMain.handle(IPC.generationCancel, async (): Promise<void> => {
    generationService.cancelGeneration();
  });

  ipcMain.handle(IPC.generationList, async (): Promise<GenerationRecord[]> => generationStore.list());

  ipcMain.handle(IPC.generationGet, async (_event, raw: unknown): Promise<GenerationRecord | null> => {
    const generationId = requiredString(raw, 160, '生成记录 ID');
    return generationStore.get(generationId);
  });

  ipcMain.handle(IPC.libraryGet, async (): Promise<Library> => libraryStore.get());

  ipcMain.handle(IPC.libraryReadImage, async (_event, raw: unknown): Promise<string | null> => {
    if (typeof raw !== 'string' || !raw.trim()) return null;
    const value = raw.trim();
    // Older libraries may embed a small data URL directly instead of a downloaded file.
    if (/^data:image\/(?:png|jpe?g|gif|webp|bmp);base64,/i.test(value)) return value;
    const filePath = resolveAttachmentFile(value);
    const mime = imageMimeFromPath(filePath);
    if (!mime) return null;
    try {
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > 20 * 1024 * 1024) return null;
      const buffer = await fs.readFile(filePath);
      return `data:${mime};base64,${buffer.toString('base64')}`;
    } catch {
      return null;
    }
  });

  ipcMain.handle(IPC.libraryOpenAttachment, async (_event, raw: unknown): Promise<void> => {
    const localPath = requiredString(raw, 2048, '附件路径');
    const filePath = resolveAttachmentFile(localPath);
    try {
      await fs.access(filePath);
    } catch {
      throw new Error('附件文件不存在，请重新读取该作业');
    }
    const error = await shell.openPath(filePath);
    if (error) throw new Error(`无法打开附件：${error}`);
  });

  ipcMain.handle(IPC.questionUpdate, async (_event, raw: unknown): Promise<Library> => {
    const request = validateQuestionUpdate(raw);
    try {
      await generationService.updateQuestion(request);
    } catch (error) {
      throw friendlyError(error);
    }
    emitLibrary();
    return libraryStore.get();
  });

  ipcMain.handle(IPC.settingsChooseOutputDir, async (): Promise<AppSettingsState | null> => {
    const options: OpenDialogOptions = {
      title: '选择答案输出目录',
      defaultPath: settingsStore.getOutputDir(),
      properties: ['openDirectory', 'createDirectory']
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    await settingsStore.setOutputDir(result.filePaths[0]);
    return getSettingsState();
  });

  ipcMain.handle(IPC.settingsOpenOutputDir, async (): Promise<void> => {
    const dir = settingsStore.getOutputDir();
    await fs.mkdir(dir, { recursive: true }).catch(() => undefined);
    const error = await shell.openPath(dir);
    if (error) throw new Error(`无法打开输出目录：${error}`);
  });

  ipcMain.handle(IPC.settingsOpenPath, async (_event, raw: unknown): Promise<void> => {
    const target = requiredString(raw, 2048, '路径');
    const resolved = path.resolve(target);
    const records = await generationStore.list();
    const allowedRoots = [settingsStore.getOutputDir(), ...records.map((record) => record.outputDir).filter(Boolean)] as string[];
    if (!allowedRoots.some((root) => isPathInside(root, resolved))) {
      throw new Error('只能打开输出目录中的文件');
    }
    try {
      await fs.access(resolved);
    } catch {
      throw new Error('文件不存在或已被移动，请重新生成或检查输出目录');
    }
    const error = await shell.openPath(resolved);
    if (error) throw new Error(`无法打开文件：${error}`);
  });

  ipcMain.handle(IPC.settingsRefreshCompiler, async (): Promise<AppSettingsState> => {
    clearCompilerCache();
    compilerInfo = await locateCompiler({ refresh: true });
    return getSettingsState();
  });

  ipcMain.handle(IPC.siteOpenBrowser, async (): Promise<void> => {
    loginAutoCheck = false;
    clearLoginPoll();
    const win = await siteBrowser.openLoginWindow();
    authState = { ...authState, loginWindowOpen: Boolean(win) };
    emitAuth();
  });

  ipcMain.handle(IPC.siteImportCurrent, async (): Promise<ImportSitePageResult> => importCurrentSitePage());

  ipcMain.handle(IPC.siteClearData, async (): Promise<AuthState> => clearSiteSession());

  ipcMain.handle(IPC.openExternal, async (_event, raw: unknown): Promise<void> => {
    const url = requiredString(raw, 2048, '链接');
    if (!isAllowedSiteUrl(url)) throw new Error('只允许打开湖南大学课程平台链接');
    await shell.openExternal(url);
  });
}

// ---------------------------------------------------------------------------
// Window / menu / app lifecycle
// ---------------------------------------------------------------------------

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: '文件',
      submenu: [
        {
          label: '打开输出目录',
          click: () => {
            void (async () => {
              try {
                const dir = settingsStore.getOutputDir();
                await fs.mkdir(dir, { recursive: true }).catch(() => undefined);
                const error = await shell.openPath(dir);
                if (error) throw new Error(error);
              } catch (error) {
                dialog.showErrorBox('无法打开输出目录', errorMessage(error));
              }
            })();
          }
        },
        { type: 'separator' },
        { label: '退出', role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      ]
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', role: 'reload' },
        { label: '开发者工具', role: 'toggleDevTools' },
        { type: 'separator' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { label: '重置缩放', role: 'resetZoom' }
      ]
    },
    {
      label: '帮助',
      submenu: [
        {
          label: '关于课程作业助手',
          click: () => {
            if (mainWindow) {
              void dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: '关于课程作业助手',
                message: '课程作业助手',
                detail: `版本 ${app.getVersion()}\n非官方课程作业同步与答案生成桌面应用。\n数据仅保存在本机，不随本应用上传到任何第三方服务器。`
              });
            }
          }
        }
      ]
    }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createMainWindow(): void {
  const win = new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1060,
    minHeight: 700,
    show: false,
    title: '课程作业助手',
    backgroundColor: '#f4f6fb',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload is compiled as CommonJS with a local IPC constants module; site windows remain fully sandboxed.
      sandbox: false,
      webSecurity: true,
      spellcheck: false
    }
  });
  mainWindow = win;

  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show();
      if (process.env.CG_OPEN_DEVTOOLS === '1') win.webContents.openDevTools({ mode: 'detach' });
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedSiteUrl(url)) void shell.openExternal(url).catch(() => undefined);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const allowed = (devUrl && url.startsWith(devUrl)) || url.startsWith('file://');
    if (!allowed) {
      event.preventDefault();
      if (isAllowedSiteUrl(url)) void shell.openExternal(url).catch(() => undefined);
    }
  });

  win.on('closed', () => {
    if (mainWindow !== win) return;
    mainWindow = null;
    handleMainWindowClosed({
      platform: process.platform,
      shuttingDown,
      destroySiteBrowser: () => {
        try {
          if (siteBrowser) siteBrowser.destroy();
        } catch {
          // ignore window teardown errors
        }
      },
      quitApp: () => app.quit()
    });
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl).catch((error) => {
      dialog.showErrorBox('界面加载失败', `无法加载开发服务器 ${devServerUrl}：${errorMessage(error)}`);
      if (!win.isVisible()) win.show();
    });
  } else {
    const indexFile = path.join(app.getAppPath(), 'dist-renderer', 'index.html');
    void win.loadFile(indexFile).catch((error) => {
      dialog.showErrorBox('界面加载失败', `无法加载界面文件 ${indexFile}：${errorMessage(error)}`);
      if (!win.isVisible()) win.show();
    });
  }
}

async function bootstrap(): Promise<void> {
  app.setAppUserModelId(APP_ID);
  const root = process.env.CG_APP_USER_DATA
    ? path.resolve(process.env.CG_APP_USER_DATA)
    : app.getPath('userData');
  paths = buildPaths(root);
  const defaultOutputDir = path.join(app.getPath('documents'), DEFAULT_OUTPUT_FOLDER);

  settingsStore = new SettingsStore(paths, defaultOutputDir);
  libraryStore = new LibraryStore(paths.libraryFile);
  generationStore = new GenerationStore(paths.generationsDir);

  await settingsStore.init();
  await libraryStore.init();
  await generationStore.init();
  await generationStore.recoverInterrupted();
  compilerInfo = await locateCompiler();

  siteBrowser = new SiteBrowser({
    onLoginWindowClosed: () => onLoginWindowClosed(),
    onLoginWindowNavigated: () => onLoginWindowNavigated()
  });

  generationService = new GenerationService({
    libraryStore,
    generationStore,
    settingsStore,
    calibrate: async (assignment, signal) => {
      const course = libraryStore.get().courses.find((item) => item.id === assignment.courseId);
      const refreshed = await scrapeAssignment(scrapeDeps(), assignment, {
        signal,
        maxPages: 160,
        titleOverride: trustedAssignmentTitle(assignment),
        courseOverride: course ? { id: course.id, name: course.name } : undefined
      });
      return refreshed;
    },
    getCompiler: async () => {
      compilerInfo = await locateCompiler();
      return compilerInfo;
    },
    onEvent: (record) => {
      if (record.id !== lastLibraryBroadcastGenerationId) {
        lastLibraryBroadcastGenerationId = record.id;
        emitLibrary();
      }
      const authReason = record.status === 'paused' && record.pausedReason && /登录/.test(record.pausedReason);
      if (authReason) {
        authState = {
          ...authState,
          authenticated: false,
          checkedAt: nowIso(),
          error: record.pausedReason
        };
        emitAuth();
      }
      const event: GenerationEvent = { generation: record };
      sendToRenderer(IPC.eventGeneration, event);
    }
  });

  registerIpc();
  buildMenu();
  createMainWindow();

  void (async () => {
    const next = await refreshAuth();
    if (next.authenticated) maybeAutoSync();
  })();
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    handleSecondInstance({ mainWindow, initialized, shuttingDown, createMainWindow });
  });

  app.whenReady().then(async () => {
    try {
      await bootstrap();
      initialized = true;
    } catch (error) {
      dialog.showErrorBox('启动失败', `课程作业助手无法启动：${errorMessage(error)}`);
      app.quit();
    }
  }).catch((error) => {
    dialog.showErrorBox('启动失败', errorMessage(error));
    app.quit();
  });

  app.on('activate', () => {
    if (initialized && !shuttingDown && (!mainWindow || mainWindow.isDestroyed())) createMainWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && !shuttingDown) app.quit();
  });

  app.on('before-quit', () => {
    shuttingDown = true;
    clearLoginPoll();
    syncController?.abort();
    try {
      generationService?.cancelGeneration();
    } catch {
      // ignore shutdown cancellation errors
    }
    try {
      siteBrowser?.destroy();
    } catch {
      // ignore window teardown errors
    }
  });
}
