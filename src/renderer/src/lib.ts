import type {
  DeliveryType,
  GenerationRecord,
  GenerationStatus,
  QuestionRunStatus,
  QuestionType,
  SyncPhase
} from '../../shared/types';

export type ToastKind = 'success' | 'error' | 'info';

export const SITE_URL = 'https://cg.hnu.edu.cn/indexcs/simple.jsp?loginErr=0';

export const QUESTION_TYPE_OPTIONS: Array<{ value: QuestionType; label: string }> = [
  { value: 'single-choice', label: '单选题' },
  { value: 'multiple-choice', label: '多选题' },
  { value: 'true-false', label: '判断题' },
  { value: 'fill-blank', label: '填空题' },
  { value: 'code-fill', label: '程序补全' },
  { value: 'code-fix', label: '程序改错' },
  { value: 'programming', label: '编程题' },
  { value: 'file-upload', label: '文件上传题' },
  { value: 'short-answer', label: '简答题' },
  { value: 'calculation', label: '计算题' },
  { value: 'other', label: '其他' },
  { value: 'unknown', label: '未识别' }
];

const QUESTION_TYPE_LABELS = new Map(QUESTION_TYPE_OPTIONS.map((item) => [item.value, item.label]));

export function questionTypeLabel(type: QuestionType): string {
  return QUESTION_TYPE_LABELS.get(type) ?? '未识别';
}

export function deliveryLabel(delivery: DeliveryType): string {
  if (delivery === 'cpp') return 'CPP 文件';
  if (delivery === 'zip') return 'ZIP 压缩包';
  return '文本文档';
}

export function statusLabel(status: GenerationStatus): string {
  switch (status) {
    case 'running':
      return '生成中';
    case 'completed':
      return '已完成';
    case 'partial':
      return '部分完成';
    case 'cancelled':
      return '已取消';
    case 'paused':
      return '已暂停';
    case 'interrupted':
      return '已中断';
    default:
      return '生成失败';
  }
}

export function questionRunStatusLabel(status: QuestionRunStatus): string {
  switch (status) {
    case 'done':
      return '已完成';
    case 'running':
      return '生成中';
    case 'failed':
      return '失败';
    default:
      return '等待中';
  }
}

export function syncPhaseLabel(phase: SyncPhase): string {
  switch (phase) {
    case 'checking-auth':
      return '检查登录状态';
    case 'courses':
      return '读取课程列表';
    case 'assignments':
      return '读取作业列表';
    case 'questions':
      return '读取题目内容';
    case 'discovering':
      return '发现课程与作业';
    case 'extracting':
      return '解析作业与题目';
    case 'downloading':
      return '下载附件与图片';
    case 'done':
      return '同步完成';
    case 'error':
      return '同步失败';
    case 'cancelled':
      return '已取消同步';
    default:
      return '尚未同步';
  }
}

export function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '未知错误');
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:Uncaught\s+)?Error:\s*/i, '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .trim();
}

const dateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false
});

const fullDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

function toDate(value?: string): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatTime(value?: string): string {
  const date = toDate(value);
  if (!date) return '—';
  const now = new Date();
  const text = dateTimeFormatter.format(date);
  if (date.getFullYear() !== now.getFullYear()) return `${date.getFullYear()}/${text}`;
  return text;
}

export function formatFullTime(value?: string): string {
  const date = toDate(value);
  return date ? fullDateTimeFormatter.format(date) : '—';
}

export function shortText(text: string, max = 180): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= max) return compact;
  return `${compact.slice(0, max)}…`;
}

export function baseName(filePath: string): string {
  const parts = filePath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export function parentDir(filePath: string): string {
  const normalized = filePath.replace(/[\\/]+$/, '');
  const index = Math.max(normalized.lastIndexOf('\\'), normalized.lastIndexOf('/'));
  return index > 0 ? normalized.slice(0, index) : normalized;
}

export function isResumable(record: GenerationRecord): boolean {
  if (record.status === 'running' || record.status === 'completed') return false;
  return record.questions.some((question) => question.status !== 'done');
}

export function completedCount(record: GenerationRecord): number {
  return record.questions.filter((question) => question.status === 'done').length;
}

export function upsertGeneration(
  generations: GenerationRecord[],
  generation: GenerationRecord
): GenerationRecord[] {
  const next = [generation, ...generations.filter((item) => item.id !== generation.id)];
  next.sort((left, right) => {
    if (left.status === 'running' && right.status !== 'running') return -1;
    if (right.status === 'running' && left.status !== 'running') return 1;
    return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
  });
  return next;
}

export function typeCategory(type: QuestionType): 'code' | 'choice' | 'blank' | 'text' {
  if (type === 'programming' || type === 'code-fill' || type === 'code-fix') return 'code';
  if (type === 'single-choice' || type === 'multiple-choice' || type === 'true-false') return 'choice';
  if (type === 'fill-blank') return 'blank';
  return 'text';
}
