import { access, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnswerResult, Assignment, GenerationRecord, GeneratedFile, Library, Question, QuestionRun } from '../../shared/types';
import { normalizeGeneratedFilePath, questionTypeLabel } from '../ai/generate';
import { deliveryTimestamp, formatLocalTime, sanitizeFileName } from '../util';
import { buildZipBuffer, normalizeZipEntryPath, writeZipFile, type ZipEntry } from './zip';

export interface PublishResult {
  outputDir: string;
  /** Sibling "<outputDir>.zip" archive containing the same delivery folder. */
  archivePath: string;
  /** Base folder name (also the top-level folder inside the ZIP). */
  archiveName: string;
  /** questionId -> absolute path of the delivered answer file, e.g. "…/<作业>/<题目>/答案.cpp". */
  files: Record<string, string>;
  /** questionId -> absolute path of 讲解.txt when an explanation was requested. */
  explanationFiles: Record<string, string>;
  /** questionId -> folder name inside outputDir. */
  folderNames: Record<string, string>;
  warnings: string[];
}

interface PublishMarker {
  generationId: string;
  assignmentTitle: string;
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function choiceSummary(result: AnswerResult): string {
  if (result.answers.length === 0) return result.answer;
  return result.answers.join('、');
}

function identityLines(question: Question, run: QuestionRun, assignment: Assignment): string[] {
  return [
    `课程：${assignment.courseName}`,
    `作业：${assignment.title}`,
    `题目：${question.title || run.title}`,
    `题型：${questionTypeLabel(question.type)}`
  ];
}

function buildTxtContent(question: Question, run: QuestionRun, assignment: Assignment, record: GenerationRecord): string {
  const lines: string[] = [];
  lines.push('========================================');
  lines.push(...identityLines(question, run, assignment));
  lines.push('========================================');
  lines.push('');
  lines.push('【题目】');
  lines.push(question.contentText.trim() || '（页面未提取到题干文字）');
  if (question.options.length > 0) {
    lines.push('');
    for (const option of question.options) lines.push(`${option.key}. ${option.text}`);
  }
  if (question.codeTemplate.trim()) {
    lines.push('');
    lines.push('【题目代码】');
    lines.push(question.codeTemplate.trim());
  }
  lines.push('');
  lines.push('【答案】');
  const result = run.result;
  if (!result) throw new Error('生成结果不存在，无法写入答案文件');
  if (question.type === 'single-choice' || question.type === 'multiple-choice') {
    lines.push(`答案：${choiceSummary(result)}`);
    if (question.options.length > 0) {
      lines.push('');
      for (const letter of result.answers) {
        const option = question.options.find((candidate) => candidate.key.toUpperCase() === letter.toUpperCase());
        if (option) lines.push(`${letter}. ${option.text}`);
      }
    }
  } else if (question.type === 'true-false') {
    lines.push(`答案：${result.answers[0] ?? result.answer}`);
  } else if (question.type === 'fill-blank') {
    const answers = result.answers.length > 0 ? result.answers : result.answer.split(/\r?\n/).filter(Boolean);
    answers.forEach((value, index) => lines.push(`第 ${index + 1} 空：${value}`));
  } else {
    lines.push(result.answer || result.code || '（无文字答案）');
  }
  if (run.compile && run.compile.status !== 'skipped') {
    lines.push('');
    lines.push(`【编译检查】${run.compile.status === 'passed' ? '通过' : '未通过'}`);
    if (run.compile.message) lines.push(run.compile.message);
  }
  const warnings = [...question.warnings, ...result.warnings];
  if (run.error) warnings.unshift(run.error);
  if (warnings.length > 0) {
    lines.push('');
    lines.push('【提示与警告】');
    for (const warning of [...new Set(warnings)]) lines.push(`- ${warning}`);
  }
  lines.push('');
  lines.push(`来源：${question.sourceUrl}`);
  if (record.model) lines.push(`生成模型：${record.model}`);
  lines.push(`生成时间：${formatLocalTime(record.updatedAt)}`);
  lines.push('');
  return lines.join('\n');
}

function buildCppContent(question: Question, run: QuestionRun, assignment: Assignment, record: GenerationRecord): string {
  const header = [
    `// 课程：${assignment.courseName}`,
    `// 作业：${assignment.title}`,
    `// 题目：${(question.title || run.title).replace(/[\r\n]+/g, ' ')}`,
    `// 题型：${questionTypeLabel(question.type)}`,
    `// 生成模型：${record.model}`,
    `// 生成时间：${formatLocalTime(record.updatedAt)}`
  ].join('\n');
  const code = (run.result?.code || run.result?.answer || '').replace(/^\uFEFF/, '').trim();
  if (!code) return `${header}\n// 生成结果中没有可用的 C++ 代码。\n`;
  return `${header}\n\n${code}\n`;
}

function validUploadFiles(result: AnswerResult, warnings: string[]): GeneratedFile[] {
  const files: GeneratedFile[] = [];
  const seen = new Set<string>();
  for (const file of result.files ?? []) {
    const path = normalizeGeneratedFilePath(file.path) ?? normalizeZipEntryPath(file.path);
    if (!path) {
      warnings.push(`提交文件 ${file.path} 的路径不合法，已忽略`);
      continue;
    }
    const key = path.toLowerCase();
    if (seen.has(key)) {
      warnings.push(`提交文件 ${path} 重名，已忽略`);
      continue;
    }
    const content = typeof file.content === 'string' ? file.content : '';
    if (!content.trim()) {
      warnings.push(`提交文件 ${path} 内容为空，已忽略`);
      continue;
    }
    seen.add(key);
    files.push({ path, content });
  }
  return files;
}

function buildSubmissionNotes(
  question: Question,
  run: QuestionRun,
  assignment: Assignment,
  record: GenerationRecord,
  files: GeneratedFile[],
  warnings: string[]
): string {
  const lines: string[] = [];
  lines.push('========================================');
  lines.push(...identityLines(question, run, assignment));
  lines.push('交付形式：提交文件.zip（解压后按题目要求提交其中文件）');
  lines.push('========================================');
  lines.push('');
  lines.push('【提交说明】');
  lines.push(run.result?.answer?.trim() || '请解压同目录的“提交文件.zip”，按题目要求提交其中的文件。');
  lines.push('');
  lines.push('【压缩包内文件】');
  for (const file of files) {
    lines.push(`- ${file.path}（${Buffer.byteLength(file.content, 'utf8')} 字节）`);
  }
  if (run.compile && run.compile.status === 'passed') {
    lines.push('');
    lines.push('【提交前检查】已在本地通过 C++ 编译检查，提交前请按题目要求重新编译并核对文件名与目录结构。');
  }
  const allWarnings = [...new Set([...question.warnings, ...(run.result?.warnings ?? []), ...warnings])];
  if (allWarnings.length > 0) {
    lines.push('');
    lines.push('【提示与警告】');
    for (const warning of allWarnings) lines.push(`- ${warning}`);
  }
  lines.push('');
  lines.push('【使用步骤】');
  lines.push('1. 解压同目录的“提交文件.zip”，查看并确认其中的全部文件。');
  lines.push('2. 按题目要求编译、运行或检查文件，再按平台要求上传（通常直接上传该压缩包，以题目说明为准）。');
  lines.push('3. 本压缩包仅包含纯文本文件；如需其他二进制文件，请依据其中的源码或说明自行生成。');
  lines.push('');
  lines.push(`来源：${question.sourceUrl}`);
  if (record.model) lines.push(`生成模型：${record.model}`);
  lines.push(`生成时间：${formatLocalTime(record.updatedAt)}`);
  lines.push('');
  return lines.join('\n');
}

export function explanationContent(
  question: Question,
  run: QuestionRun,
  assignment: Assignment,
  record: GenerationRecord
): string {
  const explanation = run.result?.explanation?.trim();
  const fallback =
    question.type === 'file-upload'
      ? '模型未返回单独的解题讲解，请结合同目录的“提交说明.txt”和“提交文件.zip”核对作品。'
      : question.type === 'programming' || question.type === 'code-fill' || question.type === 'code-fix'
        ? '模型未返回额外的解题讲解，请结合同目录的 C++ 答案文件中的注释核对算法和实现。'
        : `模型未返回额外的解题讲解，请参考答案：${run.result ? choiceSummary(run.result) || run.result.answer : '（无）'}`;
  const lines: string[] = [];
  lines.push('========================================');
  lines.push(...identityLines(question, run, assignment));
  lines.push('========================================');
  lines.push('');
  lines.push('【解题讲解】');
  lines.push(explanation || fallback);
  lines.push('');
  lines.push(`生成模型：${record.model}`);
  lines.push(`生成时间：${formatLocalTime(record.updatedAt)}`);
  lines.push('');
  return lines.join('\n');
}

interface PreparedQuestion {
  run: QuestionRun;
  question: Question;
  folderName: string;
  files: Array<{ name: string; content: string | Uint8Array }>;
  answerFile: string;
  explanationFile?: string;
}

function prepareQuestionFiles(
  question: Question,
  run: QuestionRun,
  assignment: Assignment,
  record: GenerationRecord,
  folderName: string,
  warnings: string[]
): PreparedQuestion | null {
  if (run.status !== 'done' || !run.result) {
    warnings.push(`题目「${question.title || run.title}」未成功生成，未写入交付文件夹`);
    return null;
  }
  const files: Array<{ name: string; content: string | Uint8Array }> = [];
  let answerName = '答案.txt';
  if (run.delivery === 'cpp') {
    answerName = '答案.cpp';
    files.push({ name: answerName, content: buildCppContent(question, run, assignment, record) });
  } else if (run.delivery === 'zip') {
    const uploads = validUploadFiles(run.result, warnings);
    if (uploads.length === 0) {
      warnings.push(`题目「${question.title || run.title}」没有可打包的提交文件，未写入交付文件夹`);
      return null;
    }
    const innerZip = buildInnerZip(uploads);
    answerName = '提交文件.zip';
    files.push({ name: answerName, content: innerZip });
    files.push({
      name: '提交说明.txt',
      content: buildSubmissionNotes(question, run, assignment, record, uploads, warnings)
    });
  } else {
    files.push({ name: answerName, content: buildTxtContent(question, run, assignment, record) });
  }

  let explanationFile: string | undefined;
  if (run.withExplanation === true) {
    explanationFile = '讲解.txt';
    files.push({ name: explanationFile, content: explanationContent(question, run, assignment, record) });
  }
  return {
    run,
    question,
    folderName,
    files,
    answerFile: `${folderName}/${answerName}`,
    explanationFile: explanationFile ? `${folderName}/${explanationFile}` : undefined
  };
}

function buildInnerZip(uploads: GeneratedFile[]): Uint8Array {
  return buildZipBuffer(uploads.map((file) => ({ path: file.path, content: file.content })));
}

async function readMarker(markerPath: string): Promise<PublishMarker | null> {
  try {
    const parsed = JSON.parse(await readFile(markerPath, 'utf8')) as Partial<PublishMarker>;
    if (typeof parsed.generationId === 'string') {
      return { generationId: parsed.generationId, assignmentTitle: typeof parsed.assignmentTitle === 'string' ? parsed.assignmentTitle : '' };
    }
  } catch {
    // A missing or malformed marker simply means the folder is not ours to overwrite.
  }
  return null;
}

interface TargetPaths {
  folderName: string;
  dir: string;
  zipPath: string;
  markerPath: string;
}

async function chooseDeliveryTarget(outputRoot: string, baseName: string, generationId: string): Promise<TargetPaths> {
  for (let attempt = 1; attempt <= 500; attempt += 1) {
    const folderName = attempt === 1 ? baseName : `${baseName}_${attempt}`;
    const dir = join(outputRoot, folderName);
    const zipPath = `${dir}.zip`;
    const markerPath = `${dir}.publish.json`;
    const marker = await readMarker(markerPath);
    if (marker?.generationId === generationId && (await pathExists(dir))) {
      return { folderName, dir, zipPath, markerPath };
    }
    if (marker) continue;
    if (!(await pathExists(dir)) && !(await pathExists(zipPath))) {
      return { folderName, dir, zipPath, markerPath };
    }
  }
  throw new Error('输出目录中同名交付文件夹过多，请清理旧输出后重试');
}

/**
 * Publishes the successfully generated questions of a record as:
 *   <outputRoot>/<YYYY-MM-DD_HHmmss-作业名称>/<题目名称>/答案.txt|答案.cpp|提交文件.zip(+提交说明.txt) [+ 讲解.txt]
 * and a sibling "<folder>.zip" archive containing the same folder at its root.
 * Failed or unfinished runs are left out of the delivery folder; the previous owned publish is replaced atomically as a whole.
 */
export async function publishGeneration(
  record: GenerationRecord,
  library: Library,
  outputRoot: string
): Promise<PublishResult> {
  const assignment = library.assignments.find((item) => item.id === record.assignmentId);
  if (!assignment) throw new Error('题库中找不到该作业，无法发布答案文件');
  const questionMap = new Map(assignment.questions.map((question) => [question.id, question]));
  await mkdir(outputRoot, { recursive: true });

  const baseName = `${deliveryTimestamp(new Date(record.createdAt))}-${sanitizeFileName(assignment.title, 60)}`;
  const target = await chooseDeliveryTarget(outputRoot, baseName, record.id);

  const prepared: PreparedQuestion[] = [];
  const warnings: string[] = [];
  const usedFolders = new Set<string>();
  for (const run of [...record.questions].sort((a, b) => a.order - b.order)) {
    const question = questionMap.get(run.questionId);
    if (!question) {
      warnings.push(`题库中找不到题目 ${run.questionId}，已跳过`);
      continue;
    }
    const title = question.title || run.title || `题目${run.order + 1}`;
    let folderName = sanitizeFileName(title, 50);
    let counter = 2;
    while (usedFolders.has(folderName.toLowerCase())) {
      folderName = `${sanitizeFileName(title, 46)}_${counter}`;
      counter += 1;
    }
    usedFolders.add(folderName.toLowerCase());
    const item = prepareQuestionFiles(question, run, assignment, record, folderName, warnings);
    if (item) prepared.push(item);
  }
  if (prepared.length === 0) {
    throw new Error('所选题目中没有成功生成的答案，未创建交付文件夹和压缩包');
  }

  const stagingDir = join(outputRoot, `.publish-tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const zipTemp = `${stagingDir}.zip.tmp`;
  const archiveEntries: ZipEntry[] = [];
  const files: Record<string, string> = {};
  const explanationFiles: Record<string, string> = {};
  const folderNames: Record<string, string> = {};

  try {
    await mkdir(stagingDir, { recursive: true });
    for (const item of prepared) {
      const folderPath = join(stagingDir, item.folderName);
      await mkdir(folderPath, { recursive: true });
      for (const file of item.files) {
        await writeFile(join(folderPath, file.name), file.content);
        archiveEntries.push({
          path: `${target.folderName}/${item.folderName}/${file.name}`,
          content: file.content
        });
      }
      files[item.run.questionId] = join(target.dir, item.answerFile);
      folderNames[item.run.questionId] = item.folderName;
      if (item.explanationFile) explanationFiles[item.run.questionId] = join(target.dir, item.explanationFile);
    }

    await writeZipFile(zipTemp, archiveEntries);
    await rm(target.dir, { recursive: true, force: true });
    await rm(target.zipPath, { force: true });
    await rename(stagingDir, target.dir);
    await rename(zipTemp, target.zipPath);
    await writeFile(
      target.markerPath,
      JSON.stringify({ generationId: record.id, assignmentTitle: assignment.title, directory: target.folderName } satisfies PublishMarker & { directory: string }, null, 2),
      'utf8'
    );
  } catch (error) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(zipTemp, { force: true }).catch(() => undefined);
    throw error;
  }

  return {
    outputDir: target.dir,
    archivePath: target.zipPath,
    archiveName: target.folderName,
    files,
    explanationFiles,
    folderNames,
    warnings
  };
}
