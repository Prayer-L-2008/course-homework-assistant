import type {
  ApiState,
  ApiTestResult,
  AppSettingsState,
  AuthState,
  BootstrapState,
  GenerationEvent,
  GenerationRecord,
  ImportSitePageResult,
  Library,
  ResumeGenerationRequest,
  RunGenerationRequest,
  UpdateQuestionRequest
} from './types';

export interface SaveApiPayload {
  preset: string;
  baseUrl: string;
  model: string;
  supportsVision: boolean;
  /** Leave empty / undefined to keep the stored key. */
  apiKey?: string;
}

export interface TestApiPayload {
  baseUrl?: string;
  model?: string;
  /** Leave empty / undefined to test with the stored key. */
  apiKey?: string;
}

export interface ListModelsPayload {
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}

export interface LoadCourseAssignmentsRequest {
  courseId: string;
  /** Re-read the assignment list even when it was already loaded. */
  force?: boolean;
}

export interface LoadAssignmentQuestionsRequest {
  assignmentId: string;
  /** Re-read the assignment page even when its questions are already cached. */
  force?: boolean;
}

/** The narrow, typed bridge exposed to the renderer through contextBridge. */
export interface CourseAppApi {
  bootstrap(): Promise<BootstrapState>;
  auth: {
    openLogin(): Promise<void>;
    check(): Promise<AuthState>;
    logout(): Promise<AuthState>;
  };
  sync: {
    start(): Promise<void>;
    cancel(): Promise<void>;
  };
  api: {
    save(payload: SaveApiPayload): Promise<ApiState>;
    test(payload: TestApiPayload): Promise<ApiTestResult>;
    listModels(payload: ListModelsPayload): Promise<string[]>;
    clearKey(): Promise<ApiState>;
  };
  generation: {
    start(request: RunGenerationRequest): Promise<GenerationRecord>;
    resume(request: ResumeGenerationRequest): Promise<GenerationRecord>;
    cancel(): Promise<void>;
    list(): Promise<GenerationRecord[]>;
    get(generationId: string): Promise<GenerationRecord | null>;
  };
  library: {
    get(): Promise<Library>;
    loadAssignments(request: LoadCourseAssignmentsRequest): Promise<Library>;
    loadQuestions(request: LoadAssignmentQuestionsRequest): Promise<Library>;
    /** Read a downloaded question image from the app's attachment folder as a data URL. */
    readImage(localPath: string): Promise<string | null>;
    /** Open a downloaded attachment from the app's attachment folder. */
    openAttachment(localPath: string): Promise<void>;
    updateQuestion(request: UpdateQuestionRequest): Promise<Library>;
  };
  settings: {
    chooseOutputDir(): Promise<AppSettingsState | null>;
    openOutputDir(): Promise<void>;
    openPath(target: string): Promise<void>;
    refreshCompiler(): Promise<AppSettingsState>;
  };
  site: {
    openBrowser(): Promise<void>;
    importCurrent(): Promise<ImportSitePageResult>;
    clearData(): Promise<AuthState>;
  };
  openExternal(url: string): Promise<void>;
  onSync(callback: (event: BootstrapState['sync']) => void): () => void;
  onAuth(callback: (event: AuthState) => void): () => void;
  onGeneration(callback: (event: GenerationEvent) => void): () => void;
  onLibrary(callback: (event: Library) => void): () => void;
}
