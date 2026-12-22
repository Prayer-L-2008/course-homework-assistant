import type { Assignment, GenerationRecord, Library, Question, QuestionRun } from '../src/shared/types';

export function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'q_1',
    number: '1',
    title: '示例题目',
    type: 'single-choice',
    category: '单选题',
    delivery: 'txt',
    contentText: '请选择正确答案。',
    options: [
      { key: 'A', text: '选项甲' },
      { key: 'B', text: '选项乙' },
      { key: 'C', text: '选项丙' },
      { key: 'D', text: '选项丁' }
    ],
    blankCount: 0,
    codeTemplate: '',
    attachments: [],
    images: [],
    sourceUrl: 'https://cg.hnu.edu.cn/assignment/problem?id=1',
    warnings: [],
    contentHash: 'hash_q_1',
    ...overrides
  };
}

export function makeAssignment(questions: Question[], overrides: Partial<Assignment> = {}): Assignment {
  return {
    id: 'a_1',
    courseId: 'c_1',
    courseName: '数据结构',
    title: '第一次作业',
    url: 'https://cg.hnu.edu.cn/assignment/list',
    questionCount: questions.length,
    questions,
    syncedAt: '2026-03-01T08:00:00.000Z',
    contentHash: 'hash_a_1',
    warnings: [],
    ...overrides
  };
}

export function makeRun(question: Question, overrides: Partial<QuestionRun> = {}): QuestionRun {
  const run: QuestionRun = {
    questionId: question.id,
    order: 0,
    title: question.title,
    type: question.type,
    delivery: question.delivery,
    status: 'done',
    result: {
      answer: 'A',
      answers: ['A'],
      code: '',
      explanation: '因为 A 正确。',
      warnings: []
    },
    attempts: 1,
    updatedAt: '2026-03-01T09:05:00.000Z',
    ...overrides
  };
  if (question.delivery === 'cpp') {
    run.result = {
      answer: '',
      answers: [],
      code: '#include <iostream>\nint main() { std::cout << 42; return 0; }\n',
      explanation: '直接输出 42。',
      warnings: []
    };
    run.compile = { status: 'passed' };
  }
  return run;
}

export function makeRecord(
  assignment: Assignment,
  runs: QuestionRun[],
  overrides: Partial<GenerationRecord> = {}
): GenerationRecord {
  return {
    id: 'gen_abcdef123456',
    assignmentId: assignment.id,
    courseName: assignment.courseName,
    assignmentTitle: assignment.title,
    assignmentUrl: assignment.url,
    assignmentHash: assignment.contentHash,
    model: 'deepseek-chat',
    baseUrl: 'https://api.deepseek.com/v1',
    createdAt: '2026-03-01T09:00:00.000Z',
    updatedAt: '2026-03-01T09:05:00.000Z',
    status: 'completed',
    questions: runs.map((run, index) => ({ ...run, order: index })),
    ...overrides
  };
}

export function makeLibrary(assignments: Assignment[]): Library {
  return {
    schemaVersion: 1,
    updatedAt: '2026-03-01T08:00:00.000Z',
    courses: [{ id: 'c_1', name: '数据结构' }],
    assignments,
    lastSyncAt: '2026-03-01T08:00:00.000Z'
  };
}
