import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ApiError,
  chatCompletion,
  listModels,
  testApiConnection,
  validateBaseUrlFormat
} from '../src/main/ai/client';

let server: Server;
let baseUrl = '';
const bodies: Array<{ url: string; auth: string | undefined; body: Record<string, unknown> | null }> = [];
let forceError: { status: number; body: string } | null = null;

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(text);
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const raw = await readBody(req);
    let body: Record<string, unknown> | null = null;
    try {
      body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    } catch {
      body = null;
    }
    bodies.push({ url: req.url ?? '', auth: req.headers.authorization, body });

    if (req.headers.authorization !== 'Bearer test-key') {
      sendJson(res, 401, { error: { message: 'invalid api key' } });
      return;
    }
    if (forceError) {
      sendJson(res, forceError.status, JSON.parse(forceError.body));
      return;
    }
    if (req.url === '/v1/models' && req.method === 'GET') {
      sendJson(res, 200, { data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] });
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const model = String(body?.model ?? '');
      if (model === 'no-json' && body && body.response_format) {
        sendJson(res, 400, { error: { message: 'response_format json_object is not supported' } });
        return;
      }
      if (model === 'no-temp') {
        const messages = body?.messages as Array<{ role: string }> | undefined;
        if (messages?.[0]?.role === 'system' && String((body?.messages as Array<{ content: string }>)[0].content).includes('connectivity test')) {
          sendJson(res, 200, { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
          return;
        }
      }
      sendJson(res, 200, {
        choices: [
          {
            message: { content: '{"answer":"A","answers":["A"],"code":"","explanation":"ok","warnings":[]}' },
            finish_reason: 'stop'
          }
        ]
      });
      return;
    }
    sendJson(res, 404, { error: { message: 'not found' } });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}/v1`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  bodies.length = 0;
  forceError = null;
});

describe('validateBaseUrlFormat', () => {
  it('requires https except for loopback development hosts', () => {
    expect(() => validateBaseUrlFormat('https://api.deepseek.com/v1')).not.toThrow();
    expect(() => validateBaseUrlFormat('http://localhost:11434/v1')).not.toThrow();
    expect(() => validateBaseUrlFormat('http://127.0.0.1:8000/v1')).not.toThrow();
    expect(() => validateBaseUrlFormat('http://api.example.com/v1')).toThrow('必须使用 HTTPS');
    expect(() => validateBaseUrlFormat('https://user:pass@api.example.com/v1')).toThrow('账号密码');
    expect(() => validateBaseUrlFormat('not a url')).toThrow('格式不正确');
  });
});

describe('OpenAI-compatible client', () => {
  let config: { baseUrl: string; model: string; apiKey: string };
  beforeEach(() => {
    config = { baseUrl, model: 'model-a', apiKey: 'test-key' };
  });

  it('lists models sorted and de-duplicated', async () => {
    const models = await listModels(config);
    expect(models).toEqual(['model-a', 'model-b']);
    expect(bodies[0]).toMatchObject({ url: '/v1/models', auth: 'Bearer test-key' });
  });

  it('surfaces authentication errors without leaking the api key', async () => {
    await expect(listModels({ ...config, apiKey: 'wrong-secret-key' })).rejects.toMatchObject({
      kind: 'auth',
      status: 401
    });
    const invalidKeyError = await listModels({ ...config, apiKey: 'wrong-secret-key' }).catch((error: unknown) => error);
    expect(invalidKeyError).toBeInstanceOf(ApiError);
    expect((invalidKeyError as Error).message).not.toContain('wrong-secret-key');
  });

  it('sends chat requests and extracts JSON text', async () => {
    const result = await chatCompletion({
      config,
      messages: [{ role: 'user', content: 'hello' }],
      responseFormat: 'json_object'
    });
    expect(result.text).toContain('"answer":"A"');
    expect(result.usedJsonMode).toBe(true);
    expect(bodies[0].body).toMatchObject({
      model: 'model-a',
      stream: false,
      response_format: { type: 'json_object' }
    });
  });

  it('retries without response_format when a provider rejects JSON mode', async () => {
    const result = await chatCompletion({
      config: { ...config, model: 'no-json' },
      messages: [{ role: 'user', content: 'hello' }],
      responseFormat: 'json_object'
    });
    expect(result.usedJsonMode).toBe(false);
    expect(result.text).toContain('"answer":"A"');
    expect(bodies).toHaveLength(2);
    expect(bodies[0].body?.response_format).toBeTruthy();
    expect(bodies[1].body?.response_format).toBeUndefined();
  });

  it('validates the connection through /models', async () => {
    const ok = await testApiConnection(config);
    expect(ok.ok).toBe(true);
    expect(ok.latencyMs).toBeGreaterThanOrEqual(0);
    expect(ok.message).toContain('连接成功');
    expect(ok.models).toEqual(['model-a', 'model-b']);
  });

  it('reports a failed connection for an invalid key', async () => {
    const bad = await testApiConnection({ ...config, apiKey: 'wrong-secret-key' });
    expect(bad.ok).toBe(false);
    expect(bad.message).toContain('请检查 API Key');
  });

  it('falls back to a chat request when /models is not implemented', async () => {
    const localServer = createServer(async (req, res) => {
      await readBody(req);
      if (req.url === '/v1/models') {
        sendJson(res, 404, { error: { message: 'models endpoint not supported' } });
        return;
      }
      sendJson(res, 200, { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] });
    });
    await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve));
    const address = localServer.address() as AddressInfo;
    try {
      const result = await testApiConnection({
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        model: 'model-a',
        apiKey: 'test-key'
      });
      expect(result.ok).toBe(true);
      expect(result.message).toContain('对话验证');
    } finally {
      await new Promise<void>((resolve) => localServer.close(() => resolve()));
    }
  });
});
