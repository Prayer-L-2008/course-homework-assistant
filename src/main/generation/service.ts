import type {
  AnswerResult,
  ApiConfig,
  Assignment,
  CompileResult,
  CompilerInfo,
  GenerationRecord,
  GenerationStatus,
  Library,
  Question,
  QuestionRun,
  ResumeGenerationRequest,
  RunGenerationRequest,
  UpdateQuestionRequest
} from '../../shared/types';
import { ApiError, chatWithRetries, type ChatMessage } from '../ai/client';
import {
  AnswerParseError,
  buildQuestionMessages,
  gapNumbersFromTemplate,
  hasGapTemplate,
  loadQuestionImages,
  parseAnswerText,
  type PreparedImage
} from '../ai/generate';
import { compileCheck, locateCompiler } from '../compiler';
import { publishGeneration } from '../deliver/writer';
import type { GenerationStore, LibraryStore, SettingsStore } from '../stores';
import { errorMessage, isAbortError, nowIso, randomId, redactSecrets } from '../util';

const CODE_TYPES = new Set(['programming', 'code-fill', 'code-fix']);

interface ActiveRun {
  generationId: string;
  controller: AbortController;
  promise: Promise<void>;
}

export interface GenerationServiceDeps {
  libraryStore: LibraryStore;
  generationStore: GenerationStore;
  settingsStore: SettingsStore;
  onEvent: (record: GenerationRecord) => void;
  calibrate?: (assignment: Assignment, signal?: AbortSignal) => Promise<Assignment>;
  getCompiler?: () => Promise<CompilerInfo>;
}

interface SolveContext {
  record: GenerationRecord;
  api: ApiConfig;
  apiKey: string;
  compiler: CompilerInfo;
  assignment: Assignment;
  signal: AbortSignal;
}

type SolveOutcome = { kind: 'done' } | { kind: 'failed' } | { kind: 'auth'; message: string } | { kind: 'cancelled' };

function needsCalibration(assignment: Assignment): boolean {
  if (assignment.questions.length === 0) return true;
  if (assignment.questionCount > 0 && assignment.questions.length < assignment.questionCount) return true;
  return assignment.questions.some((question) => question.type === 'unknown' && !question.contentText.trim() && question.images.length === 0 && question.attachments.length === 0);
}

function cloneRecord(record: GenerationRecord): GenerationRecord {
  return structuredClone(record);
}

function isAuthExpired(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { name?: string }).name === 'AuthExpiredError');
}

export class GenerationService {
  private active: ActiveRun | null = null;
  private readonly deps: GenerationServiceDeps;

  constructor(deps: GenerationServiceDeps) {
    this.deps = deps;
  }

  get activeGenerationId(): string | null {
    return this.active?.generationId ?? null;
  }

  private emit(record: GenerationRecord): void {
    try {
      this.deps.onEvent(cloneRecord(record));
    } catch {
      // Renderer may be closed; state is still persisted in the store.
    }
  }

  private async persist(record: GenerationRecord): Promise<void> {
    record.updatedAt = nowIso();
    await this.deps.generationStore.save(record);
    this.emit(record);
  }

  private async getCompiler(): Promise<CompilerInfo> {
    return this.deps.getCompiler ? this.deps.getCompiler() : locateCompiler();
  }

  private async resolveApi(): Promise<{ api: ApiConfig; apiKey: string }> {
    const api = this.deps.settingsStore.getApiConfig();
    const apiKey = this.deps.settingsStore.getApiKey();
    if (!apiKey) throw new Error('尚未配置 API Key，请先在“API 设置”中填写并保存 API Key');
    if (!api.baseUrl || !api.model) throw new Error('API 配置不完整，请先在“API 设置”中填写 Base URL 和模型');
    return { api, apiKey };
  }

  async startGeneration(request: RunGenerationRequest): Promise<GenerationRecord> {
    if (this.active) throw new Error('已有生成任务正在运行，请先等待完成或取消当前任务');
    const { api, apiKey } = await this.resolveApi();

    let assignment = this.deps.libraryStore.get().assignments.find((item) => item.id === request.assignmentId);
    if (!assignment) throw new Error('题库中找不到该作业，请先同步作业');
    if (needsCalibration(assignment)) {
      if (!this.deps.calibrate) throw new Error('该作业缺少题目内容，请先重新同步作业');
      assignment = await this.deps.calibrate(assignment);
      await this.deps.libraryStore.updateAssignment(request.assignmentId, (stored) => {
        stored.questions = assignment!.questions;
        stored.questionCount = assignment!.questionCount;
        stored.warnings = assignment!.warnings;
        stored.contentHash = assignment!.contentHash;
        stored.syncedAt = assignment!.syncedAt;
        stored.questionsLoaded = true;
        stored.questionsSyncedAt = assignment!.questionsSyncedAt ?? nowIso();
        if (assignment!.title) stored.title = assignment!.title;
      });
    }
    if (assignment.questions.length === 0) throw new Error('该作业没有识别到题目，无法生成答案');

    const selectedIds = [...new Set(request.questionIds)];
    if (selectedIds.length === 0) throw new Error('请至少勾选一道题目后再生成');
    const questionIdsInAssignment = new Set(assignment.questions.map((question) => question.id));
    const missing = selectedIds.filter((id) => !questionIdsInAssignment.has(id));
    if (missing.length > 0) throw new Error('所选题目已不在当前作业中，请重新读取题目后再试');
    const selectedSet = new Set(selectedIds);
    const selected = assignment.questions.filter((question) => selectedSet.has(question.id));
    if (selected.length === 0) throw new Error('所选题目已不在当前作业中，请重新读取题目后再试');
    const explainSet = new Set(request.explainQuestionIds.filter((id) => selectedSet.has(id)));

    const compiler = await this.getCompiler();
    const createdAt = nowIso();
    const record: GenerationRecord = {
      id: randomId('gen_'),
      assignmentId: assignment.id,
      courseName: assignment.courseName,
      assignmentTitle: assignment.title,
      assignmentUrl: assignment.url,
      assignmentHash: assignment.contentHash,
      model: api.model,
      baseUrl: api.baseUrl,
      createdAt,
      updatedAt: createdAt,
      status: 'running',
      notes: [],
      questions: selected.map((question, index) => ({
        questionId: question.id,
        order: index,
        title: question.title,
        type: question.type,
        delivery: question.delivery,
        withExplanation: explainSet.has(question.id),
        status: 'pending',
        attempts: 0,
        updatedAt: createdAt
      }))
    };
    await this.deps.generationStore.save(record);
    this.emit(record);

    const controller = new AbortController();
    const active: ActiveRun = { generationId: record.id, controller, promise: Promise.resolve() };
    this.active = active;
    const targetIds = new Set(record.questions.map((run) => run.questionId));
    active.promise = this.runProcess(record, targetIds, api, apiKey, compiler, active);
    return cloneRecord(record);
  }

  async resumeGeneration(request: ResumeGenerationRequest): Promise<GenerationRecord> {
    if (this.active) throw new Error('已有生成任务正在运行，请先等待完成或取消当前任务');
    const record = await this.deps.generationStore.get(request.generationId);
    if (!record) throw new Error('找不到该生成记录');
    const { api, apiKey } = await this.resolveApi();

    let assignment = this.deps.libraryStore.get().assignments.find((item) => item.id === record.assignmentId);
    if (!assignment) throw new Error('题库中找不到该作业，请先重新同步作业');
    if (needsCalibration(assignment)) {
      if (!this.deps.calibrate) throw new Error('该作业缺少题目内容，请先重新同步作业');
      assignment = await this.deps.calibrate(assignment);
      await this.deps.libraryStore.updateAssignment(assignment.id, (stored) => {
        stored.questions = assignment!.questions;
        stored.questionCount = assignment!.questionCount;
        stored.warnings = assignment!.warnings;
        stored.contentHash = assignment!.contentHash;
        stored.syncedAt = assignment!.syncedAt;
        stored.questionsLoaded = true;
        stored.questionsSyncedAt = assignment!.questionsSyncedAt ?? nowIso();
        if (assignment!.title) stored.title = assignment!.title;
      });
    }
    const questionMap = new Map(assignment.questions.map((question) => [question.id, question]));
    for (const run of record.questions) {
      const question = questionMap.get(run.questionId);
      if (!question) continue;
      run.type = question.type;
      run.delivery = question.delivery;
      run.title = question.title;
      if (typeof run.withExplanation !== 'boolean') run.withExplanation = false;
    }
    const recordQuestionIds = new Set(record.questions.map((run) => run.questionId));

    const explicit = request.questionIds && request.questionIds.length > 0 ? new Set(request.questionIds) : null;
    if (explicit) {
      const unknown = [...explicit].filter((id) => !recordQuestionIds.has(id));
      if (unknown.length > 0) throw new Error('所选题目不在该生成记录中，请重新选择题目');
    }
    if (request.explainQuestionIds) {
      const explainSet = new Set(request.explainQuestionIds.filter((id) => recordQuestionIds.has(id)));
      for (const run of record.questions) {
        if (!explicit || explicit.has(run.questionId)) run.withExplanation = explainSet.has(run.questionId);
      }
    }
    const targets = record.questions.filter((run) => {
      if (explicit) return explicit.has(run.questionId);
      return run.status === 'failed' || run.status === 'pending' || run.status === 'running' || run.compile?.status === 'failed';
    });
    if (targets.length === 0) {
      if (record.status !== 'completed') {
        record.status = this.computeStatus(record, false, undefined);
        await this.persist(record);
      }
      return cloneRecord(record);
    }

    const compiler = await this.getCompiler();
    const targetIds = new Set(targets.map((run) => run.questionId));
    for (const run of targets) {
      run.status = 'pending';
      run.error = undefined;
      run.result = undefined;
      run.compile = undefined;
      run.file = undefined;
      run.explanationFile = undefined;
      run.folderName = undefined;
      run.updatedAt = nowIso();
    }
    if (record.model !== api.model || record.baseUrl !== api.baseUrl) {
      record.notes.push(`继续生成时使用模型 ${api.model}（此前为 ${record.model}）`);
    }
    record.model = api.model;
    record.baseUrl = api.baseUrl;
    record.status = 'running';
    record.pausedReason = undefined;
    record.error = undefined;
    await this.persist(record);

    const controller = new AbortController();
    const active: ActiveRun = { generationId: record.id, controller, promise: Promise.resolve() };
    this.active = active;
    active.promise = this.runProcess(record, targetIds, api, apiKey, compiler, active);
    return cloneRecord(record);
  }

  cancelGeneration(): void {
    if (this.active) this.active.controller.abort();
  }

  async updateQuestion(request: UpdateQuestionRequest): Promise<Assignment> {
    return this.deps.libraryStore.updateAssignment(request.assignmentId, (assignment) => {
      const question = assignment.questions.find((item) => item.id === request.questionId);
      if (!question) throw new Error('找不到该题目');
      if (request.delivery) {
        if (request.delivery !== 'txt' && request.delivery !== 'cpp' && request.delivery !== 'zip') {
          throw new Error('不支持的交付格式');
        }
        if (request.delivery === 'zip' && question.type !== 'file-upload' && request.type !== 'file-upload') {
          throw new Error('只有文件上传题可以使用 ZIP 交付格式');
        }
        question.delivery = request.delivery;
      }
      if (request.type) {
        question.type = request.type;
        if (request.type === 'file-upload') {
          question.delivery = 'zip';
        } else if (!request.delivery && question.delivery === 'zip') {
          question.delivery = request.type === 'programming' || request.type === 'code-fill' || request.type === 'code-fix' ? 'cpp' : 'txt';
        }
      }
    });
  }

  private computeStatus(record: GenerationRecord, cancelled: boolean, pausedReason: string | undefined): GenerationStatus {
    if (cancelled) return 'cancelled';
    if (pausedReason) return 'paused';
    if (record.questions.length === 0) return 'failed';
    const done = record.questions.filter((run) => run.status === 'done');
    const failed = record.questions.filter((run) => run.status === 'failed');
    const compileFailed = done.filter((run) => run.compile?.status === 'failed');
    if (failed.length === 0 && compileFailed.length === 0 && done.length === record.questions.length) return 'completed';
    if (done.length > 0) return 'partial';
    return 'failed';
  }

  private async runProcess(
    record: GenerationRecord,
    targetIds: Set<string>,
    api: ApiConfig,
    apiKey: string,
    compiler: CompilerInfo,
    active: ActiveRun
  ): Promise<void> {
    const signal = active.controller.signal;
    let cancelled = false;
    let pausedReason: string | undefined;
    try {
      const assignment = this.deps.libraryStore.get().assignments.find((item) => item.id === record.assignmentId);
      if (!assignment) throw new Error('题库中找不到该作业，请先重新同步');
      const questionMap = new Map(assignment.questions.map((question) => [question.id, question]));

      for (const run of [...record.questions].sort((a, b) => a.order - b.order)) {
        if (!targetIds.has(run.questionId)) continue;
        if (signal.aborted) {
          cancelled = true;
          break;
        }
        const question = questionMap.get(run.questionId);
        if (!question) {
          run.status = 'failed';
          run.error = '题库中找不到该题目，请重新同步作业';
          run.updatedAt = nowIso();
          await this.persist(record);
          continue;
        }
        run.type = question.type;
        run.delivery = question.delivery;
        run.title = question.title;
        const outcome = await this.solveQuestion(record, run, question, { record, api, apiKey, compiler, assignment, signal });
        if (outcome.kind === 'cancelled') {
          cancelled = true;
          break;
        }
        if (outcome.kind === 'auth') {
          pausedReason = outcome.message;
          if (run.status === 'running') {
            run.status = 'pending';
            run.error = undefined;
            run.updatedAt = nowIso();
            await this.persist(record);
          }
          break;
        }
      }
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        cancelled = true;
      } else if (isAuthExpired(error)) {
        pausedReason = `${errorMessage(error)}。请重新登录后继续生成`;
        record.pausedReason = pausedReason;
      } else {
        record.error = redactSecrets(errorMessage(error), [apiKey]);
      }
      this.revertRunningQuestions(record, targetIds, cancelled);
    }

    try {
      if (cancelled) {
        this.revertRunningQuestions(record, targetIds, true);
      }
      let status = this.computeStatus(record, cancelled, pausedReason);
      if (pausedReason) {
        record.pausedReason = pausedReason;
      } else if (!cancelled) {
        record.pausedReason = undefined;
      }

      const shouldPublish = record.questions.some((run) => run.status === 'done');
      if (shouldPublish) {
        try {
          const library = this.deps.libraryStore.get();
          const result = await publishGeneration(record, library, this.deps.settingsStore.getOutputDir());
          record.outputDir = result.outputDir;
          record.archivePath = result.archivePath;
          record.publishedAt = nowIso();
          for (const run of record.questions) {
            run.file = result.files[run.questionId];
            run.explanationFile = result.explanationFiles[run.questionId];
            run.folderName = result.folderNames[run.questionId];
          }
          for (const warning of result.warnings) {
            if (!record.notes.includes(warning)) record.notes.push(warning);
          }
          if (status === 'completed' && record.questions.some((run) => !run.file)) {
            status = 'partial';
          }
        } catch (error) {
          const message = redactSecrets(errorMessage(error), [apiKey]);
          record.error = `答案文件写入失败：${message}`;
          if (status === 'completed') status = 'partial';
        }
      }
      record.status = status;
      await this.persist(record);
    } catch (error) {
      record.status = cancelled ? 'cancelled' : pausedReason ? 'paused' : 'failed';
      record.error = redactSecrets(errorMessage(error), [apiKey]);
      try {
        await this.deps.generationStore.save(record);
        this.emit(record);
      } catch {
        // Last-resort persistence failure: the renderer will still receive the final state when possible.
      }
    } finally {
      if (this.active === active) this.active = null;
    }
  }

  private revertRunningQuestions(record: GenerationRecord, targetIds: Set<string>, cancelled: boolean): void {
    for (const run of record.questions) {
      if (!targetIds.has(run.questionId)) continue;
      if (run.status === 'running') {
        run.status = 'pending';
        run.error = undefined;
        run.updatedAt = nowIso();
      } else if (cancelled && run.status === 'pending') {
        run.updatedAt = nowIso();
      }
    }
  }

  private async solveQuestion(record: GenerationRecord, run: QuestionRun, question: Question, ctx: SolveContext): Promise<SolveOutcome> {
    const { api, apiKey, compiler, signal } = ctx;
    const update = async (): Promise<void> => {
      run.updatedAt = nowIso();
      await this.persist(record);
    };

    run.status = 'running';
    run.attempts += 1;
    run.error = undefined;
    run.result = undefined;
    run.compile = undefined;
    run.file = undefined;
    run.explanationFile = undefined;
    run.folderName = undefined;
    await update();

    const localWarnings: string[] = [];
    try {
      const loaded = await loadQuestionImages(question);
      localWarnings.push(...loaded.warnings);
      let images: PreparedImage[] = loaded.images;
      let messages = buildQuestionMessages(question, images);
      const requestModel = async (msgs: ChatMessage[]) =>
        chatWithRetries({ config: { baseUrl: api.baseUrl, apiKey, model: api.model }, messages: msgs, responseFormat: 'json_object', signal });

      const callWithImageFallback = async (msgs: ChatMessage[]): Promise<{ raw: string; msgs: ChatMessage[] }> => {
        try {
          const result = await requestModel(msgs);
          return { raw: result.text, msgs };
        } catch (error) {
          if (error instanceof ApiError && error.kind === 'bad-request' && images.length > 0 && /image|vision|multimodal|content type|expected.*string|unsupported|图片/i.test(error.message)) {
            localWarnings.push('当前模型可能不支持图片输入，已仅使用文字题干与图片描述重新生成');
            images = [];
            const textOnly = buildQuestionMessages(question, []);
            const result = await requestModel(textOnly);
            return { raw: result.text, msgs: textOnly };
          }
          throw error;
        }
      };

      const callAndParse = async (msgs: ChatMessage[]): Promise<{ parsed: AnswerResult; raw: string; msgs: ChatMessage[] }> => {
        const first = await callWithImageFallback(msgs);
        try {
          return { parsed: parseAnswerText(question, first.raw), raw: first.raw, msgs: first.msgs };
        } catch (error) {
          if (!(error instanceof AnswerParseError)) throw error;
          // One repair round for malformed JSON.
          const repairMessages: ChatMessage[] = [
            ...first.msgs,
            { role: 'assistant', content: first.raw.slice(0, 12000) },
            {
              role: 'user',
              content: `你上一次的输出无法被解析为有效 JSON（${error.message}）。请只重新输出符合最初要求的 JSON 对象，不要输出 JSON 以外的任何文字或代码围栏。`
            }
          ];
          run.attempts += 1;
          await update();
          const secondRaw = await requestModel(repairMessages);
          try {
            return { parsed: parseAnswerText(question, secondRaw.text), raw: secondRaw.text, msgs: repairMessages };
          } catch (secondError) {
            if (secondError instanceof AnswerParseError) throw secondError;
            throw secondError;
          }
        }
      };

      const first = await callAndParse(messages);
      let final = first.parsed;
      let finalMsgs = first.msgs;
      let rawOutput = first.raw;
      let compile: CompileResult | undefined;

      if (CODE_TYPES.has(question.type)) {
        compile = (await compileCheck(final.code, compiler)).result;
        if (compile.status === 'failed') {
          try {
            run.attempts += 1;
            await update();
            const gapNumbers = hasGapTemplate(question) ? gapNumbersFromTemplate(question.codeTemplate) : [];
            const repairInstruction = gapNumbers.length > 0
              ? `本题模板包含空位标记（${gapNumbers.map((number) => `/*__GAP${number}__*/`).join('、')}），必须保持模板中空位以外的代码逐字不变。仍然只输出一个 JSON 对象：code 留空，在 answers 中按空位编号从小到大返回修正后的全部 ${gapNumbers.length} 项代码片段，保留 answer / explanation / warnings 字段。不要输出 Markdown 围栏。`
              : '仍然只输出一个 JSON 对象，code 字段放修复后的完整源码，保留 answer / answers / explanation / warnings 字段。不要输出 Markdown 围栏。';
            const repairMessages: ChatMessage[] = [
              ...finalMsgs,
              { role: 'assistant', content: rawOutput.slice(0, 16000) },
              {
                role: 'user',
                content: `上面的 C++ 代码未通过 g++ 编译检查。编译器诊断如下：\n${compile.message ?? '（无诊断输出）'}\n\n请修正程序，使其能在 C++17 下完整编译。${repairInstruction}`
              }
            ];
            const repairedRaw = await requestModel(repairMessages);
            const repaired = parseAnswerText(question, repairedRaw.text);
            const repairedCompile = (await compileCheck(repaired.code, compiler)).result;
            final = repaired;
            finalMsgs = repairMessages;
            rawOutput = repairedRaw.text;
            compile = repairedCompile;
            if (repairedCompile.status === 'passed') {
              localWarnings.push('首次生成的代码未通过编译，已根据 g++ 诊断自动修复一次');
            } else {
              localWarnings.push('自动修复后代码仍未通过 g++ 编译，请手动检查后重试');
            }
          } catch (repairError) {
            if (isAbortError(repairError) || signal.aborted) throw repairError;
            if (repairError instanceof ApiError && repairError.isAuth) {
              // Keep the original answer but pause the rest of the generation.
              localWarnings.push('自动修复代码时 API Key 失效，未完成编译修复');
              final.warnings = [...final.warnings, ...localWarnings];
              run.result = final;
              run.compile = compile;
              run.status = 'done';
              await update();
              return { kind: 'auth', message: `${repairError.message}（请检查 API Key）` };
            }
            const message = repairError instanceof AnswerParseError ? repairError.message : errorMessage(repairError);
            localWarnings.push(`自动修复代码失败：${redactSecrets(message, [apiKey])}`);
          }
        }
      }

      final = { ...final, warnings: [...new Set([...final.warnings, ...localWarnings])] };
      run.result = final;
      run.compile = compile;
      run.status = 'done';
      run.error = undefined;
      await update();
      void finalMsgs;
      return { kind: 'done' };
    } catch (error) {
      if (isAbortError(error) || signal.aborted) {
        return { kind: 'cancelled' };
      }
      if (error instanceof ApiError && error.isAuth) {
        return { kind: 'auth', message: `${error.message}（请检查 API Key）` };
      }
      run.status = 'failed';
      run.error = redactSecrets(errorMessage(error), [apiKey]);
      run.compile = undefined;
      run.result = undefined;
      await update();
      return { kind: 'failed' };
    }
  }
}
