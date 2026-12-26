import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chatMock = vi.hoisted(() => vi.fn());

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value, 'utf8').toString('base64'),
    decryptString: (buffer: Buffer) => Buffer.from(buffer.toString('utf8'), 'base64').toString('utf8')
  }
}));

vi.mock('../src/main/ai/client', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      readonly kind = 'server'
    ) {
      super(message);
      this.name = 'ApiError';
    }
  },
  chatWithRetries: chatMock
}));

import { GenerationService } from '../src/main/generation/service';
import { buildPaths, GenerationStore, LibraryStore, SettingsStore } from '../src/main/stores';
import type { GenerationRecord } from '../src/shared/types';
import { makeAssignment, makeQuestion } from './fixtures';

let root = '';

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'cg-service-test-'));
  chatMock.mockReset();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function waitForFinished(store: GenerationStore, id: string): Promise<GenerationRecord> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const record = await store.get(id);
    if (record && record.status !== 'running') return record;
    if (Date.now() > deadline) throw new Error('generation did not finish in time');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('GenerationService selective generation', () => {
  it('only generates checked questions and attaches an explanation file only when requested', async () => {
    const settings = new SettingsStore(buildPaths(join(root, 'data')), join(root, 'out'));
    await settings.init();
    await settings.saveApiConfig({
      preset: 'deepseek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      supportsVision: false
    });
    await settings.setApiKey('sk-test');

    const q1 = makeQuestion({ id: 'q1', title: '选择题 1', contentHash: 'h1' });
    const q2 = makeQuestion({
      id: 'q2',
      title: '选择题 2',
      contentText: '第二题的题干，不应出现在第一次生成请求中。',
      contentHash: 'h2'
    });
    const assignment = makeAssignment([q1, q2], { id: 'a1', title: '选择性生成作业' });
    const libraryStore = new LibraryStore(join(root, 'data', 'library.json'));
    await libraryStore.init();
    await libraryStore.replaceAll([], [assignment]);
    const generationStore = new GenerationStore(join(root, 'data', 'generations'));
    await generationStore.init();

    const events: GenerationRecord[] = [];
    const service = new GenerationService({
      libraryStore,
      generationStore,
      settingsStore: settings,
      onEvent: (record) => events.push(record),
      getCompiler: async () => ({ available: false })
    });
    chatMock.mockResolvedValue({
      text: JSON.stringify({ answer: 'B', explanation: '因为选项乙正确。' }),
      usedJsonMode: true
    });

    const first = await service.startGeneration({ assignmentId: 'a1', questionIds: ['q1'], explainQuestionIds: ['q1'] });
    expect(first.questions).toHaveLength(1);
    expect(first.questions[0]).toMatchObject({ questionId: 'q1', withExplanation: true });

    const finished = await waitForFinished(generationStore, first.id);
    expect(finished.status).toBe('completed');
    expect(chatMock).toHaveBeenCalledTimes(1);
    const sent = JSON.stringify(chatMock.mock.calls[0][0].messages);
    expect(sent).toContain('选择题 1');
    expect(sent).not.toContain('第二题的题干');

    // Delivery is organized as <题型>/<题目>/<答案 files>; there is no bookkeeping file in the delivery folder.
    const folder = join(finished.outputDir!, '单选题', '选择题 1');
    expect((await readdir(folder)).sort()).toEqual(['答案.txt', '讲解.txt'].sort());
    expect(await readFile(join(folder, '答案.txt'), 'utf8')).toContain('B');
    expect(await readFile(join(folder, '讲解.txt'), 'utf8')).toContain('因为选项乙正确');
    expect((await readdir(finished.outputDir!)).sort()).toEqual(['单选题']);

    chatMock.mockResolvedValue({
      text: JSON.stringify({ answer: 'A', explanation: '不应交付的讲解内容。' }),
      usedJsonMode: true
    });
    const second = await service.startGeneration({ assignmentId: 'a1', questionIds: ['q2'], explainQuestionIds: [] });
    const finishedSecond = await waitForFinished(generationStore, second.id);
    expect(finishedSecond.status).toBe('completed');
    expect(finishedSecond.questions[0].withExplanation).toBe(false);
    const secondFolder = join(finishedSecond.outputDir!, '单选题', '选择题 2');
    expect(await readdir(secondFolder)).toEqual(['答案.txt']);
    expect(await readFile(join(secondFolder, '答案.txt'), 'utf8')).not.toContain('不应交付的讲解内容');
    expect((await readdir(finishedSecond.outputDir!)).sort()).toEqual(['单选题']);
    expect(events.some((record) => record.status === 'completed')).toBe(true);
  });
});
