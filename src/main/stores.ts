import fs from 'node:fs/promises';
import path from 'node:path';
import { safeStorage } from 'electron';
import type { ApiConfig, ApiState, Assignment, GenerationRecord, Library, SyncProgress } from '../shared/types';
import {
  atomicWriteFile,
  atomicWriteJson,
  backupCorruptFile,
  ensureDir,
  nowIso,
  readJsonFile
} from './util';

export interface AppPaths {
  root: string;
  configFile: string;
  secretFile: string;
  libraryFile: string;
  attachmentsDir: string;
  generationsDir: string;
}

export function buildPaths(root: string): AppPaths {
  return {
    root,
    configFile: path.join(root, 'config.json'),
    secretFile: path.join(root, 'secret.bin'),
    libraryFile: path.join(root, 'library.json'),
    attachmentsDir: path.join(root, 'attachments'),
    generationsDir: path.join(root, 'generations')
  };
}

interface PersistedConfig {
  schemaVersion: 1;
  api: ApiConfig;
  outputDir: string;
}

export class SettingsStore {
  private config: PersistedConfig;
  private memoryKey: string | null = null;
  private keyEncrypted = false;

  constructor(private readonly paths: AppPaths, private readonly defaultOutputDir: string) {
    this.config = this.defaults();
  }

  private defaults(): PersistedConfig {
    return {
      schemaVersion: 1,
      api: { preset: 'deepseek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', supportsVision: false },
      outputDir: this.defaultOutputDir
    };
  }

  async init(): Promise<void> {
    await ensureDir(this.paths.root);
    await ensureDir(this.paths.attachmentsDir);
    await ensureDir(this.paths.generationsDir);
    try {
      const raw = await readJsonFile<Partial<PersistedConfig>>(this.paths.configFile);
      if (raw && typeof raw === 'object') {
        const defaults = this.defaults();
        this.config = {
          schemaVersion: 1,
          api: { ...defaults.api, ...(raw.api ?? {}) },
          outputDir: typeof raw.outputDir === 'string' && raw.outputDir.trim() ? raw.outputDir : defaults.outputDir
        };
      }
      await this.loadSecret();
    } catch {
      await backupCorruptFile(this.paths.configFile);
      this.config = this.defaults();
    }
  }

  private async loadSecret(): Promise<void> {
    try {
      const encrypted = await fs.readFile(this.paths.secretFile);
      if (encrypted.length > 0 && safeStorage.isEncryptionAvailable()) {
        const key = safeStorage.decryptString(encrypted).trim();
        if (key) {
          this.memoryKey = key;
          this.keyEncrypted = true;
        }
      }
    } catch {
      this.memoryKey = null;
      this.keyEncrypted = false;
    }
  }

  getApiConfig(): ApiConfig {
    return { ...this.config.api };
  }

  getApiState(): ApiState {
    return { ...this.config.api, hasKey: Boolean(this.memoryKey), keyEncrypted: this.keyEncrypted && Boolean(this.memoryKey) };
  }

  getOutputDir(): string {
    return this.config.outputDir;
  }

  async setOutputDir(dir: string): Promise<void> {
    const value = dir.trim();
    if (!value || value.includes('\0')) throw new Error('输出目录无效');
    this.config.outputDir = value;
    await ensureDir(value);
    await this.persist();
  }

  async saveApiConfig(config: Partial<ApiConfig>): Promise<ApiState> {
    const next: ApiConfig = {
      preset: config.preset ?? this.config.api.preset,
      baseUrl: (config.baseUrl ?? this.config.api.baseUrl).trim(),
      model: (config.model ?? this.config.api.model).trim(),
      supportsVision: config.supportsVision ?? this.config.api.supportsVision
    };
    if (!next.baseUrl) throw new Error('请填写 API Base URL');
    validateBaseUrl(next.baseUrl);
    this.config.api = next;
    await this.persist();
    return this.getApiState();
  }

  async setApiKey(key: string): Promise<ApiState> {
    const value = key.trim();
    if (!value) return this.getApiState();
    this.memoryKey = value;
    try {
      if (!safeStorage.isEncryptionAvailable()) {
        this.keyEncrypted = false;
        return this.getApiState();
      }
      const encrypted = safeStorage.encryptString(value);
      await atomicWriteFile(this.paths.secretFile, encrypted);
      this.keyEncrypted = true;
    } catch {
      this.keyEncrypted = false;
    }
    return this.getApiState();
  }

  async clearApiKey(): Promise<ApiState> {
    this.memoryKey = null;
    this.keyEncrypted = false;
    await fs.rm(this.paths.secretFile, { force: true }).catch(() => undefined);
    return this.getApiState();
  }

  getApiKey(): string | null {
    return this.memoryKey;
  }

  private async persist(): Promise<void> {
    await atomicWriteJson(this.paths.configFile, this.config);
  }
}

function validateBaseUrl(value: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('API Base URL 格式不正确');
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error('API Base URL 必须使用 HTTPS（本机 localhost 调试可使用 HTTP）');
  }
  if (url.username || url.password) throw new Error('请不要在 URL 中填写账号密码');
}

export class LibraryStore {
  private library: Library = emptyLibrary();

  constructor(private readonly libraryFile: string) {}

  async init(): Promise<void> {
    try {
      const raw = await readJsonFile<Library>(this.libraryFile);
      if (raw && Array.isArray(raw.assignments) && Array.isArray(raw.courses)) {
        this.library = {
          schemaVersion: 1,
          updatedAt: raw.updatedAt ?? nowIso(),
          courses: raw.courses,
          assignments: raw.assignments,
          lastSyncAt: raw.lastSyncAt
        };
      }
    } catch {
      await backupCorruptFile(this.libraryFile);
      this.library = emptyLibrary();
    }
  }

  get(): Library {
    return this.library;
  }

  async replaceAll(courses: Library['courses'], assignments: Assignment[]): Promise<Library> {
    const at = nowIso();
    this.library = {
      schemaVersion: 1,
      updatedAt: at,
      lastSyncAt: at,
      courses,
      assignments
    };
    await this.persist();
    return this.library;
  }

  /** Replace the course directory while keeping per-course load state and cached assignments for surviving courses. */
  async replaceCourses(freshCourses: Library['courses']): Promise<Library> {
    const oldById = new Map(this.library.courses.map((course) => [course.id, course]));
    const merged = freshCourses.map((course) => {
      const old = oldById.get(course.id);
      if (!old) return course;
      return {
        ...old,
        ...course,
        remoteId: course.remoteId ?? old.remoteId,
        url: course.url ?? old.url,
        assignmentsLoaded: old.assignmentsLoaded === true,
        assignmentsSyncedAt: old.assignmentsSyncedAt,
        assignmentCount: old.assignmentCount,
        warnings: course.warnings ?? old.warnings
      };
    });
    const names = new Map(merged.map((course) => [course.id, course.name]));
    const assignments = this.library.assignments
      .filter((assignment) => names.has(assignment.courseId))
      .map((assignment) => {
        const name = names.get(assignment.courseId) ?? assignment.courseName;
        return name === assignment.courseName ? assignment : { ...assignment, courseName: name };
      });
    const at = nowIso();
    this.library = {
      ...this.library,
      updatedAt: at,
      lastSyncAt: at,
      courses: merged,
      assignments
    };
    await this.persist();
    return this.library;
  }

  /** Replace one course's assignment stubs while preserving all other courses and their loaded questions. */
  async replaceCourseAssignments(courseId: string, assignments: Assignment[]): Promise<Library> {
    const at = nowIso();
    const existingCourse = this.library.courses.find((course) => course.id === courseId);
    const courseName = existingCourse?.name ?? assignments[0]?.courseName ?? '';
    const normalized = assignments.map((assignment) => ({
      ...assignment,
      courseId,
      courseName: assignment.courseName || courseName
    }));
    const others = this.library.assignments.filter((assignment) => assignment.courseId !== courseId);
    const seen = new Set(others.map((assignment) => assignment.id));
    const deduped = normalized.filter((assignment) => {
      if (seen.has(assignment.id)) return false;
      seen.add(assignment.id);
      return true;
    });
    const courses = this.library.courses.map((course) =>
      course.id === courseId
        ? {
            ...course,
            assignmentsLoaded: true,
            assignmentsSyncedAt: at,
            assignmentCount: deduped.length,
            warnings: undefined
          }
        : course
    );
    this.library = {
      ...this.library,
      updatedAt: at,
      courses,
      assignments: [...others, ...deduped]
    };
    await this.persist();
    return this.library;
  }

  async mergeAssignments(assignments: Assignment[]): Promise<Library> {
    const byId = new Map(this.library.assignments.map((item) => [item.id, item]));
    const byUrl = new Map(this.library.assignments.map((item) => [item.url, item]));
    for (const assignment of assignments) {
      const existing = byId.get(assignment.id) ?? byUrl.get(assignment.url);
      if (existing) {
        // If an existing assignment is replaced under a new id or URL, drop both of its old keys
        // so a later item cannot match a stale entry.
        byId.delete(existing.id);
        if (byUrl.get(existing.url)?.id === existing.id) byUrl.delete(existing.url);
      }
      byId.set(assignment.id, assignment);
      byUrl.set(assignment.url, assignment);
    }
    const merged = [...byId.values()];
    const courseMap = new Map(this.library.courses.map((course) => [course.id, course]));
    for (const assignment of merged) {
      if (assignment.courseId) courseMap.set(assignment.courseId, { id: assignment.courseId, name: assignment.courseName });
    }
    this.library = {
      ...this.library,
      updatedAt: nowIso(),
      lastSyncAt: nowIso(),
      courses: [...courseMap.values()],
      assignments: merged
    };
    await this.persist();
    return this.library;
  }

  async updateAssignment(assignmentId: string, updater: (assignment: Assignment) => void): Promise<Assignment> {
    const assignment = this.library.assignments.find((item) => item.id === assignmentId);
    if (!assignment) throw new Error('作业不存在');
    updater(assignment);
    this.library.updatedAt = nowIso();
    await this.persist();
    return assignment;
  }

  async clear(): Promise<void> {
    this.library = emptyLibrary();
    await fs.rm(this.libraryFile, { force: true }).catch(() => undefined);
  }

  private async persist(): Promise<void> {
    await atomicWriteJson(this.libraryFile, this.library);
  }
}

function emptyLibrary(): Library {
  return { schemaVersion: 1, updatedAt: nowIso(), courses: [], assignments: [] };
}

export class GenerationStore {
  constructor(private readonly dir: string) {}

  async init(): Promise<void> {
    await ensureDir(this.dir);
  }

  private fileFor(id: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('生成记录 ID 无效');
    return path.join(this.dir, `${id}.json`);
  }

  async save(record: GenerationRecord): Promise<void> {
    record.updatedAt = nowIso();
    await atomicWriteJson(this.fileFor(record.id), record);
  }

  async get(id: string): Promise<GenerationRecord | null> {
    return readJsonFile<GenerationRecord>(this.fileFor(id));
  }

  async list(): Promise<GenerationRecord[]> {
    let names: string[] = [];
    try {
      names = (await fs.readdir(this.dir)).filter((name) => name.endsWith('.json'));
    } catch {
      return [];
    }
    const records: GenerationRecord[] = [];
    for (const name of names) {
      try {
        const record = await readJsonFile<GenerationRecord>(path.join(this.dir, name));
        if (record && typeof record.id === 'string') records.push(record);
      } catch {
        // skip a damaged generation file; other history must remain usable
      }
    }
    return records.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
  }

  async recoverInterrupted(): Promise<GenerationRecord[]> {
    const records = await this.list();
    const touched: GenerationRecord[] = [];
    for (const record of records) {
      if (record.status !== 'running') continue;
      for (const item of record.questions) {
        if (item.status === 'running' || item.status === 'pending') {
          item.status = 'failed';
          item.error = '应用在生成过程中退出，本题尚未完成';
          item.updatedAt = nowIso();
        }
      }
      record.status = 'interrupted';
      record.notes = [...(record.notes ?? []), '上次生成因应用退出而中断，可继续生成未完成的题目。'];
      await this.save(record);
      touched.push(record);
    }
    return touched;
  }
}

export function idleSyncProgress(): SyncProgress {
  return {
    running: false,
    phase: 'idle',
    message: '尚未同步',
    pagesScanned: 0,
    assignmentsFound: 0,
    questionsFound: 0
  };
}
