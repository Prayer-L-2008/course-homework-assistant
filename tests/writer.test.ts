import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { publishGeneration } from '../src/main/deliver/writer';
import { deliveryTimestamp } from '../src/main/util';
import { makeAssignment, makeLibrary, makeQuestion, makeRecord, makeRun } from './fixtures';

let outputRoot = '';

beforeEach(async () => {
  outputRoot = await mkdtemp(join(tmpdir(), 'cg-writer-test-'));
});

afterEach(async () => {
  await rm(outputRoot, { recursive: true, force: true });
});

describe('publishGeneration', () => {
  it('writes one folder per question plus a same-named delivery folder and ZIP with optional explanations', async () => {
    const choice = makeQuestion({ id: 'q_choice', title: '选择题 1', type: 'single-choice' });
    const fill = makeQuestion({
      id: 'q_fill',
      title: '填空题：栈/队列',
      type: 'fill-blank',
      options: [],
      blankCount: 2,
      contentText: '栈是___，队列是___。',
      sourceUrl: 'https://cg.hnu.edu.cn/assignment/2'
    });
    const code = makeQuestion({
      id: 'q_code',
      title: 'A+B Problem',
      type: 'programming',
      delivery: 'cpp',
      options: [],
      contentText: '输入两个整数，输出和。',
      sourceUrl: 'https://cg.hnu.edu.cn/assignment/3'
    });
    const assignment = makeAssignment([choice, fill, code]);
    const runs = [
      makeRun(choice, { questionId: choice.id, withExplanation: false }),
      makeRun(fill, {
        questionId: fill.id,
        type: 'fill-blank',
        withExplanation: true,
        result: { answer: '后进先出\n先进先出', answers: ['后进先出', '先进先出'], code: '', explanation: '基本定义', warnings: [] }
      }),
      makeRun(code, { questionId: code.id, type: 'programming', delivery: 'cpp', withExplanation: true })
    ];
    const record = makeRecord(assignment, runs);
    const result = await publishGeneration(record, makeLibrary([assignment]), outputRoot);

    const expectedFolder = `${deliveryTimestamp(new Date(record.createdAt))}-第一次作业`;
    expect(basename(result.outputDir)).toBe(expectedFolder);
    expect(basename(result.archivePath)).toBe(`${expectedFolder}.zip`);
    expect(result.archivePath).toBe(`${result.outputDir}.zip`);
    expect(result.folderNames).toEqual({
      q_choice: '单选题/选择题 1',
      q_fill: '填空题/填空题：栈_队列',
      q_code: '编程题/A+B Problem'
    });

    // Returned paths are absolute and resolve inside "<题型>/<题目>" folders.
    expect(result.files.q_choice).toBe(join(result.outputDir, '单选题', '选择题 1', '答案.txt'));
    expect(result.files.q_fill).toBe(join(result.outputDir, '填空题', '填空题：栈_队列', '答案.txt'));
    expect(result.files.q_code).toBe(join(result.outputDir, '编程题', 'A+B Problem', '答案.cpp'));
    expect(result.explanationFiles).toEqual({
      q_fill: join(result.outputDir, '填空题', '填空题：栈_队列', '讲解.txt'),
      q_code: join(result.outputDir, '编程题', 'A+B Problem', '讲解.txt')
    });

    // The delivery root contains only question-type folders, with no notice/metadata leftovers.
    const typeFolders = (await readdir(result.outputDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    expect(typeFolders.every((entry) => entry.isDirectory())).toBe(true);
    expect(typeFolders.map((entry) => entry.name).sort()).toEqual(['单选题', '填空题', '编程题'].sort());
    expect((await readdir(join(result.outputDir, '单选题'))).sort()).toEqual(['选择题 1']);
    expect((await readdir(join(result.outputDir, '单选题', '选择题 1'))).sort()).toEqual(['答案.txt']);
    expect((await readdir(join(result.outputDir, '填空题', '填空题：栈_队列'))).sort()).toEqual(['答案.txt', '讲解.txt'].sort());
    expect((await readdir(join(result.outputDir, '编程题', 'A+B Problem'))).sort()).toEqual(['答案.cpp', '讲解.txt'].sort());

    const choiceText = await readFile(result.files.q_choice, 'utf8');
    expect(choiceText).toContain('【答案】\n答案：A');
    expect(choiceText).toContain('A. 选项甲');
    expect(choiceText).toContain('生成模型：deepseek-chat');

    const fillText = await readFile(result.files.q_fill, 'utf8');
    expect(fillText).toContain('第 1 空：后进先出');
    expect(fillText).toContain('第 2 空：先进先出');
    expect(fillText).not.toContain('基本定义');

    const fillExplanation = await readFile(result.explanationFiles.q_fill, 'utf8');
    expect(fillExplanation).toContain('【解题讲解】');
    expect(fillExplanation).toContain('题目：填空题：栈/队列');
    expect(fillExplanation).toContain('基本定义');

    const cpp = await readFile(result.files.q_code, 'utf8');
    expect(cpp).toContain('// 课程：数据结构');
    expect(cpp).toContain('// 题型：编程题');
    expect(cpp).toContain('int main()');
    expect(cpp).toContain('std::cout << 42');
    const codeExplanation = await readFile(result.explanationFiles.q_code, 'utf8');
    expect(codeExplanation).toContain('直接输出 42。');

    // The sibling archive mirrors the folder, with the delivery folder at its root.
    const archive = unzipSync(new Uint8Array(await readFile(result.archivePath)));
    expect(Object.keys(archive).sort()).toEqual(
      [
        `${expectedFolder}/单选题/选择题 1/答案.txt`,
        `${expectedFolder}/填空题/填空题：栈_队列/答案.txt`,
        `${expectedFolder}/填空题/填空题：栈_队列/讲解.txt`,
        `${expectedFolder}/编程题/A+B Problem/答案.cpp`,
        `${expectedFolder}/编程题/A+B Problem/讲解.txt`
      ].sort()
    );
    expect(strFromU8(archive[`${expectedFolder}/编程题/A+B Problem/答案.cpp`])).toBe(cpp);
    expect(strFromU8(archive[`${expectedFolder}/单选题/选择题 1/答案.txt`])).toBe(choiceText);
  });

  it('replaces the previously owned delivery folder and ZIP as a whole when republishing', async () => {
    const q = makeQuestion({ id: 'q_1', title: '选择题 1' });
    const assignment = makeAssignment([q]);
    const record = makeRecord(assignment, [makeRun(q, { questionId: q.id, withExplanation: true })]);

    const unrelated = join(outputRoot, '其他作业');
    await mkdir(unrelated, { recursive: true });
    await writeFile(join(unrelated, '保留.txt'), '别的工作成果', 'utf8');

    const first = await publishGeneration(record, makeLibrary([assignment]), outputRoot);
    expect(await readFile(first.explanationFiles.q_1, 'utf8')).toContain('【解题讲解】');
    await writeFile(join(first.outputDir, '旧说明.md'), 'stale at assignment root', 'utf8');
    await writeFile(join(first.outputDir, '单选题', '选择题 1', '旧答案.txt'), 'stale inside question folder', 'utf8');
    await writeFile(`${first.outputDir}.publish.json`, '{"generationId":"legacy"}', 'utf8');

    record.outputDir = first.outputDir;
    record.publishedAt = '2026-03-01T09:06:00.000Z';
    record.questions[0].withExplanation = false;
    record.questions[0].result = { answer: 'B', answers: ['B'], code: '', explanation: '更新', warnings: [] };
    const second = await publishGeneration(record, makeLibrary([assignment]), outputRoot);

    expect(second.outputDir).toBe(first.outputDir);
    expect(second.archivePath).toBe(first.archivePath);
    expect(second.explanationFiles).toEqual({});
    expect((await readdir(second.outputDir)).sort()).toEqual(['单选题']);
    expect((await readdir(join(second.outputDir, '单选题'))).sort()).toEqual(['选择题 1']);
    expect((await readdir(join(second.outputDir, '单选题', '选择题 1'))).sort()).toEqual(['答案.txt']);
    expect((await readdir(outputRoot)).sort()).toEqual(
      [basename(second.outputDir), basename(second.archivePath), '其他作业'].sort()
    );
    expect(await readFile(join(unrelated, '保留.txt'), 'utf8')).toBe('别的工作成果');
    const content = await readFile(second.files.q_1, 'utf8');
    expect(content).toContain('答案：B');
    const archive = unzipSync(new Uint8Array(await readFile(second.archivePath)));
    expect(Object.keys(archive)).toEqual([`${basename(second.outputDir)}/单选题/选择题 1/答案.txt`]);
  });

  it('builds only an upload ZIP (and optional explanation) for a file-upload question, ignoring unsafe or empty entries', async () => {
    const upload = makeQuestion({
      id: 'q_upload',
      title: '作业十：文件上传',
      type: 'file-upload',
      category: '文件上传题',
      delivery: 'zip',
      options: [],
      contentText: '请提交源代码和说明文档。'
    });
    const assignment = makeAssignment([upload]);
    const run = makeRun(upload, {
      questionId: upload.id,
      type: 'file-upload',
      delivery: 'zip',
      withExplanation: true,
      result: {
        answer: '压缩包包含 main.cpp 与 README.md。',
        answers: [],
        code: '',
        explanation: '按题目要求组织提交文件。',
        warnings: [],
        files: [
          { path: 'main.cpp', content: 'int main() { return 0; }' },
          { path: 'docs/README.md', content: '# 说明' },
          { path: 'empty.txt', content: '   ' },
          { path: '../escape.txt', content: 'bad' }
        ]
      }
    });
    const record = makeRecord(assignment, [run]);
    const result = await publishGeneration(record, makeLibrary([assignment]), outputRoot);

    expect(result.folderNames.q_upload).toBe('文件上传题/作业十：文件上传');
    expect(result.files.q_upload).toBe(join(result.outputDir, '文件上传题', '作业十：文件上传', '提交文件.zip'));
    expect(result.explanationFiles.q_upload).toBe(join(result.outputDir, '文件上传题', '作业十：文件上传', '讲解.txt'));
    expect((await readdir(result.outputDir)).sort()).toEqual(['文件上传题']);
    expect((await readdir(join(result.outputDir, '文件上传题', '作业十：文件上传'))).sort()).toEqual([
      '提交文件.zip',
      '讲解.txt'
    ].sort());
    expect(await readdir(join(result.outputDir, '文件上传题'))).toEqual(['作业十：文件上传']);

    const inner = unzipSync(new Uint8Array(await readFile(result.files.q_upload)));
    expect(Object.keys(inner).sort()).toEqual(['docs/README.md', 'main.cpp']);
    expect(strFromU8(inner['main.cpp'])).toBe('int main() { return 0; }');
    expect(strFromU8(inner['docs/README.md'])).toBe('# 说明');

    // No 提交说明.txt or other redundant files: only the ZIP and the requested explanation remain.
    const archive = unzipSync(new Uint8Array(await readFile(result.archivePath)));
    expect(Object.keys(archive).sort()).toEqual(
      [
        `${basename(result.outputDir)}/文件上传题/作业十：文件上传/提交文件.zip`,
        `${basename(result.outputDir)}/文件上传题/作业十：文件上传/讲解.txt`
      ].sort()
    );
    expect(result.warnings.some((warning) => warning.includes('empty.txt'))).toBe(true);
    expect(result.warnings.some((warning) => warning.includes('../escape.txt'))).toBe(true);
  });

  it('omits failed questions and refuses to publish when no selected question succeeded', async () => {
    const done = makeQuestion({ id: 'q_done', title: '选择题 1' });
    const failed = makeQuestion({ id: 'q_fail', title: '改错题', type: 'code-fix', delivery: 'cpp', options: [] });
    const assignment = makeAssignment([done, failed]);
    const failedRun = makeRun(failed, {
      questionId: failed.id,
      type: 'code-fix',
      delivery: 'cpp',
      status: 'failed',
      result: undefined,
      error: '模型没有返回 C++ 代码'
    });
    const partial = makeRecord(assignment, [makeRun(done, { questionId: done.id }), failedRun], { status: 'partial' });
    const result = await publishGeneration(partial, makeLibrary([assignment]), outputRoot);
    expect(Object.keys(result.files)).toEqual(['q_done']);
    expect(result.folderNames).toEqual({ q_done: '单选题/选择题 1' });
    expect(result.warnings.some((warning) => warning.includes('改错题'))).toBe(true);
    expect(await readdir(result.outputDir)).toEqual(['单选题']);
    expect(await readdir(join(result.outputDir, '单选题'))).toEqual(['选择题 1']);
    const archive = unzipSync(new Uint8Array(await readFile(result.archivePath)));
    expect(Object.keys(archive)).toEqual([`${basename(result.outputDir)}/单选题/选择题 1/答案.txt`]);

    const allFailed = makeRecord(assignment, [failedRun], { status: 'failed' });
    await expect(publishGeneration(allFailed, makeLibrary([assignment]), outputRoot)).rejects.toThrow(
      '所选题目中没有成功生成的答案'
    );
  });

  it('deduplicates identical sanitized question folder names', async () => {
    const a = makeQuestion({ id: 'q_a', title: '同名?题目', type: 'single-choice' });
    const b = makeQuestion({ id: 'q_b', title: '同名*题目', type: 'single-choice' });
    const assignment = makeAssignment([a, b]);
    const record = makeRecord(assignment, [
      makeRun(a, { questionId: a.id }),
      makeRun(b, { questionId: b.id })
    ]);
    const result = await publishGeneration(record, makeLibrary([assignment]), outputRoot);
    expect(result.folderNames).toEqual({ q_a: '单选题/同名_题目', q_b: '单选题/同名_题目_2' });
    expect(dirname(result.files.q_a)).not.toBe(dirname(result.files.q_b));
    expect(dirname(result.files.q_a)).toBe(join(result.outputDir, '单选题', '同名_题目'));
    expect(dirname(result.files.q_b)).toBe(join(result.outputDir, '单选题', '同名_题目_2'));
    expect(new Set(Object.values(result.files)).size).toBe(2);
    expect(basename(result.files.q_a)).toBe('答案.txt');
    expect(basename(result.files.q_b)).toBe('答案.txt');
  });

  it('keeps same-named questions in their own type folders and adds no extra files', async () => {
    const singleA = makeQuestion({ id: 'q_s1', title: '同名题目', type: 'single-choice' });
    const multi = makeQuestion({ id: 'q_m1', title: '同名题目', type: 'multiple-choice', options: [] });
    const singleB = makeQuestion({ id: 'q_s2', title: '同名题目', type: 'single-choice' });
    const assignment = makeAssignment([singleA, multi, singleB]);
    const record = makeRecord(assignment, [
      makeRun(singleA, { questionId: singleA.id, withExplanation: false }),
      makeRun(multi, { questionId: multi.id, type: 'multiple-choice', withExplanation: false }),
      makeRun(singleB, { questionId: singleB.id, withExplanation: false })
    ]);
    const result = await publishGeneration(record, makeLibrary([assignment]), outputRoot);

    expect(result.folderNames).toEqual({
      q_s1: '单选题/同名题目',
      q_m1: '多选题/同名题目',
      q_s2: '单选题/同名题目_2'
    });
    const rootEntries = (await readdir(result.outputDir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    expect(rootEntries.map((entry) => [entry.name, entry.isDirectory()])).toEqual([
      ['单选题', true],
      ['多选题', true]
    ].sort((a, b) => a[0].localeCompare(b[0])));
    expect((await readdir(join(result.outputDir, '单选题'))).sort()).toEqual(['同名题目', '同名题目_2'].sort());
    expect(await readdir(join(result.outputDir, '多选题'))).toEqual(['同名题目']);
    expect(await readdir(join(result.outputDir, '多选题', '同名题目'))).toEqual(['答案.txt']);
    expect(await readdir(join(result.outputDir, '单选题', '同名题目'))).toEqual(['答案.txt']);
    expect(await readdir(join(result.outputDir, '单选题', '同名题目_2'))).toEqual(['答案.txt']);

    const archive = unzipSync(new Uint8Array(await readFile(result.archivePath)));
    const top = basename(result.outputDir);
    expect(Object.keys(archive).sort()).toEqual(
      [
        `${top}/单选题/同名题目/答案.txt`,
        `${top}/单选题/同名题目_2/答案.txt`,
        `${top}/多选题/同名题目/答案.txt`
      ].sort()
    );
  });

  it('suffixes the delivery name instead of overwriting another generation without a recorded output folder', async () => {
    const existing = join(outputRoot, '2026-03-01_170000-第一次作业');
    await mkdir(existing, { recursive: true });
    await writeFile(join(existing, '保留.txt'), '旧交付', 'utf8');
    const q = makeQuestion({ id: 'q_1', title: '选择题 1' });
    const assignment = makeAssignment([q]);
    const record = makeRecord(assignment, [makeRun(q, { questionId: q.id })]);
    record.outputDir = undefined;

    const result = await publishGeneration(record, makeLibrary([assignment]), outputRoot);
    expect(basename(result.outputDir)).toBe('2026-03-01_170000-第一次作业_2');
    expect(basename(result.archivePath)).toBe('2026-03-01_170000-第一次作业_2.zip');
    expect(await readFile(join(existing, '保留.txt'), 'utf8')).toBe('旧交付');
    expect(await readdir(existing)).toEqual(['保留.txt']);
  });

  it('throws when the assignment is missing from the library', async () => {
    const q = makeQuestion();
    const assignment = makeAssignment([q]);
    const record = makeRecord(assignment, [makeRun(q, { questionId: q.id })], { assignmentId: 'a_missing' });
    await expect(publishGeneration(record, makeLibrary([assignment]), outputRoot)).rejects.toThrow(
      '题库中找不到该作业'
    );
  });
});
