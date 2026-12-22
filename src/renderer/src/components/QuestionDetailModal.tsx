import {
  AlertTriangle,
  ExternalLink,
  FileCode,
  FileText,
  Image as ImageIcon,
  Loader2,
  Paperclip,
  X
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import type { Question, QuestionImage } from '../../../shared/types';
import { deliveryLabel, questionTypeLabel, type ToastKind } from '../lib';

export interface QuestionDetailModalProps {
  question: Question;
  index: number;
  onClose: () => void;
  onOpenExternal: (url: string) => Promise<void>;
  notify: (kind: ToastKind, message: string) => void;
}

function isHttpUrl(value: string | undefined): value is string {
  return Boolean(value && /^https?:\/\//i.test(value));
}

function formatBytes(size: number | undefined): string {
  if (!size || size <= 0) return '';
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}

function DetailImage({
  image,
  index,
  title,
  onOpenExternal
}: {
  image: QuestionImage;
  index: number;
  title: string;
  onOpenExternal: (url: string) => Promise<void>;
}): JSX.Element {
  const [src, setSrc] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(image.localPath));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setSrc(null);
    setFailed(false);
    if (!image.localPath) {
      setLoading(false);
      return undefined;
    }
    setLoading(true);
    void window.courseApp.library
      .readImage(image.localPath)
      .then((dataUrl) => {
        if (!alive) return;
        if (dataUrl) setSrc(dataUrl);
        else setFailed(true);
      })
      .catch(() => {
        if (alive) setFailed(true);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [image.localPath]);

  return (
    <figure className="detail-image">
      {loading ? (
        <div className="detail-image-placeholder">
          <Loader2 size={18} className="spin" />
          正在加载图片…
        </div>
      ) : src ? (
        <img src={src} alt={image.alt || `${title} 的图片 ${index + 1}`} />
      ) : (
        <div className="detail-image-placeholder missing">
          <ImageIcon size={20} />
          <span>{failed || image.localPath ? '图片文件无法读取' : '图片未下载到本地'}</span>
          {isHttpUrl(image.url) ? (
            <button type="button" className="btn tiny ghost" onClick={() => void onOpenExternal(image.url)}>
              <ExternalLink size={12} />
              打开图片链接
            </button>
          ) : null}
        </div>
      )}
      {image.alt || image.note ? (
        <figcaption>
          {image.alt || `图片 ${index + 1}`}
          {image.note ? ` · ${image.note}` : ''}
        </figcaption>
      ) : null}
    </figure>
  );
}

export function QuestionDetailModal(props: QuestionDetailModalProps): JSX.Element {
  const { question, index, onClose, onOpenExternal, notify } = props;
  const [openingAttachment, setOpeningAttachment] = useState<string | null>(null);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const openLocalAttachment = async (key: string, localPath: string): Promise<void> => {
    setOpeningAttachment(key);
    try {
      await window.courseApp.library.openAttachment(localPath);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setOpeningAttachment(null);
    }
  };

  const title = question.title || `第 ${index + 1} 题`;

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="question-modal" role="dialog" aria-modal="true" aria-label={`题目详情：${title}`}>
        <header className="question-modal-head">
          <div className="question-modal-heading">
            <span className="q-number">{question.number || index + 1}</span>
            <div>
              <div className="detail-eyebrow">
                <span>题目详情</span>
                <span className="sep">/</span>
                <span>{questionTypeLabel(question.type)}</span>
                <span className="sep">/</span>
                <span>{deliveryLabel(question.delivery)}</span>
              </div>
              <h2>{title}</h2>
            </div>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="关闭题目详情" autoFocus>
            <X size={18} />
          </button>
        </header>

        <div className="question-modal-body">
          <div className="modal-meta-row">
            <span className={`type-pill ${question.type === 'single-choice' || question.type === 'multiple-choice' || question.type === 'true-false' ? 'choice' : question.type === 'fill-blank' || question.type === 'code-fill' || question.type === 'code-fix' ? 'blank' : question.type === 'programming' ? 'code' : 'text'}`}>
              {questionTypeLabel(question.type)}
            </span>
            <span className="meta-pill">交付为 {deliveryLabel(question.delivery)}</span>
            {question.blankCount > 0 ? <span className="meta-pill">{question.blankCount} 个空</span> : null}
            {question.category ? <span className="meta-pill">{question.category}</span> : null}
            {question.requiredLanguage ? <span className="meta-pill">语言：{question.requiredLanguage}</span> : null}
            {question.codeTemplate ? (
              <span className="meta-pill">
                <FileCode size={12} />
                含代码模板
              </span>
            ) : null}
          </div>

          {question.warnings.length > 0 ? (
            <div className="inline-note warning">
              <AlertTriangle size={15} />
              <div>
                {question.warnings.map((warning, warningIndex) => (
                  <div key={warningIndex}>{warning}</div>
                ))}
              </div>
            </div>
          ) : null}

          <section className="modal-section">
            <h3>
              <FileText size={15} />
              题目内容
            </h3>
            {question.contentText.trim() ? (
              <pre className="detail-text">{question.contentText}</pre>
            ) : (
              <p className="detail-muted">网页中没有提取到文字题干，请查看下方图片、附件或原网页。</p>
            )}
          </section>

          {question.options.length > 0 ? (
            <section className="modal-section">
              <h3>选项</h3>
              <ol className="detail-options">
                {question.options.map((option) => (
                  <li key={option.key || option.text}>
                    <span className="option-key">{option.key || '·'}</span>
                    <span>{option.text}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}

          {question.codeTemplate ? (
            <section className="modal-section">
              <h3>
                <FileCode size={15} />
                代码模板
              </h3>
              <pre className="detail-code">{question.codeTemplate}</pre>
            </section>
          ) : null}

          {question.images.length > 0 ? (
            <section className="modal-section">
              <h3>
                <ImageIcon size={15} />
                题目图片（{question.images.length}）
              </h3>
              <div className="detail-image-grid">
                {question.images.map((image, imageIndex) => (
                  <DetailImage
                    key={`${image.url}-${imageIndex}`}
                    image={image}
                    index={imageIndex}
                    title={title}
                    onOpenExternal={onOpenExternal}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {question.attachments.length > 0 ? (
            <section className="modal-section">
              <h3>
                <Paperclip size={15} />
                附件（{question.attachments.length}）
              </h3>
              <div className="detail-attachments">
                {question.attachments.map((attachment, attachmentIndex) => {
                  const key = `${attachment.id}-${attachmentIndex}`;
                  const canOpenLocal = Boolean(attachment.localPath);
                  const canOpenRemote = !canOpenLocal && isHttpUrl(attachment.url);
                  return (
                    <div key={key} className="detail-attachment">
                      <div className="detail-attachment-main">
                        <span className="attachment-icon">
                          <Paperclip size={15} />
                        </span>
                        <div>
                          <strong>{attachment.name || `附件 ${attachmentIndex + 1}`}</strong>
                          <span className="attachment-meta">
                            {attachment.kind.toUpperCase()}
                            {attachment.size ? ` · ${formatBytes(attachment.size)}` : ''}
                            {attachment.extractedText ? ' · 已提取文字' : ''}
                          </span>
                          {attachment.note ? <p className="attachment-note">{attachment.note}</p> : null}
                        </div>
                      </div>
                      <div className="detail-attachment-actions">
                        {canOpenLocal ? (
                          <button
                            type="button"
                            className="btn tiny ghost"
                            disabled={openingAttachment === key}
                            onClick={() => void openLocalAttachment(key, attachment.localPath as string)}
                          >
                            {openingAttachment === key ? <Loader2 size={12} className="spin" /> : <Paperclip size={12} />}
                            打开附件
                          </button>
                        ) : canOpenRemote ? (
                          <button
                            type="button"
                            className="btn tiny ghost"
                            onClick={() => void onOpenExternal(attachment.url)}
                          >
                            <ExternalLink size={12} />
                            打开链接
                          </button>
                        ) : null}
                      </div>
                      {attachment.extractedText ? (
                        <details className="attachment-text">
                          <summary>查看提取的文字</summary>
                          <pre>{attachment.extractedText}</pre>
                        </details>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ) : null}
        </div>

        <footer className="question-modal-foot">
          <span className="detail-source">来自课程平台的原题页面</span>
          <div className="question-modal-actions">
            {isHttpUrl(question.sourceUrl) ? (
              <button type="button" className="btn small ghost" onClick={() => void onOpenExternal(question.sourceUrl)}>
                <ExternalLink size={14} />
                打开原网页
              </button>
            ) : null}
            <button type="button" className="btn small primary" onClick={onClose}>
              关闭
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
