import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Circle,
  Clock,
  ExternalLink,
  BookOpen,
  FileArchive,
  FileCode,
  FileText,
  FolderOpen,
  History,
  Loader2,
  Play,
  XCircle
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { GenerationRecord, QuestionRun } from '../../../shared/types';
import {
  baseName,
  completedCount,
  deliveryLabel,
  formatFullTime,
  formatTime,
  isResumable,
  parentDir,
  questionRunStatusLabel,
  questionTypeLabel,
  statusLabel
} from '../lib';

interface HistoryPageProps {
  generations: GenerationRecord[];
  focusId: string | null;
  resuming: boolean;
  onOpenPath: (path: string) => Promise<void>;
  onOpenExternal: (url: string) => Promise<void>;
  onResume: (
    generationId: string,
    options?: { questionIds?: string[]; explainQuestionIds?: string[] }
  ) => Promise<void>;
  onCancelGeneration: () => Promise<void>;
  onGoWorkspace: () => void;
}

function RunIcon({ status }: { status: QuestionRun['status'] }): JSX.Element {
  if (status === 'done') return <CheckCircle2 size={15} className="qi done" />;
  if (status === 'running') return <Loader2 size={15} className="qi running spin" />;
  if (status === 'failed') return <XCircle size={15} className="qi failed" />;
  return <Circle size={15} className="qi pending" />;
}

function QuestionResult({
  question,
  onOpenPath
}: {
  question: QuestionRun;
  onOpenPath: (path: string) => Promise<void>;
}): JSX.Element {
  const result = question.result;
  const answers = result?.answers ?? [];
  const answerText = result?.answer?.trim() ?? '';
  const code = result?.code?.trim() ?? '';
  const duplicateAnswer = answers.length === 1 && answerText === answers[0].trim();
  const hasResult = Boolean(result && (answers.length > 0 || answerText || code || result.explanation?.trim()));

  return (
    <details className="result-item">
      <summary>
        <span className="result-number">{question.order}</span>
        <div className="result-summary-main">
          <strong>{question.title || `第 ${question.order} 题`}</strong>
          <span>
            {questionTypeLabel(question.type)} · {deliveryLabel(question.delivery)} · 尝试 {question.attempts} 次
            {question.withExplanation ? ' · 附讲解' : ''}
          </span>
        </div>
        {question.compile && question.compile.status !== 'skipped' ? (
          <span className={`compile-badge ${question.compile.status}`}>
            {question.compile.status === 'passed' ? '编译通过' : '编译未通过'}
          </span>
        ) : null}
        <span className={`run-state ${question.status}`}>
          <RunIcon status={question.status} />
          {questionRunStatusLabel(question.status)}
        </span>
        <ChevronDown size={16} className="result-chevron" />
      </summary>
      <div className="result-body">
        {question.error ? (
          <div className="inline-note error compact">
            <AlertCircle size={14} />
            <div>{question.error}</div>
          </div>
        ) : null}
        {question.compile?.status === 'failed' ? (
          <div className="inline-note warning compact">
            <AlertTriangle size={14} />
            <div>
              <strong>编译未通过</strong>
              <pre>{question.compile.message || '编译器返回了错误。'}</pre>
            </div>
          </div>
        ) : null}
        {question.compile?.status === 'passed' ? (
          <div className="compile-ok">
            <CheckCircle2 size={13} />
            {question.compile.message || '已通过 g++ 语法编译检查'}
          </div>
        ) : null}

        {!hasResult ? (
          <p className="result-empty">{question.status === 'done' ? '该题没有可预览的答案内容。' : '这道题尚未生成答案。'}</p>
        ) : (
          <>
            {code ? (
              <div className="answer-block">
                <div className="answer-label">
                  <FileCode size={13} />
                  C++ 代码
                </div>
                <pre className="code-view">{code}</pre>
              </div>
            ) : null}
            {answers.length > 0 ? (
              <div className="answer-block">
                <div className="answer-label">答案</div>
                <div className="answer-pills">
                  {answers.map((item, index) => (
                    <span key={index}>{item}</span>
                  ))}
                </div>
              </div>
            ) : null}
            {answerText && !duplicateAnswer ? (
              <div className="answer-block">
                <div className="answer-label">作答内容</div>
                <pre className="answer-text">{answerText}</pre>
              </div>
            ) : null}
            {result?.explanation?.trim() ? (
              <div className="answer-block">
                <div className="answer-label">
                  <BookOpen size={13} />
                  讲解
                </div>
                <pre className="answer-text">{result.explanation}</pre>
              </div>
            ) : null}
            {result && result.warnings.length > 0 ? (
              <div className="answer-warnings">
                {result.warnings.map((warning, index) => (
                  <span key={index}>
                    <AlertTriangle size={12} />
                    {warning}
                  </span>
                ))}
              </div>
            ) : null}
          </>
        )}

        {question.file ? (
          <div className="result-file">
            <button
              type="button"
              className="btn tiny ghost"
              onClick={() => question.file && void onOpenPath(parentDir(question.file))}
            >
              <FolderOpen size={13} />
              打开所在文件夹
            </button>
            <button type="button" className="btn tiny ghost" onClick={() => question.file && void onOpenPath(question.file)}>
              {question.delivery === 'cpp' ? (
                <FileCode size={13} />
              ) : question.delivery === 'zip' ? (
                <FileArchive size={13} />
              ) : (
                <FileText size={13} />
              )}
              打开 {baseName(question.file)}
            </button>
            {question.explanationFile ? (
              <button
                type="button"
                className="btn tiny ghost"
                onClick={() => question.explanationFile && void onOpenPath(question.explanationFile)}
              >
                <BookOpen size={13} />
                打开 {baseName(question.explanationFile)}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function HistoryPage({
  generations,
  focusId,
  resuming,
  onOpenPath,
  onOpenExternal,
  onResume,
  onCancelGeneration,
  onGoWorkspace
}: HistoryPageProps): JSX.Element {
  const [selectedId, setSelectedId] = useState<string | null>(focusId ?? generations[0]?.id ?? null);

  useEffect(() => {
    if (focusId && generations.some((generation) => generation.id === focusId)) {
      setSelectedId(focusId);
    }
  }, [focusId, generations]);

  useEffect(() => {
    if (generations.length === 0) {
      setSelectedId(null);
      return;
    }
    if (!selectedId || !generations.some((generation) => generation.id === selectedId)) {
      setSelectedId(generations[0].id);
    }
  }, [generations, selectedId]);

  const selected = generations.find((generation) => generation.id === selectedId) ?? generations[0] ?? null;
  const runningAny = generations.some((generation) => generation.status === 'running');
  const done = selected ? completedCount(selected) : 0;
  const total = selected?.questions.length ?? 0;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  return (
    <div className="page history-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">ARCHIVE</div>
          <h1>生成记录</h1>
          <p>回顾每次生成的进度、题目答案和编译检查结果，未完成的任务可以从中断处继续。</p>
        </div>
        <div className="page-head-actions">
          <span className="head-stat">
            <History size={15} />
            共 {generations.length} 条记录
          </span>
        </div>
      </header>

      {generations.length === 0 ? (
        <section className="empty-state">
          <div className="empty-art compact-art" aria-hidden="true">
            <div className="empty-art-ring ring-one" />
            <div className="empty-art-core">
              <History size={34} />
            </div>
          </div>
          <h2>还没有生成记录</h2>
          <p>在作业工作台选择一项作业并生成答案后，每次生成的进度、结果与交付文件都会记录在这里。</p>
          <div className="empty-actions">
            <button type="button" className="btn primary" onClick={onGoWorkspace}>
              去选择作业
            </button>
          </div>
        </section>
      ) : (
        <div className="history-grid">
          <section className="history-list" aria-label="生成记录列表">
            {generations.map((generation) => {
              const itemDone = completedCount(generation);
              const itemTotal = generation.questions.length;
              const active = selected?.id === generation.id;
              const itemPercent = itemTotal > 0 ? Math.round((itemDone / itemTotal) * 100) : 0;
              return (
                <button
                  key={generation.id}
                  type="button"
                  className={`history-item${active ? ' active' : ''}`}
                  onClick={() => setSelectedId(generation.id)}
                >
                  <div className="history-item-top">
                    <strong>{generation.assignmentTitle || '未命名作业'}</strong>
                    <span className={`status-pill ${generation.status}`}>
                      {generation.status === 'running' ? <Loader2 size={12} className="spin" /> : null}
                      {statusLabel(generation.status)}
                    </span>
                  </div>
                  <div className="history-item-course">{generation.courseName || '未分类课程'}</div>
                  <div className="history-item-meta">
                    <span>
                      <CheckCircle2 size={12} />
                      {itemDone}/{itemTotal} 题
                    </span>
                    <span>
                      <Clock size={12} />
                      {formatTime(generation.updatedAt)}
                    </span>
                  </div>
                  <div className="mini-progress">
                    <div className={`mini-progress-fill ${generation.status}`} style={{ width: `${itemPercent}%` }} />
                  </div>
                </button>
              );
            })}
          </section>

          {selected ? (
            <section className="history-detail" aria-label="生成详情">
              <div className="history-detail-head">
                <div>
                  <div className="detail-eyebrow">
                    <span>{selected.courseName || '未分类课程'}</span>
                    <span className="sep">/</span>
                    <span>生成于 {formatTime(selected.createdAt)}</span>
                  </div>
                  <h2>{selected.assignmentTitle || '未命名作业'}</h2>
                </div>
                <div className="detail-actions">
                  {selected.status === 'running' ? (
                    <button type="button" className="btn small danger" onClick={() => void onCancelGeneration()}>
                      <XCircle size={14} />
                      取消生成
                    </button>
                  ) : null}
                  {isResumable(selected) ? (
                    <button
                      type="button"
                      className="btn small primary"
                      onClick={() => void onResume(selected.id)}
                      disabled={runningAny || resuming}
                    >
                      {resuming ? <Loader2 size={14} className="spin" /> : <Play size={14} />}
                      {resuming ? '正在继续…' : '继续未完成题目'}
                    </button>
                  ) : null}
                  {selected.outputDir ? (
                    <button type="button" className="btn small ghost" onClick={() => void onOpenPath(selected.outputDir ?? '')}>
                      <FolderOpen size={14} />
                      打开交付文件夹
                    </button>
                  ) : null}
                  {selected.archivePath ? (
                    <button type="button" className="btn small primary" onClick={() => void onOpenPath(selected.archivePath ?? '')}>
                      <FileArchive size={14} />
                      打开压缩包
                    </button>
                  ) : null}
                  <button type="button" className="btn small ghost" onClick={() => void onOpenExternal(selected.assignmentUrl)}>
                    <ExternalLink size={14} />
                    原网页
                  </button>
                </div>
              </div>

              {selected.status === 'running' ? (
                <div className="inline-note info">
                  <Loader2 size={15} className="spin" />
                  <span>正在生成，进度会实时更新。完成后将自动发布答案文件夹、同名压缩包以及所选的讲解文档。</span>
                </div>
              ) : null}
              {selected.pausedReason ? (
                <div className="inline-note warning">
                  <AlertCircle size={15} />
                  <div>
                    <strong>已暂停：</strong>
                    {selected.pausedReason}
                  </div>
                </div>
              ) : null}
              {selected.error ? (
                <div className="inline-note error">
                  <AlertTriangle size={15} />
                  <div>{selected.error}</div>
                </div>
              ) : null}

              <div className="history-overview">
                <div className="overview-progress">
                  <div className="overview-progress-top">
                    <span>整体进度</span>
                    <strong>
                      {done} / {total} 题 · {percent}%
                    </strong>
                  </div>
                  <div className="progress-track">
                    <div className={`progress-fill ${selected.status}`} style={{ width: `${Math.max(percent, selected.status === 'running' ? 4 : 0)}%` }} />
                  </div>
                </div>
                <dl className="meta-grid">
                  <div>
                    <dt>状态</dt>
                    <dd>
                      <span className={`status-pill ${selected.status}`}>
                        {selected.status === 'running' ? <Loader2 size={12} className="spin" /> : null}
                        {statusLabel(selected.status)}
                      </span>
                    </dd>
                  </div>
                  <div>
                    <dt>模型</dt>
                    <dd>{selected.model || '—'}</dd>
                  </div>
                  <div>
                    <dt>交付输出</dt>
                    <dd>{selected.outputDir ? baseName(selected.outputDir) : '尚未发布文件'}</dd>
                  </div>
                  <div>
                    <dt>最后更新</dt>
                    <dd>{formatFullTime(selected.updatedAt)}</dd>
                  </div>
                </dl>
              </div>

              {selected.outputDir ? (
                <div className="output-path-row">
                  <FolderOpen size={14} />
                  <span className="output-path-text" title={selected.outputDir}>
                    {selected.outputDir}
                  </span>
                </div>
              ) : null}

              {selected.archivePath ? (
                <div className="output-path-row">
                  <FileArchive size={14} />
                  <span className="output-path-text" title={selected.archivePath}>
                    {selected.archivePath}
                  </span>
                </div>
              ) : null}

              {selected.notes.length > 0 ? (
                <div className="history-notes">
                  {selected.notes.map((note, index) => (
                    <span key={index}>
                      <AlertCircle size={13} />
                      {note}
                    </span>
                  ))}
                </div>
              ) : null}

              <div className="result-list-head">
                <h3>题目结果</h3>
                <span>点击任意题目展开答案、解析与编译信息</span>
              </div>
              <div className="result-list">
                {selected.questions.map((question) => (
                  <QuestionResult key={question.questionId} question={question} onOpenPath={onOpenPath} />
                ))}
              </div>
            </section>
          ) : null}
        </div>
      )}
    </div>
  );
}
