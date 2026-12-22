import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8').toString('base64'),
    decryptString: (buffer: Buffer) => Buffer.from(buffer.toString('utf8'), 'base64').toString('utf8')
  }
}));

import { buildPaths, GenerationStore, LibraryStore, SettingsStore } from '../src/main/stores';
import { makeAssignment, makeQuestion, makeRecord, makeRun } from './fixtures';

let root = '';
let outputRoot = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cg-stores-test-'));
  outputRoot = join(root, 'out');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('SettingsStore', () => {
  it('persists API config, output dir and encrypted key across reloads', async () => {
    const paths = buildPaths(join(root, 'data'));
    const store = new SettingsStore(paths, outputRoot);
    await store.init();
    expect(store.getApiState()).toMatchObject({
      hasKey: false,
      keyEncrypted: false,
      baseUrl: 'https://api.deepseek.com/v1'
    });

    const state = await store.saveApiConfig({
      preset: 'custom',
      baseUrl: 'https://example.com/v1',
      model: 'my-model',
      supportsVision: true
    });
    expect(state.baseUrl).toBe('https://example.com/v1');

    const withKey = await store.setApiKey('sk-test-123456');
    expect(withKey.hasKey).toBe(true);
    expect(withKey.keyEncrypted).toBe(true);
    expect(store.getApiKey()).toBe('sk-test-123456');
    expect(await readFile(paths.secretFile, 'utf8')).not.toContain('sk-test-123456');

    const customOutput = join(root, 'custom-output');
    await store.setOutputDir(customOutput);
    expect(store.getOutputDir()).toBe(customOutput);

    const reloaded = new SettingsStore(paths, outputRoot);
    await reloaded.init();
    expect(reloaded.getApiConfig()).toMatchObject({ baseUrl: 'https://example.com/v1', model: 'my-model', supportsVision: true });
    expect(reloaded.getApiKey()).toBe('sk-test-123456');
    expect(reloaded.getApiState().keyEncrypted).toBe(true);
    expect(reloaded.getOutputDir()).toBe(customOutput);
  });

  it('rejects insecure remote base URLs', async () => {
    const store = new SettingsStore(buildPaths(join(root, 'data')), outputRoot);
    await store.init();
    await expect(store.saveApiConfig({ baseUrl: 'http://example.com/v1' })).rejects.toThrow('必须使用 HTTPS');
    await expect(store.saveApiConfig({ baseUrl: 'ftp://example.com' })).rejects.toThrow('必须使用 HTTPS');
    await expect(store.saveApiConfig({ baseUrl: 'https://user:pass@example.com/v1' })).rejects.toThrow('账号密码');
  });

  it('clears the stored API key', async () => {
    const paths = buildPaths(join(root, 'data'));
    const store = new SettingsStore(paths, outputRoot);
    await store.init();
    await store.setApiKey('sk-test-123456');
    const state = await store.clearApiKey();
    expect(state.hasKey).toBe(false);
    expect(store.getApiKey()).toBeNull();
    await expect(readFile(paths.secretFile, 'utf8')).rejects.toThrow();
  });
});

describe('LibraryStore', () => {
  it('replaces, merges and updates assignments and persists them', async () => {
    const paths = buildPaths(join(root, 'data'));
    const store = new LibraryStore(paths.libraryFile);
    await store.init();
    expect(store.get().assignments).toEqual([]);

    const q1 = makeQuestion({ id: 'q_1' });
    const a1 = makeAssignment([q1], { id: 'a_1', courseId: 'c_1', courseName: '数据结构', title: '第一次作业' });
    await store.replaceAll([{ id: 'c_1', name: '数据结构' }], [a1]);
    expect(store.get().assignments).toHaveLength(1);
    expect(store.get().courses).toEqual([{ id: 'c_1', name: '数据结构' }]);

    const a1Updated = makeAssignment([q1, makeQuestion({ id: 'q_2' })], {
      id: 'a_1',
      courseId: 'c_1',
      courseName: '数据结构',
      title: '第一次作业（更新）'
    });
    const a2 = makeAssignment([q1], {
      id: 'a_2',
      courseId: 'c_2',
      courseName: '算法设计',
      title: '第二次作业',
      url: 'https://cg.hnu.edu.cn/assignment/list/2'
    });
    const merged = await store.mergeAssignments([a1Updated, a2]);
    expect(merged.assignments).toHaveLength(2);
    expect(merged.courses.map((course) => course.id).sort()).toEqual(['c_1', 'c_2']);
    expect(merged.assignments.find((item) => item.id === 'a_1')?.questionCount).toBe(2);

    const updated = await store.updateAssignment('a_2', (assignment) => {
      assignment.title = '第二次作业（已改）';
    });
    expect(updated.title).toBe('第二次作业（已改）');

    const reloaded = new LibraryStore(paths.libraryFile);
    await reloaded.init();
    expect(reloaded.get().assignments).toHaveLength(2);
    expect(reloaded.get().assignments.find((item) => item.id === 'a_2')?.title).toBe('第二次作业（已改）');

    await store.clear();
    expect(store.get().assignments).toEqual([]);
  });
});

describe('GenerationStore', () => {
  it('saves, lists newest-first and recovers interrupted runs', async () => {
    const paths = buildPaths(join(root, 'data'));
    const store = new GenerationStore(paths.generationsDir);
    await store.init();

    const q1 = makeQuestion({ id: 'q_1' });
    const q2 = makeQuestion({ id: 'q_2', type: 'programming', delivery: 'cpp', options: [], contentText: '写程序' });
    const assignment = makeAssignment([q1, q2]);
    const oldRecord = makeRecord(assignment, [makeRun(q1, { questionId: q1.id })], {
      id: 'gen_old',
      createdAt: '2026-03-01T09:00:00.000Z',
      updatedAt: '2026-03-01T09:05:00.000Z'
    });
    const runningRecord = makeRecord(
      assignment,
      [
        makeRun(q1, {
          questionId: q1.id,
          status: 'running',
          result: undefined,
          compile: undefined
        }),
        makeRun(q2, {
          questionId: q2.id,
          type: 'programming',
          delivery: 'cpp',
          status: 'pending',
          result: undefined,
          compile: undefined
        })
      ],
      {
        id: 'gen_running',
        status: 'running',
        createdAt: '2026-03-01T10:00:00.000Z',
        updatedAt: '2026-03-01T10:01:00.000Z'
      }
    );
    await store.save(oldRecord);
    await store.save(runningRecord);

    const listed = await store.list();
    expect(listed.map((record) => record.id)).toEqual(['gen_running', 'gen_old']);
    expect((await store.get('gen_old'))?.id).toBe('gen_old');

    const recovered = await store.recoverInterrupted();
    expect(recovered).toHaveLength(1);
    expect(recovered[0]).toMatchObject({ id: 'gen_running', status: 'interrupted' });
    expect(recovered[0].questions.every((run) => run.status === 'failed')).toBe(true);
    expect(recovered[0].questions[0].error).toContain('应用在生成过程中退出');

    const savedAgain = await store.get('gen_running');
    expect(savedAgain?.status).toBe('interrupted');
    expect(await store.recoverInterrupted()).toEqual([]);
  });
});
