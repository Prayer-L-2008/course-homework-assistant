import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  Eye,
  FileArchive,
  FileCode,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  KeyRound,
  Loader2,
  LogIn,
  LogOut,
  Paperclip,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
  XCircle
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { JSX } from 'react';
import type {
  ApiState,
  Assignment,
  AuthState,
  Course,
  DeliveryType,
  GenerationRecord,
  Library,
  Question,
  QuestionRun,
  QuestionType,
  SyncProgress
} from '../../../shared/types';
import { hasStaleQuestionCache } from '../../../shared/types';
import { QuestionDetailModal } from '../components/QuestionDetailModal';
import {
  QUESTION_TYPE_OPTIONS,
  SITE_URL,
  baseName,
  completedCount,
  deliveryLabel,
  formatTime,
  isResumable,
  messageOf,
  questionRunStatusLabel,
  questionTypeLabel,
  shortText,
  statusLabel,
  syncPhaseLabel,
  typeCategory,
  type ToastKind
} from '../lib';

export interface WorkspacePageProps {
  auth: AuthState;
  api: ApiState;
  sync: SyncProgress;
  library: Library;
  generations: GenerationRecord[];
  preparingAssignmentId: string | null;
  resuming: boolean;
  onOpenSettings: () => void;
  onLogin: () => Promise<void>;
  onRefreshAuth: () => Promise<void>;
  onLogout: () => Promise<void>;
  onSync: () => Promise<void>;
  onCancelSync: () => Promise<void>;
  onLoadAssignments: (courseId: string, force?: boolean) => Promise<void>;
  onLoadQuestions: (assignmentId: string, force?: boolean) => Promise<void>;
  onUpdateQuestion: (
    assignmentId: string,
    questionId: string,
    patch: { type?: QuestionType; delivery?: DeliveryType }
  ) => Promise<void>;
  onGenerate: (assignmentId: string, questionIds: string[], explainQuestionIds: string[]) => Promise<void>;
  onResume: (
    generationId: string,
    options?: { questionIds?: string[]; explainQuestionIds?: string[] }
  ) => Promise<void>;
  onCancelGeneration: () => Promise<void>;
  onOpenPath: (path: string) => Promise<void>;
  onOpenExternal: (url: string) => Promise<void>;
  onShowHistory: (generationId: string) => void;
  notify: (kind: ToastKind, message: string) => void;
}

interface SetupStepProps {
  index: number;
  title: string;
  description: string;
  done: boolean;
  error?: boolean;
  children: JSX.Element | null;
}

function SetupStep({ index, title, description, done, error, children }: SetupStepProps): JSX.Element {
  return (
    <div className={`setup-step${done ? ' done' : ''}${error ? ' error' : ''}`}>
      <div className="setup-step-head">
        <span className="step-index">{done ? <CheckCircle2 size={18} /> : index}</span>
        <div className="setup-step-title">
          <strong>{title}</strong>
          {done ? <span className="step-badge done">已完成</span> : error ? <span className="step-badge error">需处理</span> : <span className="step-badge">待完成</span>}
        </div>
      </div>
      <p className="setup-step-desc">{description}</p>
      {children ? <div className="setup-step-actions">{children}</div> : null}
    </div>
  );
}

function RunStatusIcon({ status }: { status: QuestionRun['status'] }): JSX.Element {
  if (status === 'done') return <CheckCircle2 size={15} className="qi done" />;
  if (status === 'running') return <Loader2 size={15} className="qi running spin" />;
  if (status === 'failed') return <XCircle size={15} className="qi failed" />;
  return <Circle size={15} className="qi pending" />;
}

function RunCard({
  generation,
  preparing,
  onCancel
}: {
  generation: GenerationRecord | null;
  preparing: boolean;
  onCancel: () => void;
}): JSX.Element {
  if (!generation) {
    return (
      <div className="run-card preparing">
        <div className="run-head">
          <div className="run-title">
            <Loader2 size={17} className="spin" />
            <strong>正在读取题目与附件</strong>
          </div>
          <span className="run-count">准备中</span>
        </div>
        <div className="progress-track indeterminate">
          <div className="progress-fill" />
        </div>
        <p className="run-note">将重新核对题目、下载附件并同步到本地，随后开始调用模型。</p>
      </div>
    );
  }

  const total = generation.questions.length;
  const done = completedCount(generation);
  const failed = generation.questions.filter((question) => question.status === 'failed').length;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  const runningQuestion = generation.questions.find((question) => question.status === 'running');

  return (
    <div className="run-card">
      <div className="run-head">
        <div className="run-title">
          <Loader2 size={17} className="spin" />
          <strong>{preparing ? '正在准备并生成答案' : '正在生成答案'}</strong>
        </div>
        <div className="run-head-right">
          <span className="run-count">
            {done} / {total} 题{percent > 0 ? ` · ${percent}%` : ''}
          </span>
          <button type="button" className="btn tiny danger" onClick={onCancel}>
            <X size={14} />
            取消生成
          </button>
        </div>
      </div>
      <div className="progress-track">
        <div className="progress-fill" style={{ width: `${Math.max(percent, 3)}%` }} />
      </div>
      <p className="run-note">
        {runningQuestion
          ? `正在作答：${runningQuestion.title || `第 ${runningQuestion.order} 题`}（${questionTypeLabel(runningQuestion.type)} · ${deliveryLabel(runningQuestion.delivery)}${runningQuestion.withExplanation ? ' · 附讲解' : ''}）`
          : '正在准备下一道题…'}
        {failed > 0 ? ` · ${failed} 题未成功，完成后可继续重试` : ''}
      </p>
      <div className="run-q-grid">
        {generation.questions.map((question) => (
          <span key={question.questionId} className={`run-q-chip ${question.status}`} title={`${question.title} · ${questionRunStatusLabel(question.status)}`}>
            <RunStatusIcon status={question.status} />
            {question.order}
          </span>
        ))}
      </div>
    </div>
  );
}

interface OutputChip {
  key: string;
  path: string;
  name: string;
  tag: string;
  icon: JSX.Element;
}

function OutputCard({
  generation,
  onOpenPath,
  onShowHistory
}: {
  generation: GenerationRecord;
  onOpenPath: (path: string) => Promise<void>;
  onShowHistory: (generationId: string) => void;
}): JSX.Element {
  const done = completedCount(generation);
  const chips: OutputChip[] = [];
  for (const question of generation.questions) {
    if (question.file) {
      const extension = question.delivery === 'cpp' ? 'cpp' : question.delivery === 'zip' ? 'zip' : 'txt';
      chips.push({
        key: `file-${question.questionId}`,
        path: question.file,
        name: baseName(question.file),
        tag: extension === 'zip' ? 'ZIP' : extension === 'cpp' ? 'CPP' : 'TXT',
        icon:
          extension === 'zip' ? (
            <FileArchive size={15} />
          ) : extension === 'cpp' ? (
            <FileCode size={15} />
          ) : (
            <FileText size={15} />
          )
      });
    }
    if (question.explanationFile) {
      chips.push({
        key: `explain-${question.questionId}`,
        path: question.explanationFile,
        name: baseName(question.explanationFile),
        tag: '讲解',
        icon: <BookOpen size={15} />
      });
    }
  }
  const archiveTarget = generation.archivePath || generation.outputDir;
  return (
    <div className="output-card">
      <div className="output-head">
        <div className="output-title">
          <span className="output-icon">
            <ShieldCheck size={18} />
          </span>
          <div>
            <strong>交付文件已生成</strong>
            <p>
              {done} / {generation.questions.length} 题 · {generation.model} · {formatTime(generation.publishedAt ?? generation.updatedAt)}
            </p>
            <p className="output-naming">按「日期时间-作业名称」生成同名交付文件夹与压缩包，答案放在以题目命名的子文件夹中。</p>
          </div>
        </div>
        <div className="output-actions">
          <button type="button" className="btn small ghost" onClick={() => onShowHistory(generation.id)}>
            查看详细记录
          </button>
          {generation.outputDir ? (
            <button
              type="button"
              className="btn small ghost"
              onClick={() => generation.outputDir && void onOpenPath(generation.outputDir)}
            >
              <FolderOpen size={15} />
              打开交付文件夹
            </button>
          ) : null}
          <button
            type="button"
            className="btn small primary"
            disabled={!archiveTarget}
            onClick={() => archiveTarget && void onOpenPath(archiveTarget)}
          >
            <FileArchive size={15} />
            {generation.archivePath ? '打开交付压缩包' : '打开输出位置'}
          </button>
        </div>
      </div>
      {chips.length > 0 ? (
        <div className="file-grid">
          {chips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className="file-chip"
              title={chip.path}
              onClick={() => void onOpenPath(chip.path)}
            >
              {chip.icon}
              <span>{chip.name}</span>
              <span className="file-tag">{chip.tag}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest('button, select, input, textarea, a, label, summary'));
}

interface QuestionError {
  assignmentId: string;
  message: string;
}

interface CourseError {
  courseId: string;
  message: string;
}

export function WorkspacePage(props: WorkspacePageProps): JSX.Element {
  const {
    auth,
    api,
    sync,
    library,
    generations,
    preparingAssignmentId,
    resuming,
    onOpenSettings,
    onLogin,
    onRefreshAuth,
    onLogout,
    onSync,
    onCancelSync,
    onLoadAssignments,
    onLoadQuestions,
    onUpdateQuestion,
    onGenerate,
    onResume,
    onCancelGeneration,
    onOpenPath,
    onOpenExternal,
    onShowHistory,
    notify
  } = props;

  const assignments = library.assignments;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [expandedCourseId, setExpandedCourseId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [loadedCourseIds, setLoadedCourseIds] = useState<string[]>(() =>
    Array.from(new Set(assignments.map((assignment) => assignment.courseId)))
  );
  const [loadingCourseId, setLoadingCourseId] = useState<string | null>(null);
  const [loadingQuestionId, setLoadingQuestionId] = useState<string | null>(null);
  const [courseError, setCourseError] = useState<CourseError | null>(null);
  const [questionError, setQuestionError] = useState<QuestionError | null>(null);
  const [updatingQuestionId, setUpdatingQuestionId] = useState<string | null>(null);
  const [detailQuestionId, setDetailQuestionId] = useState<string | null>(null);
  const [detailExerciseIndex, setDetailExerciseIndex] = useState(0);
  const [checkedQuestionIds, setCheckedQuestionIds] = useState<string[]>([]);
  const [explainQuestionIds, setExplainQuestionIds] = useState<string[]>([]);
  const loadingCourseRef = useRef<string | null>(null);
  const loadingQuestionRef = useRef<string | null>(null);
  const didInitialExpandRef = useRef(false);
  const selectionAssignmentRef = useRef<string | null>(null);
  const selectionInitializedRef = useRef<string | null>(null);
  const staleRefreshRef = useRef<Set<string>>(new Set());

  const courses = useMemo<Course[]>(() => {
    const map = new Map<string, Course>();
    for (const course of library.courses) map.set(course.id, course);
    for (const assignment of assignments) {
      if (!map.has(assignment.courseId)) {
        map.set(assignment.courseId, {
          id: assignment.courseId,
          name: assignment.courseName || '未分类课程'
        });
      }
    }
    return Array.from(map.values());
  }, [assignments, library.courses]);

  const selected = assignments.find((assignment) => assignment.id === selectedId) ?? null;
  const selectedCourse = selected
    ? courses.find((course) => course.id === selected.courseId) ?? {
        id: selected.courseId,
        name: selected.courseName || '未分类课程'
      }
    : null;
  const selectedStaleQuestions = Boolean(selected && selected.questions.length > 0 && hasStaleQuestionCache(selected.questions));
  const questionsReady = Boolean(
    selected && (selected.questionsLoaded === true || selected.questions.length > 0) && !selectedStaleQuestions
  );
  const selectedLoadingQuestions = Boolean(selected && loadingQuestionId === selected.id);
  const selectedQuestionError = Boolean(selected && questionError?.assignmentId === selected.id);

  useEffect(() => {
    if (courses.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      if (expandedCourseId !== null) setExpandedCourseId(null);
      if (loadedCourseIds.length > 0) setLoadedCourseIds([]);
      didInitialExpandRef.current = false;
      return;
    }
    if (!didInitialExpandRef.current) {
      didInitialExpandRef.current = true;
      const withAssignments = courses.find((course) => assignments.some((assignment) => assignment.courseId === course.id));
      setExpandedCourseId(withAssignments?.id ?? courses[0].id);
    } else if (expandedCourseId && !courses.some((course) => course.id === expandedCourseId)) {
      setExpandedCourseId(null);
    }
  }, [assignments, courses, expandedCourseId, loadedCourseIds.length, selectedId]);

  useEffect(() => {
    if (selectedId && !assignments.some((assignment) => assignment.id === selectedId)) {
      setSelectedId(null);
    }
  }, [assignments, selectedId]);

  useEffect(() => {
    if (!selected) {
      setDetailQuestionId(null);
      return;
    }
    if (detailQuestionId && !selected.questions.some((question) => question.id === detailQuestionId)) {
      setDetailQuestionId(null);
    }
  }, [detailQuestionId, selected]);

  const questionIdsKey = selected ? selected.questions.map((question) => question.id).join('\u0001') : '';

  // Default every question of a newly opened assignment to checked; keep the user's choices while
  // the same assignment is refreshed or updated.
  useEffect(() => {
    const assignmentId = selected?.id ?? null;
    if (!assignmentId) {
      selectionAssignmentRef.current = null;
      selectionInitializedRef.current = null;
      setCheckedQuestionIds((current) => (current.length > 0 ? [] : current));
      setExplainQuestionIds((current) => (current.length > 0 ? [] : current));
      return;
    }
    const ids = selected ? selected.questions.map((question) => question.id) : [];
    const idSet = new Set(ids);
    if (selectionAssignmentRef.current !== assignmentId) {
      selectionAssignmentRef.current = assignmentId;
      selectionInitializedRef.current = questionsReady ? assignmentId : null;
      setCheckedQuestionIds(questionsReady ? ids : []);
      setExplainQuestionIds([]);
      return;
    }
    if (questionsReady && selectionInitializedRef.current !== assignmentId) {
      selectionInitializedRef.current = assignmentId;
      setCheckedQuestionIds((current) => {
        const kept = current.filter((id) => idSet.has(id));
        return kept.length > 0 ? kept : ids;
      });
    } else {
      setCheckedQuestionIds((current) => {
        if (current.every((id) => idSet.has(id))) return current;
        return current.filter((id) => idSet.has(id));
      });
    }
    setExplainQuestionIds((current) => {
      if (current.every((id) => idSet.has(id))) return current;
      return current.filter((id) => idSet.has(id));
    });
  }, [questionIdsKey, questionsReady, selected]);

  const apiReady = api.hasKey && Boolean(api.baseUrl) && Boolean(api.model);
  const hasSynced = courses.length > 0 || Boolean(library.lastSyncAt) || assignments.length > 0;
  const syncDone = hasSynced && !sync.running && sync.phase !== 'error' && sync.phase !== 'cancelled';
  const runningGeneration = generations.find((generation) => generation.status === 'running') ?? null;
  const generationRunning = Boolean(runningGeneration);

  const keyword = query.trim().toLowerCase();
  const visibleCourses = useMemo(() => {
    if (!keyword) return courses;
    return courses.filter(
      (course) =>
        course.name.toLowerCase().includes(keyword) ||
        assignments.some(
          (assignment) =>
            assignment.courseId === course.id && assignment.title.toLowerCase().includes(keyword)
        )
    );
  }, [assignments, courses, keyword]);

  const latestByAssignment = useMemo(() => {
    const map = new Map<string, GenerationRecord>();
    for (const generation of generations) {
      if (!map.has(generation.assignmentId)) map.set(generation.assignmentId, generation);
    }
    return map;
  }, [generations]);

  const isCourseLoaded = (courseId: string): boolean =>
    loadedCourseIds.includes(courseId) || assignments.some((assignment) => assignment.courseId === courseId);

  const loadCourse = async (courseId: string, force: boolean): Promise<void> => {
    if (loadingCourseRef.current || sync.running) return;
    loadingCourseRef.current = courseId;
    setLoadingCourseId(courseId);
    setCourseError(null);
    try {
      await onLoadAssignments(courseId, force);
      setLoadedCourseIds((current) => (current.includes(courseId) ? current : [...current, courseId]));
    } catch (error) {
      setCourseError({ courseId, message: messageOf(error) });
    } finally {
      loadingCourseRef.current = null;
      setLoadingCourseId(null);
    }
  };

  const loadQuestions = async (assignmentId: string, force: boolean): Promise<void> => {
    if (loadingQuestionRef.current || sync.running) return;
    loadingQuestionRef.current = assignmentId;
    setLoadingQuestionId(assignmentId);
    setQuestionError(null);
    try {
      await onLoadQuestions(assignmentId, force);
    } catch (error) {
      setQuestionError({ assignmentId, message: messageOf(error) });
    } finally {
      loadingQuestionRef.current = null;
      setLoadingQuestionId(null);
    }
  };

  // Selecting/expanding a course immediately loads its assignment list once; failures wait for an explicit retry.
  useEffect(() => {
    if (!expandedCourseId || keyword) return;
    if (!auth.authenticated || sync.running) return;
    if (isCourseLoaded(expandedCourseId)) return;
    if (loadingCourseRef.current) return;
    if (courseError?.courseId === expandedCourseId) return;
    void loadCourse(expandedCourseId, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignments, auth.authenticated, courseError, courses, expandedCourseId, keyword, loadingCourseId, sync.running]);

  useEffect(() => {
    if (!selected) return;
    if (selected.questionsLoaded === true && !selectedStaleQuestions) return;
    if (!auth.authenticated) return;
    if (loadingQuestionRef.current || sync.running) return;
    if (questionError?.assignmentId === selected.id) return;
    if (selectedStaleQuestions) {
      // Auto-refresh an old cache at most once per assignment in this window; if the page still
      // cannot be parsed, the normal retry button remains available instead of looping.
      if (staleRefreshRef.current.has(selected.id)) return;
      staleRefreshRef.current.add(selected.id);
    }
    void loadQuestions(selected.id, false);
    // The load flags and error are the only re-run triggers needed here; loadQuestions reads current props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth.authenticated, loadingQuestionId, questionError, selected?.id, selected?.questionsLoaded, selectedStaleQuestions, sync.running]);

  const toggleCourse = (courseId: string): void => {
    if (keyword) {
      setExpandedCourseId(courseId);
      if (!isCourseLoaded(courseId)) void loadCourse(courseId, false);
      return;
    }
    if (expandedCourseId === courseId) {
      setExpandedCourseId(null);
      return;
    }
    setExpandedCourseId(courseId);
    if (!isCourseLoaded(courseId) && !loadingCourseRef.current && !sync.running && auth.authenticated) {
      void loadCourse(courseId, false);
    }
  };

  const selectAssignment = (assignment: Assignment): void => {
    setSelectedId(assignment.id);
    setExpandedCourseId(assignment.courseId);
  };

  const latest = selected ? latestByAssignment.get(selected.id) ?? null : null;
  const runningHere = Boolean(runningGeneration && selected && runningGeneration.assignmentId === selected.id);
  const preparingHere = Boolean(selected && preparingAssignmentId === selected.id);
  const blockedByOther = Boolean(runningGeneration && selected && runningGeneration.assignmentId !== selected.id);
  const latestResumable = latest ? isResumable(latest) : false;
  const workingHere = runningHere || preparingHere;
  const siteBusy = sync.running || generationRunning || Boolean(preparingAssignmentId);
  const detailQuestion = detailQuestionId
    ? selected?.questions.find((question) => question.id === detailQuestionId) ?? null
    : null;
  const detailQuestionIndex = detailQuestion && selected
    ? selected.questions.findIndex((question) => question.id === detailQuestion.id)
    : 0;

  const checkedSet = new Set(checkedQuestionIds);
  const explainSet = new Set(explainQuestionIds);
  const checkedCount = selected ? selected.questions.filter((question) => checkedSet.has(question.id)).length : 0;
  const explainCount = selected
    ? selected.questions.filter((question) => checkedSet.has(question.id) && explainSet.has(question.id)).length
    : 0;
  const allChecked = Boolean(selected && selected.questions.length > 0 && checkedCount === selected.questions.length);

  const toggleCheckedQuestion = (questionId: string, checked: boolean): void => {
    if (checked) {
      setCheckedQuestionIds((current) => (current.includes(questionId) ? current : [...current, questionId]));
    } else {
      setCheckedQuestionIds((current) => current.filter((id) => id !== questionId));
      setExplainQuestionIds((current) => current.filter((id) => id !== questionId));
    }
  };

  const toggleExplainQuestion = (questionId: string, included: boolean): void => {
    if (!checkedSet.has(questionId)) return;
    if (included) {
      setExplainQuestionIds((current) => (current.includes(questionId) ? current : [...current, questionId]));
    } else {
      setExplainQuestionIds((current) => current.filter((id) => id !== questionId));
    }
  };

  const toggleAllChecked = (): void => {
    if (!selected) return;
    if (allChecked) {
      setCheckedQuestionIds([]);
      setExplainQuestionIds([]);
    } else {
      setCheckedQuestionIds(selected.questions.map((question) => question.id));
    }
  };

  const toggleAllExplain = (included: boolean): void => {
    if (!selected) return;
    setExplainQuestionIds(included ? selected.questions.filter((question) => checkedSet.has(question.id)).map((question) => question.id) : []);
  };

  const generateChecked = (): void => {
    if (!selected || checkedCount === 0) return;
    void onGenerate(
      selected.id,
      selected.questions.filter((question) => checkedSet.has(question.id)).map((question) => question.id),
      selected.questions
        .filter((question) => checkedSet.has(question.id) && explainSet.has(question.id))
        .map((question) => question.id)
    );
  };

  const toggleQuestion = async (
    question: Question,
    patch: { type?: QuestionType; delivery?: DeliveryType }
  ): Promise<void> => {
    if (!selected) return;
    setUpdatingQuestionId(question.id);
    try {
      await onUpdateQuestion(selected.id, question.id, patch);
    } finally {
      setUpdatingQuestionId(null);
    }
  };

  let syncBanner: JSX.Element | null = null;
  if (sync.running) {
    syncBanner = (
      <div className="sync-banner running">
        <Loader2 size={18} className="spin" />
        <div className="sync-banner-body">
          <strong>{syncPhaseLabel(sync.phase)}</strong>
          <span>{sync.message || '正在读取课程平台内容…'}</span>
          <div className="sync-banner-meta">
            已扫描 {sync.pagesScanned} 页 · 发现 {sync.coursesFound ?? courses.length} 门课程 · {sync.assignmentsFound} 项作业 · {sync.questionsFound} 道题
          </div>
          {sync.currentUrl ? <div className="sync-banner-url">{sync.currentUrl}</div> : null}
        </div>
        <button type="button" className="btn small ghost" onClick={() => void onCancelSync()}>
          取消操作
        </button>
        <div className="sync-stripe" />
      </div>
    );
  } else if (sync.phase === 'error') {
    syncBanner = (
      <div className="sync-banner error">
        <AlertCircle size={18} />
        <div className="sync-banner-body">
          <strong>读取未完成</strong>
          <span>{sync.error || sync.message || '读取过程中出现错误'}</span>
          <div className="sync-banner-meta">
            已扫描 {sync.pagesScanned} 页 · 已发现 {sync.assignmentsFound} 项作业 · 已保留此前读取的内容
          </div>
        </div>
        {auth.authenticated ? (
          <button type="button" className="btn small ghost" onClick={() => void onSync()}>
            <RotateCcw size={14} />
            重试同步
          </button>
        ) : null}
      </div>
    );
  } else if (sync.phase === 'cancelled') {
    syncBanner = (
      <div className="sync-banner muted">
        <AlertTriangle size={18} />
        <div className="sync-banner-body">
          <strong>操作已取消</strong>
          <span>已读取的课程、作业和题目会保留在本地，可以随时重新同步。</span>
        </div>
        {auth.authenticated ? (
          <button type="button" className="btn small ghost" onClick={() => void onSync()}>
            <RotateCcw size={14} />
            重新同步
          </button>
        ) : null}
      </div>
    );
  }

  const loginActionLabel = auth.loginWindowOpen ? '登录窗口已打开' : auth.authenticated ? '重新登录' : '登录课程平台';

  return (
    <div className="page workspace-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">WORKBENCH</div>
          <h1>作业工作台</h1>
          <p>登录课程平台并连接模型 API，先同步课程，再按需展开课程读取作业与题目，生成可直接交付的答案文件。</p>
        </div>
        <div className="page-head-actions">
          <button type="button" className="btn ghost" onClick={() => void onOpenExternal(SITE_URL)}>
            <ExternalLink size={15} />
            打开课程平台
          </button>
        </div>
      </header>

      <section className={`setup-panel${auth.authenticated && apiReady && syncDone ? ' all-done' : ''}`} aria-label="开始使用">
        <SetupStep
          index={1}
          title="登录课程平台"
          done={auth.authenticated}
          error={!auth.authenticated && Boolean(auth.error) && !auth.loginWindowOpen}
          description={
            auth.authenticated
              ? '平台会话有效。应用会在本机保存登录状态，用于读取你的课程与作业。'
              : auth.loginWindowOpen
                ? '请在弹出的课程平台窗口中完成登录，成功后窗口会自动关闭并继续。'
                : auth.error
                  ? `登录状态检查失败：${auth.error}`
                  : '点击登录后，在弹出的课程平台窗口中输入账号密码，应用会自动检测登录结果。'
          }
        >
          <div className="step-action-row">
            {auth.authenticated ? (
              <>
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => {
                    if (!auth.loginWindowOpen) {
                      void onRefreshAuth();
                      notify('info', '正在刷新登录状态…');
                    }
                  }}
                  disabled={auth.loginWindowOpen}
                >
                  <RefreshCw size={14} />
                  检查登录
                </button>
                <button
                  type="button"
                  className="btn small ghost"
                  onClick={() => void onLogin()}
                  disabled={auth.loginWindowOpen}
                >
                  <LogIn size={14} />
                  切换账号
                </button>
                <button type="button" className="btn small text" onClick={() => void onLogout()}>
                  <LogOut size={14} />
                  退出登录
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="btn small primary"
                  onClick={() => void onLogin()}
                  disabled={auth.loginWindowOpen}
                >
                  <LogIn size={14} />
                  {loginActionLabel}
                </button>
                {auth.loginWindowOpen ? (
                  <button type="button" className="btn small ghost" onClick={() => void onRefreshAuth()}>
                    <RefreshCw size={14} />
                    手动检查
                  </button>
                ) : null}
              </>
            )}
          </div>
        </SetupStep>

        <SetupStep
          index={2}
          title="配置模型 API"
          done={apiReady}
          description={
            apiReady
              ? `当前模型：${api.model}。密钥仅保存在本机，并使用系统安全存储加密。`
              : api.hasKey
                ? 'API 密钥已保存，请补全接口地址与模型名称。'
                : '填写 OpenAI 兼容接口的 API Key、Base URL 与模型名称，用于生成答案。'
          }
        >
          <button type="button" className="btn small primary" onClick={onOpenSettings}>
            <KeyRound size={14} />
            {apiReady ? '修改 API 配置' : '去配置 API'}
          </button>
        </SetupStep>

        <SetupStep
          index={3}
          title="同步课程与作业"
          done={syncDone}
          error={sync.phase === 'error' || sync.phase === 'cancelled'}
          description={
            sync.running
              ? `${syncPhaseLabel(sync.phase)}：${sync.message || '正在读取课程平台内容…'}`
              : hasSynced
                ? `已读取 ${courses.length} 门课程、${assignments.length} 项作业。展开课程可按需读取作业，点击作业可读取题目；上次同步：${formatTime(library.lastSyncAt)}。`
                : auth.authenticated
                  ? '一键读取你账号下的全部课程。作业列表与题目会在展开课程或点击作业时再按需读取。'
                  : '登录课程平台后，可一键同步你的课程与已加载的作业。'
          }
        >
          <button
            type="button"
            className="btn small primary"
            onClick={() => (sync.running ? void onCancelSync() : void onSync())}
            disabled={(!auth.authenticated && !sync.running) || generationRunning || Boolean(preparingAssignmentId)}
            title={!auth.authenticated ? '请先登录课程平台' : undefined}
          >
            {sync.running ? (
              <>
                <X size={14} />
                取消操作
              </>
            ) : hasSynced ? (
              <>
                <RefreshCw size={14} />
                重新同步
              </>
            ) : (
              <>
                <Sparkles size={14} />
                开始同步
              </>
            )}
          </button>
        </SetupStep>
      </section>

      {syncBanner}

      {courses.length === 0 ? (
        <section className="empty-state">
          <div className="empty-art" aria-hidden="true">
            <div className="empty-art-ring ring-one" />
            <div className="empty-art-ring ring-two" />
            <div className="empty-art-core">
              {sync.running ? <Loader2 size={38} className="spin" /> : <BookOpen size={38} />}
            </div>
            <span className="empty-dot dot-a" />
            <span className="empty-dot dot-b" />
            <span className="empty-dot dot-c" />
          </div>
          <h2>{sync.running ? '正在读取你的课程' : '还没有读取到课程'}</h2>
          <p>
            {sync.running
              ? '应用正在登录后的课程平台中读取课程列表，读取完成后即可按课程查看作业。'
              : auth.authenticated
                ? '点击「开始同步」，应用会先读取你账号下的全部课程。之后展开课程即可按需读取作业，点击作业再读取题目，不必一次性等待所有内容加载。'
                : '先完成第 1 步登录课程平台，再点击「开始同步」。也可以先配置模型 API，为生成答案做好准备。'}
          </p>
          <div className="empty-actions">
            {!auth.authenticated ? (
              <button type="button" className="btn primary" onClick={() => void onLogin()} disabled={auth.loginWindowOpen}>
                <LogIn size={16} />
                {loginActionLabel}
              </button>
            ) : (
              <button type="button" className="btn primary" onClick={() => void onSync()} disabled={sync.running || generationRunning || Boolean(preparingAssignmentId)}>
                {sync.running ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                {sync.running ? '正在同步…' : '同步课程与作业'}
              </button>
            )}
            {!apiReady ? (
              <button type="button" className="btn ghost" onClick={onOpenSettings}>
                <KeyRound size={16} />
                配置 API
              </button>
            ) : null}
          </div>
          <div className="empty-tip">
            <AlertCircle size={14} />
            提示：读取题目后，双击题目卡片即可查看完整题干、选项、代码模板、图片和附件。
          </div>
        </section>
      ) : (
        <div className="workspace-grid">
          <section className="list-panel" aria-label="课程与作业列表">
            <div className="list-head">
              <div>
                <h2>课程与作业</h2>
                <span className="muted">
                  {courses.length} 门课程 · 已加载 {assignments.length} 项作业
                </span>
              </div>
              <button
                type="button"
                className="btn tiny ghost"
                onClick={() => void onSync()}
                disabled={sync.running || !auth.authenticated || generationRunning || Boolean(preparingAssignmentId)}
                title={!auth.authenticated ? '请先登录课程平台' : '重新同步课程列表'}
              >
                <RefreshCw size={13} className={sync.running ? 'spin' : ''} />
                同步
              </button>
            </div>
            <div className="search-box">
              <Search size={15} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索课程或作业标题"
                aria-label="搜索课程或作业标题"
              />
              {query ? (
                <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label="清空搜索">
                  <X size={14} />
                </button>
              ) : null}
            </div>
            <div className="course-list">
              {visibleCourses.length === 0 ? (
                <div className="list-empty">
                  {keyword
                    ? `没有匹配「${query}」的课程或已加载作业。未加载的课程请先展开课程读取作业列表。`
                    : '还没有课程，点击右上角「同步」读取课程列表。'}
                </div>
              ) : (
                visibleCourses.map((course) => {
                  const items = assignments.filter((assignment) => assignment.courseId === course.id);
                  const courseNameMatches = !keyword || course.name.toLowerCase().includes(keyword);
                  const visibleItems = keyword && !courseNameMatches
                    ? items.filter((assignment) => assignment.title.toLowerCase().includes(keyword))
                    : items;
                  const expanded = Boolean(keyword) || expandedCourseId === course.id;
                  const loading = loadingCourseId === course.id;
                  const loaded = isCourseLoaded(course.id);
                  const errorHere = courseError?.courseId === course.id;
                  return (
                    <div key={course.id} className={`course-group${expanded ? ' expanded' : ''}`}>
                      <div className="course-row">
                        <button
                          type="button"
                          className="course-toggle"
                          onClick={() => toggleCourse(course.id)}
                          aria-expanded={expanded}
                        >
                          <span className="course-chevron">
                            {loading ? <Loader2 size={15} className="spin" /> : expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                          </span>
                          <span className="course-icon">
                            <BookOpen size={15} />
                          </span>
                          <span className="course-info">
                            <strong>{course.name || '未命名课程'}</strong>
                            <small>{loaded ? `${items.length} 项作业` : sync.running ? '等待读取' : '点击读取作业'}</small>
                          </span>
                        </button>
                        <button
                          type="button"
                          className="course-refresh"
                          title="重新读取该课程的作业列表"
                          aria-label={`重新读取 ${course.name} 的作业列表`}
                          disabled={loading || siteBusy || !auth.authenticated}
                          onClick={() => void loadCourse(course.id, true)}
                        >
                          <RefreshCw size={13} className={loading ? 'spin' : ''} />
                        </button>
                      </div>

                      {expanded ? (
                        <div className="course-body">
                          {loading ? (
                            <div className="course-note loading">
                              <Loader2 size={14} className="spin" />
                              <span>正在读取作业列表…</span>
                            </div>
                          ) : errorHere ? (
                            <div className="course-note error">
                              <span>{courseError?.message || '作业列表读取失败'}</span>
                              <button
                                type="button"
                                className="btn tiny ghost"
                                disabled={siteBusy}
                                onClick={() => void loadCourse(course.id, true)}
                              >
                                重试
                              </button>
                            </div>
                          ) : !loaded ? (
                            <div className="course-note">
                              <span>展开课程后按需读取作业列表。</span>
                              <button
                                type="button"
                                className="btn tiny primary"
                                disabled={siteBusy || !auth.authenticated}
                                onClick={() => void loadCourse(course.id, false)}
                              >
                                读取作业列表
                              </button>
                            </div>
                          ) : visibleItems.length === 0 ? (
                            <div className="course-note">
                              <span>{keyword && !courseNameMatches ? '该课程下没有匹配的作业。' : '该课程暂无作业。'}</span>
                              {!keyword ? (
                                <button
                                  type="button"
                                  className="btn tiny ghost"
                                  disabled={siteBusy || !auth.authenticated}
                                  onClick={() => void loadCourse(course.id, true)}
                                >
                                  重新读取
                                </button>
                              ) : null}
                            </div>
                          ) : (
                            visibleItems.map((assignment) => {
                              const record = latestByAssignment.get(assignment.id);
                              const active = assignment.id === selectedId;
                              const assignmentLoaded =
                                (assignment.questionsLoaded === true || assignment.questions.length > 0) &&
                                !hasStaleQuestionCache(assignment.questions);
                              return (
                                <button
                                  key={assignment.id}
                                  type="button"
                                  className={`assignment-item${active ? ' active' : ''}`}
                                  onClick={() => selectAssignment(assignment)}
                                >
                                  <div className="assignment-item-top">
                                    <strong>{assignment.title || '未命名作业'}</strong>
                                    {record ? (
                                      <span className={`mini-status ${record.status}`}>{statusLabel(record.status)}</span>
                                    ) : null}
                                  </div>
                                  <div className="assignment-item-meta">
                                    <span>{assignmentLoaded ? `${assignment.questions.length} 道题` : '题目未读取'}</span>
                                    {assignment.dueText ? (
                                      <span className="due">
                                        <Clock size={12} />
                                        {assignment.dueText}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="assignment-item-foot">
                                    <span>{assignment.statusText || '已读取'}</span>
                                    <span>{formatTime(assignment.syncedAt)}</span>
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })
              )}
            </div>
          </section>

          <section className="detail-panel" aria-label="作业详情">
            {!selected ? (
              <div className="detail-empty">
                <div className="detail-empty-icon">
                  <BookOpen size={24} />
                </div>
                <strong>{courses.length > 0 ? '展开左侧课程，选择一项作业' : '请先同步课程'}</strong>
                <p>课程和作业不会一次性全部加载。展开课程读取作业列表，点击作业后再读取题目内容。</p>
              </div>
            ) : (
              <>
                <div className="detail-head">
                  <div className="detail-title-block">
                    <div className="detail-eyebrow">
                      <BookOpen size={14} />
                      <span>{selectedCourse?.name || selected.courseName || '未分类课程'}</span>
                      <span className="sep">/</span>
                      <span>{questionsReady ? `${selected.questions.length} 道题` : '题目待读取'}</span>
                    </div>
                    <h2>{selected.title || '未命名作业'}</h2>
                    <div className="detail-meta">
                      {selected.dueText ? (
                        <span>
                          <Clock size={13} />
                          {selected.dueText}
                        </span>
                      ) : null}
                      {selected.statusText ? <span>{selected.statusText}</span> : null}
                      <span>
                        {selected.questionsSyncedAt
                          ? `题目读取于 ${formatTime(selected.questionsSyncedAt)}`
                          : `加入列表于 ${formatTime(selected.syncedAt)}`}
                      </span>
                    </div>
                  </div>
                  <div className="detail-actions">
                    <button
                      type="button"
                      className="btn small ghost"
                      onClick={() => void onOpenExternal(selected.url)}
                      title="在浏览器中打开作业原网页"
                    >
                      <ExternalLink size={14} />
                      原网页
                    </button>
                    {!workingHere && auth.authenticated && (questionsReady || selectedLoadingQuestions) ? (
                      <button
                        type="button"
                        className="btn small ghost"
                        onClick={() => {
                          if (selectedLoadingQuestions) void onCancelSync();
                          else void loadQuestions(selected.id, true);
                        }}
                        disabled={selectedLoadingQuestions ? false : siteBusy && !sync.running}
                        title="重新读取这项作业的题目、图片与附件"
                      >
                        {selectedLoadingQuestions ? <X size={14} /> : <RefreshCw size={14} />}
                        {selectedLoadingQuestions ? '取消读取' : '重新读取题目'}
                      </button>
                    ) : null}
                    {workingHere ? (
                      <button type="button" className="btn small danger" onClick={() => void onCancelGeneration()}>
                        <X size={14} />
                        取消生成
                      </button>
                    ) : !auth.authenticated && !questionsReady ? (
                      <button type="button" className="btn primary" onClick={() => void onLogin()} disabled={auth.loginWindowOpen}>
                        <LogIn size={16} />
                        登录后读取题目
                      </button>
                    ) : !apiReady ? (
                      <button
                        type="button"
                        className="btn primary"
                        onClick={onOpenSettings}
                        disabled={Boolean(runningGeneration) || Boolean(preparingAssignmentId)}
                      >
                        <KeyRound size={16} />
                        配置 API 后生成
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn primary"
                        onClick={generateChecked}
                        disabled={
                          Boolean(runningGeneration) ||
                          Boolean(preparingAssignmentId) ||
                          resuming ||
                          sync.running ||
                          selectedLoadingQuestions ||
                          !questionsReady ||
                          checkedCount === 0
                        }
                        title={
                          blockedByOther
                            ? '另一项作业正在生成，请等待完成或先取消'
                            : !questionsReady
                              ? '请先读取题目，再生成答案'
                              : checkedCount === 0
                                ? '请在题目列表中至少勾选一道题'
                                : undefined
                        }
                      >
                        {preparingHere ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
                        {preparingHere
                          ? '正在准备…'
                          : !questionsReady
                            ? '读取题目后生成'
                            : checkedCount === 0
                              ? '请先勾选题目'
                              : blockedByOther
                                ? '其他作业生成中'
                                : `生成所选题目（${checkedCount} 题）`}
                      </button>
                    )}
                  </div>
                </div>

                {blockedByOther && runningGeneration ? (
                  <div className="inline-note info">
                    <Loader2 size={15} className="spin" />
                    <span>
                      「{runningGeneration.assignmentTitle || '另一项作业'}」正在生成答案，同一时间仅支持生成一项作业。
                    </span>
                    <button type="button" className="btn tiny ghost" onClick={() => void onCancelGeneration()}>
                      取消该任务
                    </button>
                  </div>
                ) : null}

                {workingHere ? (
                  <RunCard generation={runningHere ? runningGeneration : null} preparing={preparingHere} onCancel={() => void onCancelGeneration()} />
                ) : null}

                {!workingHere && selected.warnings.length > 0 ? (
                  <div className="inline-note warning">
                    <AlertTriangle size={15} />
                    <div>
                      {selected.warnings.map((warning, index) => (
                        <div key={index}>{warning}</div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {!workingHere && latest && latest.status === 'completed' && latest.outputDir ? (
                  <OutputCard
                    generation={latest}
                    onOpenPath={onOpenPath}
                    onShowHistory={onShowHistory}
                  />
                ) : null}

                {!workingHere && latest && latestResumable && latest.status !== 'running' ? (
                  <div className="resume-card">
                    <div className="resume-text">
                      <div className="resume-title">
                        {latest.status === 'paused' ? <AlertCircle size={16} /> : <AlertTriangle size={16} />}
                        <strong>
                          {latest.status === 'paused' ? '上次生成已暂停' : `上次生成${statusLabel(latest.status)}`}
                        </strong>
                        <span className="resume-count">
                          已完成 {completedCount(latest)} / {latest.questions.length} 题
                        </span>
                      </div>
                      <p>
                        {latest.pausedReason ||
                          latest.error ||
                          '继续后将从尚未完成的题目开始，已生成的结果会被保留。'}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => void onResume(latest.id)}
                      disabled={Boolean(runningGeneration) || Boolean(preparingAssignmentId) || resuming}
                    >
                      {resuming ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                      {resuming ? '正在继续…' : '继续未完成题目'}
                    </button>
                  </div>
                ) : null}

                {selectedLoadingQuestions ? (
                  <div className="questions-loading" role="status">
                    <span className="questions-loading-icon">
                      <Loader2 size={26} className="spin" />
                    </span>
                    <h3>正在读取题目内容…</h3>
                    <p>应用会在课程平台中打开这项作业，提取题干、选项、代码模板、图片和附件，请稍候。</p>
                  </div>
                ) : selectedQuestionError ? (
                  <div className="questions-loading error" role="alert">
                    <span className="questions-loading-icon error">
                      <AlertCircle size={26} />
                    </span>
                    <h3>题目读取失败</h3>
                    <p>{questionError?.message || '无法读取这项作业的题目，请稍后重试。'}</p>
                    <div className="questions-loading-actions">
                      <button
                        type="button"
                        className="btn small primary"
                        disabled={siteBusy || !auth.authenticated}
                        onClick={() => void loadQuestions(selected.id, true)}
                      >
                        <RefreshCw size={14} />
                        重新读取题目
                      </button>
                      <button type="button" className="btn small ghost" onClick={() => void onOpenExternal(selected.url)}>
                        <ExternalLink size={14} />
                        打开原网页
                      </button>
                    </div>
                  </div>
                ) : !questionsReady ? (
                  <div className="questions-loading">
                    <span className="questions-loading-icon">
                      <FileText size={26} />
                    </span>
                    <h3>这项作业的题目还没有读取</h3>
                    <p>题目、图片和附件不会在同步课程时一次性加载。点击下方按钮读取这项作业的题目内容。</p>
                    <div className="questions-loading-actions">
                      {auth.authenticated ? (
                        <button
                          type="button"
                          className="btn small primary"
                          disabled={siteBusy || selectedLoadingQuestions}
                          onClick={() => void loadQuestions(selected.id, true)}
                        >
                          <FileText size={14} />
                          读取题目
                        </button>
                      ) : (
                        <button type="button" className="btn small primary" onClick={() => void onLogin()} disabled={auth.loginWindowOpen}>
                          <LogIn size={14} />
                          登录后读取题目
                        </button>
                      )}
                    </div>
                  </div>
                ) : selected.questions.length === 0 ? (
                  <div className="no-questions">
                    <div className="no-questions-icon">
                      <FileText size={26} />
                    </div>
                    <h3>这项作业还没有题目内容</h3>
                    <p>
                      已读取作业页面，但没有识别到题目。可能是页面需要重新登录、作业尚未开放，或页面结构与预期不同。可以重新读取题目，或在课程平台中打开该作业后再试。
                    </p>
                    <button
                      type="button"
                      className="btn ghost small"
                      onClick={() => void loadQuestions(selected.id, true)}
                      disabled={siteBusy || !auth.authenticated}
                    >
                      <RefreshCw size={14} />
                      重新读取题目
                    </button>
                  </div>
                ) : (
                  <div className="questions-block">
                    <div className="questions-head">
                      <div>
                        <h3>题目与交付格式</h3>
                        <p>勾选要生成答案的题目，并可逐题选择是否附带讲解；双击题卡可查看题目原文。如识别有误，可在生成前手动调整题型和交付格式。</p>
                      </div>
                      <span className="questions-count">{selected.questions.length} 题</span>
                    </div>
                    <div className="selection-toolbar" aria-label="题目选择">
                      <div className="selection-summary">
                        <span className="selection-count">已选 {checkedCount} / {selected.questions.length} 题</span>
                        <span className="selection-explain">
                          <BookOpen size={13} />
                          附讲解 {explainCount} 题
                        </span>
                      </div>
                      <div className="selection-actions">
                        <button type="button" className="btn tiny ghost" onClick={toggleAllChecked}>
                          {allChecked ? '取消全选' : '全选题目'}
                        </button>
                        <button
                          type="button"
                          className="btn tiny ghost"
                          onClick={() => toggleAllExplain(true)}
                          disabled={checkedCount === 0 || explainCount === checkedCount}
                        >
                          全部附讲解
                        </button>
                        <button
                          type="button"
                          className="btn tiny ghost"
                          onClick={() => toggleAllExplain(false)}
                          disabled={explainCount === 0}
                        >
                          全部不带讲解
                        </button>
                      </div>
                    </div>
                    <div className="question-list">
                      {selected.questions.map((question, index) => {
                        const updating = updatingQuestionId === question.id;
                        const codeLike = typeCategory(question.type) === 'code';
                        const checked = checkedSet.has(question.id);
                        const explained = checked && explainSet.has(question.id);
                        const questionLabel = question.title || `第 ${index + 1} 题`;
                        return (
                          <article
                            key={question.id}
                            className={`question-card${updating ? ' updating' : ''}${checked ? ' selected' : ''}`}
                            onDoubleClick={(event) => {
                              if (isInteractiveTarget(event.target)) return;
                              setDetailExerciseIndex(index);
                              setDetailQuestionId(question.id);
                            }}
                            title="双击查看完整题目"
                          >
                            <div className="question-main">
                              <label
                                className="q-check"
                                title={checked ? '取消勾选此题' : '勾选此题'}
                                onClick={(event) => event.stopPropagation()}
                                onDoubleClick={(event) => event.stopPropagation()}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={workingHere}
                                  onChange={(event) => toggleCheckedQuestion(question.id, event.target.checked)}
                                  aria-label={`选择题目：${questionLabel}`}
                                />
                              </label>
                              <div className="q-number">{question.number || index + 1}</div>
                              <div className="q-content">
                                <div className="q-title-row">
                                  <h4>{question.title || `第 ${index + 1} 题`}</h4>
                                  <span className={`type-pill ${typeCategory(question.type)}`}>{questionTypeLabel(question.type)}</span>
                                  <label
                                    className={`q-explain-toggle${explained ? ' active' : ''}${checked ? '' : ' disabled'}`}
                                    title={
                                      checked
                                        ? explained
                                          ? '已选择附带讲解，点击取消'
                                          : '生成答案时同时生成讲解文档'
                                        : '先勾选题目，再选择是否附带讲解'
                                    }
                                    onClick={(event) => event.stopPropagation()}
                                    onDoubleClick={(event) => event.stopPropagation()}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={explained}
                                      disabled={!checked || workingHere}
                                      onChange={(event) => toggleExplainQuestion(question.id, event.target.checked)}
                                      aria-label={`${questionLabel} 附带讲解`}
                                    />
                                    <BookOpen size={12} />
                                    附带讲解
                                  </label>
                                  {question.blankCount > 1 ? <span className="meta-pill">{question.blankCount} 个空</span> : null}
                                  {question.images.length > 0 ? (
                                    <span className="meta-pill">
                                      <ImageIcon size={12} />
                                      {question.images.length} 张图片
                                    </span>
                                  ) : null}
                                  {question.attachments.length > 0 ? (
                                    <span className="meta-pill">
                                      <Paperclip size={12} />
                                      {question.attachments.length} 个附件
                                    </span>
                                  ) : null}
                                </div>
                                <p className="q-preview">
                                  {shortText(question.contentText || '题干内容为图片或附件，请参考原网页或模型识别结果。', 220)}
                                </p>
                                <div className="q-foot-row">
                                  {question.codeTemplate ? (
                                    <div className="q-code-hint">
                                      <FileCode size={13} />
                                      包含代码模板{question.requiredLanguage ? `（${question.requiredLanguage}）` : ''}
                                    </div>
                                  ) : <span />}
                                  <button
                                    type="button"
                                    className="q-detail-btn"
                                    onClick={() => {
                                      setDetailExerciseIndex(index);
                                      setDetailQuestionId(question.id);
                                    }}
                                  >
                                    <Eye size={13} />
                                    查看详情
                                  </button>
                                </div>
                                {question.warnings.length > 0 ? (
                                  <div className="q-warnings">
                                    {question.warnings.map((warning, warningIndex) => (
                                      <span key={warningIndex}>
                                        <AlertTriangle size={12} />
                                        {warning}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            </div>
                            <div className="q-controls">
                              <label className="control-field">
                                <span>识别题型</span>
                                <select
                                  value={question.type}
                                  disabled={updating || workingHere}
                                  onChange={(event) =>
                                    void toggleQuestion(question, { type: event.target.value as QuestionType })
                                  }
                                  aria-label={`${question.title} 的题型`}
                                >
                                  {QUESTION_TYPE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <div className="control-field">
                                <span>交付格式</span>
                                {question.delivery === 'zip' ? (
                                  <div className="zip-format-note">
                                    <FileArchive size={13} />
                                    ZIP 压缩包（文件上传题）
                                  </div>
                                ) : (
                                  <div className="segmented" role="group" aria-label={`${question.title} 的交付格式`}>
                                    <button
                                      type="button"
                                      className={`${question.delivery === 'txt' ? 'active' : ''}`}
                                      disabled={updating || workingHere}
                                      onClick={() => {
                                        if (question.delivery !== 'txt') void toggleQuestion(question, { delivery: 'txt' });
                                      }}
                                    >
                                      <FileText size={13} />
                                      文本文档
                                    </button>
                                    <button
                                      type="button"
                                      className={`${question.delivery === 'cpp' ? 'active' : ''}${codeLike && question.delivery === 'cpp' ? ' suggested' : ''}`}
                                      disabled={updating || workingHere}
                                      onClick={() => {
                                        if (question.delivery !== 'cpp') void toggleQuestion(question, { delivery: 'cpp' });
                                      }}
                                    >
                                      <FileCode size={13} />
                                      CPP 文件
                                    </button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </article>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {detailQuestion ? (
        <QuestionDetailModal
          question={detailQuestion}
          index={detailQuestionIndex >= 0 ? detailQuestionIndex : detailExerciseIndex}
          onClose={() => setDetailQuestionId(null)}
          onOpenExternal={onOpenExternal}
          notify={notify}
        />
      ) : null}
    </div>
  );
}
