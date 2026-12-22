import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearCompilerCache, compileCheck, locateCompiler } from '../src/main/compiler';

let compiler: Awaited<ReturnType<typeof locateCompiler>>;

beforeAll(async () => {
  clearCompilerCache();
  compiler = await locateCompiler();
});

afterAll(() => {
  clearCompilerCache();
});

describe('locateCompiler', () => {
  it('finds a usable g++ or reports a clear reason', () => {
    if (compiler.available) {
      expect(compiler.path).toBeTruthy();
      expect(compiler.version).toContain('g++');
    } else {
      expect(compiler.error).toContain('g++');
    }
  });
});

describe('compileCheck', () => {
  it('compiles valid C++17 code', async () => {
    if (!compiler.available) return;
    const result = await compileCheck(
      '#include <iostream>\nint main() { int a, b; if (std::cin >> a >> b) std::cout << a + b << std::endl; return 0; }\n',
      compiler
    );
    expect(result.result.status).toBe('passed');
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
  });

  it('reports compiler diagnostics for invalid code', async () => {
    if (!compiler.available) return;
    const result = await compileCheck('int main() { this is not c++; }', compiler);
    expect(result.result.status).toBe('failed');
    expect(result.ok).toBe(false);
    expect(result.result.message).toContain('编译失败');
  });

  it('skips cleanly when no compiler is available', async () => {
    const result = await compileCheck('int main() {}', {
      available: false,
      name: 'g++',
      error: '未找到 g++。'
    });
    expect(result.result.status).toBe('skipped');
    expect(result.result.message).toContain('未找到 g++');
  });
});
