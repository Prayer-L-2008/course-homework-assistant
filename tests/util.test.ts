import { describe, expect, it } from 'vitest';
import {
  isLoopbackHost,
  normalizeUrl,
  redactSecrets,
  sanitizeFileName,
  truncate,
  urlKey
} from '../src/main/util';

describe('sanitizeFileName', () => {
  it('replaces Windows-invalid characters and trims trailing dots', () => {
    expect(sanitizeFileName('第一题: A/B? <测试>. ')).toBe('第一题_ A_B_ _测试_');
    expect(sanitizeFileName('   ')).toBe('未命名');
    expect(sanitizeFileName('con')).toBe('_con');
  });

  it('limits the name length', () => {
    expect(sanitizeFileName('长'.repeat(100), 20)).toHaveLength(20);
  });
});

describe('redactSecrets', () => {
  it('removes API keys, bearer tokens and key-value pairs', () => {
    const text = 'failed with sk-1234567890abcdef and Bearer abcdef.ghijkl api_key=mysecret';
    const redacted = redactSecrets(text, ['mysecret']);
    expect(redacted).not.toContain('sk-1234567890abcdef');
    expect(redacted).not.toContain('abcdef.ghijkl');
    expect(redacted).not.toContain('mysecret');
  });
});

describe('URL helpers', () => {
  it('normalizes relative URLs and strips fragments', () => {
    expect(normalizeUrl('../problem?id=1#frag', 'https://cg.hnu.edu.cn/assignment/list')).toBe(
      'https://cg.hnu.edu.cn/problem?id=1'
    );
    expect(normalizeUrl('javascript:void(0)', 'https://cg.hnu.edu.cn/')).toBeNull();
  });

  it('sorts query parameters when building a URL key', () => {
    expect(urlKey('https://CG.HNU.EDU.CN/assignment/?b=2&a=1#x')).toBe(
      'https://cg.hnu.edu.cn/assignment?a=1&b=2'
    );
  });

  it('truncates long text with a marker', () => {
    const result = truncate('a'.repeat(50), 20);
    expect(result.length).toBeLessThanOrEqual(35);
    expect(result).toContain('内容已截断');
  });

  it('identifies loopback hosts', () => {
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('example.com')).toBe(false);
  });
});
