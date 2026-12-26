export type QuestionType =
  | 'single-choice'
  | 'multiple-choice'
  | 'true-false'
  | 'fill-blank'
  | 'code-fill'
  | 'code-fix'
  | 'programming'
  | 'short-answer'
  | 'calculation'
  | 'file-upload'
  | 'other'
  | 'unknown';

export type DeliveryType = 'txt' | 'cpp' | 'zip';

/** A plain-text file produced for a file-upload question, with a relative POSIX path. */
export interface GeneratedFile {
  path: string;
  content: string;
}

export interface QuestionOption {
  key: string;
  text: string;
}

export interface QuestionAttachment {
  id: string;
  name: string;
  url: string;
  kind: 'text' | 'pdf' | 'docx' | 'image' | 'other';
  size?: number;
  localPath?: string;
  extractedText?: string;
  note?: string;
}

export interface QuestionImage {
  url: string;
  alt?: string;
  localPath?: string;
  note?: string;
}

export interface Question {
  id: string;
  number?: string;
  title: string;
  type: QuestionType;
  category?: string;
  delivery: DeliveryType;
  contentText: string;
  options: QuestionOption[];
  blankCount: number;
  codeTemplate: string;
  requiredLanguage?: string;
  attachments: QuestionAttachment[];
  images: QuestionImage[];
  sourceUrl: string;
  warnings: string[];
  contentHash: string;
}

export interface Assignment {
  id: string;
  courseId: string;
  courseName: string;
  title: string;
  url: string;
  dueText?: string;
  statusText?: string;
  questionCount: number;
  questions: Question[];
  syncedAt: string;
  contentHash: string;
  warnings: string[];
  /** Platform-side assignment id (assignID), when discovered from a course list. */
  remoteId?: string;
  /** True once the assignment detail page has been read successfully. */
  questionsLoaded?: boolean;
  questionsSyncedAt?: string;
}

const GAP_MARKER_RE = /\/\*__GAP(\d+)__\*\//;

/**
 * True when questions in the local library were saved by an older parser and are missing
 * data that the current parser can read from the platform (multiple-choice options or the
 * real program-fill code template). Such assignments are re-read automatically instead of
 * reusing the incomplete cache.
 */
export function hasStaleQuestionCache(questions: Question[]): boolean {
  return questions.some((question) => {
    const choice =
      question.type === 'single-choice' || question.type === 'multiple-choice' || question.type === 'true-false';
    if (
      choice &&
      question.options.length === 0 &&
      /(?:^|\/)(?:single)?optionList\.jsp/i.test(question.sourceUrl)
    ) {
      return true;
    }
    if (question.type === 'code-fill' && /programFillGapList\.jsp/i.test(question.sourceUrl)) {
      return !GAP_MARKER_RE.test(question.codeTemplate);
    }
    return false;
  });
}

export interface Course {
  id: string;
  name: string;
  /** Platform-side course id (courseID). */
  remoteId?: string;
  /** Canonical URL that selects this course on the platform. */
  url?: string;
  /** True once the list of assignments under this course has been read. */
  assignmentsLoaded?: boolean;
  assignmentsSyncedAt?: string;
  assignmentCount?: number;
  warnings?: string[];
}

export interface Library {
  schemaVersion: 1;
  updatedAt: string;
  courses: Course[];
  assignments: Assignment[];
  lastSyncAt?: string;
}

export type SyncPhase =
  | 'idle'
  | 'checking-auth'
  | 'courses'
  | 'assignments'
  | 'questions'
  | 'discovering'
  | 'extracting'
  | 'downloading'
  | 'done'
  | 'error'
  | 'cancelled';

export interface SyncProgress {
  running: boolean;
  phase: SyncPhase;
  message: string;
  currentUrl?: string;
  pagesScanned: number;
  coursesFound?: number;
  assignmentsFound: number;
  questionsFound: number;
  error?: string;
}

export interface AuthState {
  authenticated: boolean;
  checkedAt?: string;
  error?: string;
  loginWindowOpen: boolean;
}

export interface ApiConfig {
  preset: string;
  baseUrl: string;
  model: string;
  supportsVision: boolean;
}

export interface ApiState extends ApiConfig {
  hasKey: boolean;
  keyEncrypted: boolean;
}

export interface ApiPreset {
  id: string;
  name: string;
  baseUrl: string;
  defaultModel: string;
  note?: string;
}

export const API_PRESETS: ApiPreset[] = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
  { id: 'qwen', name: '通义千问（DashScope 兼容模式）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', defaultModel: 'qwen-plus' },
  { id: 'kimi', name: 'Kimi（Moonshot）', baseUrl: 'https://api.moonshot.cn/v1', defaultModel: 'moonshot-v1-8k' },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', defaultModel: 'deepseek-ai/DeepSeek-V3' },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-4o-mini' },
  { id: 'custom', name: '自定义（OpenAI 兼容）', baseUrl: 'https://api.example.com/v1', defaultModel: '' }
];

export interface ApiTestResult {
  ok: boolean;
  message: string;
  models?: string[];
  latencyMs?: number;
  usedStoredKey?: boolean;
}

export type GenerationStatus = 'running' | 'completed' | 'partial' | 'cancelled' | 'paused' | 'interrupted' | 'failed';
export type QuestionRunStatus = 'pending' | 'running' | 'done' | 'failed';
export type CompileStatus = 'passed' | 'failed' | 'skipped';

export interface AnswerResult {
  answer: string;
  answers: string[];
  code: string;
  explanation: string;
  warnings: string[];
  /** Only used by file-upload questions; plain-text files packaged into 提交文件.zip. */
  files?: GeneratedFile[];
}

export interface CompileResult {
  status: CompileStatus;
  message?: string;
}

export interface QuestionRun {
  questionId: string;
  order: number;
  title: string;
  type: QuestionType;
  delivery: DeliveryType;
  status: QuestionRunStatus;
  result?: AnswerResult;
  error?: string;
  compile?: CompileResult;
  attempts: number;
  updatedAt: string;
  /** Answer path relative to outputDir, e.g. "编程题/答案.cpp" or "抽象工厂/提交文件.zip". */
  file?: string;
  /** Optional explanation path relative to outputDir, e.g. "编程题/讲解.txt". */
  explanationFile?: string;
  /** Folder name for this question inside the published output folder. */
  folderName?: string;
  /** Whether the user asked for an explanation file for this question. */
  withExplanation: boolean;
}

export interface GenerationRecord {
  id: string;
  assignmentId: string;
  courseName: string;
  assignmentTitle: string;
  assignmentUrl: string;
  assignmentHash: string;
  model: string;
  baseUrl: string;
  createdAt: string;
  updatedAt: string;
  status: GenerationStatus;
  questions: QuestionRun[];
  outputDir?: string;
  /** Path of the delivered ZIP archive beside outputDir, when published. */
  archivePath?: string;
  publishedAt?: string;
  pausedReason?: string;
  error?: string;
  notes: string[];
}

export interface CompilerInfo {
  available: boolean;
  name?: string;
  path?: string;
  version?: string;
  error?: string;
}

export interface AppSettingsState {
  outputDir: string;
  compiler: CompilerInfo;
  userDataDir: string;
  sitePartition: string;
  appVersion: string;
}

export interface BootstrapState {
  auth: AuthState;
  api: ApiState;
  sync: SyncProgress;
  library: Library;
  settings: AppSettingsState;
  generations: GenerationRecord[];
}

export interface RunGenerationRequest {
  assignmentId: string;
  questionIds: string[];
  explainQuestionIds: string[];
}

export interface ResumeGenerationRequest {
  generationId: string;
  questionIds?: string[];
  /** When provided, replaces the explanation choice for the targeted questions. */
  explainQuestionIds?: string[];
}

export interface UpdateQuestionRequest {
  assignmentId: string;
  questionId: string;
  delivery?: DeliveryType;
  type?: QuestionType;
}

export interface GenerationEvent {
  generation: GenerationRecord;
}

export type SyncEvent = SyncProgress;
export type AuthEvent = AuthState;

export interface ImportSitePageResult {
  ok: boolean;
  message: string;
  imported?: number;
  assignments?: string[];
}
