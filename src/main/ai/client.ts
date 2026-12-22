import type { ApiTestResult } from '../../shared/types';
import { errorMessage, isLoopbackHost, isAbortError, redactSecrets, sleep } from '../util';

export interface TextPart {
  type: 'text';
  text: string;
}

export interface ImagePart {
  type: 'image_url';
  image_url: { url: string };
}

export type ChatContent = string | Array<TextPart | ImagePart>;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: ChatContent;
}

export type ApiErrorKind = 'auth' | 'rate-limit' | 'server' | 'network' | 'timeout' | 'bad-request' | 'cancelled' | 'unknown';

export class ApiError extends Error {
  constructor(
    message: string,
    readonly kind: ApiErrorKind,
    readonly status?: number,
    readonly retryAfterMs?: number
  ) {
    super(message);
    this.name = 'ApiError';
  }

  get isAuth(): boolean {
    return this.kind === 'auth';
  }

  get retryable(): boolean {
    return ['rate-limit', 'server', 'network', 'timeout'].includes(this.kind);
  }
}

export interface ApiEndpointConfig {
  baseUrl: string;
  model: string;
}

export interface ModelInfo {
  id: string;
}

export function validateBaseUrlFormat(baseUrl: string): void {
  const value = baseUrl.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error('API Base URL 格式不正确，应类似 https://api.deepseek.com/v1');
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new Error('API Base URL 必须使用 HTTPS（本机 localhost 调试可使用 HTTP）');
  }
  if (url.username || url.password) throw new Error('请不要在 URL 中填写账号密码');
}

function trimBase(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

export function chatEndpoint(baseUrl: string): string {
  const base = trimBase(baseUrl);
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export function modelsEndpoint(baseUrl: string): string {
  let base = trimBase(baseUrl).replace(/\/chat\/completions$/i, '');
  if (!/\/v\d+(?:\.\d+)?$/i.test(base) && !/\/compatible-mode\/v\d+$/i.test(base)) {
    // Some providers expose /models at the same root even without /v1; try the direct root first.
  }
  return `${base}/models`;
}

function parseErrorBody(raw: string, apiKey: string): string {
  const text = raw.trim();
  if (!text) return '';
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
    const message =
      typeof parsed.error === 'string'
        ? parsed.error
        : parsed.error?.message ?? parsed.message ?? parsed.detail ?? text;
    return redactSecrets(String(message), [apiKey]).slice(0, 500);
  } catch {
    return redactSecrets(text, [apiKey]).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  }
}

function retryAfterMs(response: Response): number | undefined {
  const raw = response.headers.get('retry-after');
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(raw);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function classifyStatus(status: number, body: string): ApiErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'server';
  if (status >= 400) return 'bad-request';
  return 'unknown';
}

interface FetchOptions {
  apiKey: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

async function fetchWithTimeout(url: string, init: RequestInit, options: FetchOptions): Promise<Response> {
  const timeout = AbortSignal.timeout(options.timeoutMs ?? 180000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  try {
    return await fetch(url, { ...init, signal });
  } catch (error) {
    if (options.signal?.aborted) throw Object.assign(new Error('操作已取消'), { name: 'AbortError' });
    if (isAbortError(error)) throw Object.assign(new Error('操作已取消'), { name: 'AbortError' });
    if (timeout.aborted) {
      throw new ApiError(`模型请求超时（${Math.round((options.timeoutMs ?? 180000) / 1000)} 秒）`, 'timeout');
    }
    const message = redactSecrets(errorMessage(error), [options.apiKey]);
    throw new ApiError(`无法连接模型服务：${message}`, 'network');
  }
}

export async function listModels(
  config: ApiEndpointConfig & { apiKey: string },
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<string[]> {
  validateBaseUrlFormat(config.baseUrl);
  const key = config.apiKey.trim();
  if (!key) throw new ApiError('请先填写并保存 API Key', 'auth');
  const url = modelsEndpoint(config.baseUrl);
  const response = await fetchWithTimeout(
    url,
    { method: 'GET', headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } },
    { apiKey: key, signal: options.signal, timeoutMs: options.timeoutMs ?? 30000 }
  );
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const detail = parseErrorBody(text, key);
    const kind = classifyStatus(response.status, detail);
    throw new ApiError(`获取模型列表失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`, kind, response.status, retryAfterMs(response));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError('模型列表响应不是有效 JSON', 'unknown');
  }
  const container = parsed as { data?: unknown; models?: unknown };
  const rawList = Array.isArray(container.data) ? container.data : Array.isArray(container.models) ? container.models : [];
  const ids: string[] = [];
  for (const item of rawList) {
    if (typeof item === 'string') ids.push(item);
    else if (item && typeof item === 'object') {
      const record = item as { id?: unknown; name?: unknown; model?: unknown };
      const id = record.id ?? record.name ?? record.model;
      if (typeof id === 'string') ids.push(id);
    }
  }
  return [...new Set(ids.map((id) => id.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export interface ChatRequestOptions {
  config: ApiEndpointConfig & { apiKey: string };
  messages: ChatMessage[];
  responseFormat?: 'json_object';
  temperature?: number;
  signal?: AbortSignal;
  timeoutMs?: number;
  maxTokens?: number;
}

export interface ChatResult {
  text: string;
  finishReason?: string;
  usedJsonMode: boolean;
}

function extractContent(message: unknown): string {
  if (!message || typeof message !== 'object') return '';
  const record = message as { content?: unknown; reasoning_content?: unknown };
  if (typeof record.content === 'string') return record.content;
  if (Array.isArray(record.content)) {
    return record.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as { text?: unknown; content?: unknown };
          if (typeof p.text === 'string') return p.text;
          if (typeof p.content === 'string') return p.content;
        }
        return '';
      })
      .join('');
  }
  if (typeof record.reasoning_content === 'string') return record.reasoning_content;
  return '';
}

async function requestChat(
  options: ChatRequestOptions,
  flags: { jsonMode: boolean; sendTemperature: boolean }
): Promise<{ response: Response; text: string; flags: { jsonMode: boolean; sendTemperature: boolean } }> {
  const { config, messages, signal } = options;
  const key = config.apiKey.trim();
  if (!key) throw new ApiError('请先填写并保存 API Key', 'auth');
  if (!config.model.trim()) throw new ApiError('请先选择或填写模型名称', 'bad-request');
  validateBaseUrlFormat(config.baseUrl);
  const body: Record<string, unknown> = {
    model: config.model.trim(),
    messages,
    stream: false
  };
  if (flags.sendTemperature) body.temperature = options.temperature ?? 0.2;
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (flags.jsonMode) body.response_format = { type: 'json_object' };
  const response = await fetchWithTimeout(
    chatEndpoint(config.baseUrl),
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify(body)
    },
    { apiKey: key, signal, timeoutMs: options.timeoutMs ?? 180000 }
  );
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    const detail = parseErrorBody(text, key);
    const lower = detail.toLowerCase();
    // Some OpenAI-compatible providers reject response_format or temperature even though they accept chat.
    if (flags.jsonMode && response.status === 400 && /response_format|json_object|json mode|json mode is not supported/.test(lower)) {
      return requestChat(options, { ...flags, jsonMode: false });
    }
    if (flags.sendTemperature && response.status === 400 && /temperature/.test(lower)) {
      return requestChat(options, { ...flags, sendTemperature: false });
    }
    const kind = classifyStatus(response.status, detail);
    const prefix =
      kind === 'auth'
        ? 'API Key 无效或无权访问该模型'
        : kind === 'rate-limit'
          ? '模型服务限流或额度不足'
          : kind === 'server'
            ? '模型服务暂时不可用'
            : '模型请求被拒绝';
    throw new ApiError(`${prefix}（HTTP ${response.status}）${detail ? `：${detail}` : ''}`, kind, response.status, retryAfterMs(response));
  }
  return { response, text, flags };
}

export async function chatCompletion(options: ChatRequestOptions): Promise<ChatResult> {
  const wantsJson = options.responseFormat === 'json_object';
  let current: { response: Response; text: string; flags: { jsonMode: boolean; sendTemperature: boolean } };
  try {
    current = await requestChat(options, { jsonMode: wantsJson, sendTemperature: true });
  } catch (error) {
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(current.text);
  } catch {
    throw new ApiError('模型服务返回了无法解析的响应', 'server');
  }
  const payload = parsed as {
    choices?: Array<{ message?: unknown; finish_reason?: string }>;
    error?: { message?: string } | string;
  };
  if (payload.error) {
    const detail = typeof payload.error === 'string' ? payload.error : payload.error.message ?? '未知错误';
    throw new ApiError(redactSecrets(detail, [options.config.apiKey]).slice(0, 500), 'server');
  }
  const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined;
  if (!choice) throw new ApiError('模型响应中没有 choices 字段', 'server');
  const text = extractContent(choice.message).trim();
  if (!text) throw new ApiError('模型返回了空内容', 'server');
  return { text, finishReason: choice.finish_reason, usedJsonMode: current.flags.jsonMode };
}

export async function chatWithRetries(options: ChatRequestOptions): Promise<ChatResult> {
  const maxAttempts = 3;
  let lastError: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      return await chatCompletion(options);
    } catch (error) {
      lastError = error;
      if (isAbortError(error)) throw error;
      if (!(error instanceof ApiError) || !error.retryable) throw error;
      if (attempt >= maxAttempts - 1) break;
      const backoff = error.retryAfterMs !== undefined ? Math.min(error.retryAfterMs, 10000) : 1000 * 2 ** attempt + Math.floor(Math.random() * 250);
      await sleep(backoff, options.signal);
    }
  }
  throw lastError;
}

export async function testApiConnection(
  config: ApiEndpointConfig & { apiKey: string },
  options: { signal?: AbortSignal } = {}
): Promise<ApiTestResult> {
  const started = Date.now();
  const key = config.apiKey.trim();
  if (!key) return { ok: false, message: '请先填写并保存 API Key' };
  if (!config.model.trim()) return { ok: false, message: '请先选择或填写模型名称' };
  try {
    validateBaseUrlFormat(config.baseUrl);
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }

  try {
    const models = await listModels(config, { signal: options.signal, timeoutMs: 30000 });
    const latencyMs = Date.now() - started;
    const hasModel = models.length === 0 || models.includes(config.model.trim());
    return {
      ok: true,
      latencyMs,
      models,
      message: hasModel
        ? `连接成功，服务可用，耗时 ${latencyMs} ms`
        : `渠道连接成功（耗时 ${latencyMs} ms），但模型列表中没有 ${config.model}，仍可尝试生成，请确认模型名称。`
    };
  } catch (error) {
    if (isAbortError(error)) throw error;
    if (error instanceof ApiError && error.isAuth) {
      return { ok: false, message: `${error.message}（请检查 API Key）` };
    }
    // A number of compatible providers do not implement GET /models; fall back to a tiny chat request.
    if (error instanceof ApiError && error.status && [400, 404, 405, 501].includes(error.status)) {
      try {
        const result = await chatWithRetries({
          config,
          messages: [
            { role: 'system', content: 'You are a connectivity test. Reply with the single word OK.' },
            { role: 'user', content: 'Reply OK.' }
          ],
          temperature: 0,
          maxTokens: 16,
          signal: options.signal,
          timeoutMs: 60000
        });
        const latencyMs = Date.now() - started;
        return {
          ok: true,
          latencyMs,
          message: `连接成功（该服务不提供模型列表接口，已通过对话验证），耗时 ${latencyMs} ms，模型回复：${result.text.slice(0, 40)}`
        };
      } catch (chatError) {
        if (isAbortError(chatError)) throw chatError;
        return { ok: false, message: `连接失败：${redactSecrets(errorMessage(chatError), [key])}` };
      }
    }
    return { ok: false, message: `连接失败：${redactSecrets(errorMessage(error), [key])}` };
  }
}
