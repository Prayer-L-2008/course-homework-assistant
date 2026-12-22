import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { CompileResult, CompilerInfo } from '../shared/types';

interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: NodeJS.ErrnoException;
  durationMs: number;
}

function runProcess(command: string, args: string[], options: { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}): Promise<ProcessResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: error as NodeJS.ErrnoException,
        durationMs: Date.now() - started
      });
      return;
    }

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {
        // The process may already be gone.
      }
    }, options.timeoutMs ?? 30000);

    const append = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (target === 'stdout') stdout = (stdout + text).slice(-80000);
      else stderr = (stderr + text).slice(-80000);
    };
    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: null, stdout, stderr, timedOut, spawnError: error as NodeJS.ErrnoException, durationMs: Date.now() - started });
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code, stdout, stderr, timedOut, durationMs: Date.now() - started });
    });
  });
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function compilerEnv(compilerPath: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const dir = dirname(compilerPath);
  if (process.platform === 'win32') {
    const current = env.PATH ?? env.Path ?? '';
    env.PATH = current.toLowerCase().includes(dir.toLowerCase()) ? current : `${dir};${current}`;
  } else {
    env.PATH = `${dir}:${env.PATH ?? ''}`;
  }
  return env;
}

async function probeCompiler(path: string): Promise<CompilerInfo | null> {
  const result = await runProcess(path, ['--version'], { timeoutMs: 8000, env: compilerEnv(path) });
  if (result.spawnError || result.exitCode !== 0) return null;
  const version = (result.stdout || result.stderr).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return { available: true, name: 'g++', path, version: version ?? 'g++' };
}

function commonCompilerPaths(): string[] {
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    const roots = [
      'C:\\msys64\\ucrt64\\bin\\g++.exe',
      'C:\\msys64\\mingw64\\bin\\g++.exe',
      'C:\\msys64\\clang64\\bin\\g++.exe',
      'C:\\msys64\\mingw32\\bin\\g++.exe',
      'C:\\MinGW\\bin\\g++.exe',
      'C:\\mingw64\\bin\\g++.exe',
      'C:\\MinGW64\\bin\\g++.exe',
      'C:\\TDM-GCC-64\\bin\\g++.exe',
      'C:\\w64devkit\\bin\\g++.exe',
      'C:\\Program Files\\CodeBlocks\\MinGW\\bin\\g++.exe',
      'C:\\Program Files (x86)\\CodeBlocks\\MinGW\\bin\\g++.exe',
      'C:\\Program Files\\Dev-Cpp\\MinGW64\\bin\\g++.exe',
      'C:\\Program Files (x86)\\Dev-Cpp\\MinGW64\\bin\\g++.exe',
      'C:\\Program Files\\Dev-Cpp\\MinGW32\\bin\\g++.exe',
      'C:\\Program Files (x86)\\Dev-Cpp\\MinGW32\\bin\\g++.exe',
      'C:\\Program Files\\LLVM\\bin\\clang++.exe',
      'C:\\Program Files (x86)\\Microsoft Visual Studio\\2022\\BuildTools\\VC\\Tools\\Llvm\\x64\\bin\\clang++.exe'
    ];
    candidates.push(...roots);
    const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
    const localAppData = process.env.LOCALAPPDATA ?? '';
    if (localAppData) {
      candidates.push(join(localAppData, 'Programs', 'mingw64', 'bin', 'g++.exe'));
      candidates.push(join(localAppData, 'Microsoft', 'WinGet', 'Links', 'g++.exe'));
    }
    candidates.push(join(programFiles, 'LLVM', 'bin', 'clang++.exe'));
  } else {
    candidates.push('/usr/bin/g++', '/usr/local/bin/g++', '/opt/homebrew/bin/g++');
  }
  return candidates;
}

let cachedCompiler: CompilerInfo | null = null;

export function clearCompilerCache(): void {
  cachedCompiler = null;
}

export async function locateCompiler(options: { refresh?: boolean; preferredPath?: string } = {}): Promise<CompilerInfo> {
  if (cachedCompiler && !options.refresh && !options.preferredPath) return cachedCompiler;
  const tried: string[] = [];

  const tryPath = async (path: string): Promise<CompilerInfo | null> => {
    tried.push(path);
    if (path.includes('/') || path.includes('\\')) {
      if (!(await exists(path))) return null;
    }
    return probeCompiler(path);
  };

  const preferred = options.preferredPath?.trim();
  if (preferred) {
    const found = await tryPath(preferred);
    if (found) {
      cachedCompiler = found;
      return found;
    }
  }

  const envPath = process.env.CG_GPP_PATH?.trim();
  if (envPath) {
    const found = await tryPath(envPath);
    if (found) {
      cachedCompiler = found;
      return found;
    }
  }

  for (const name of ['g++', 'g++.exe']) {
    const found = await tryPath(name);
    if (found) {
      cachedCompiler = found;
      return found;
    }
  }

  for (const candidate of commonCompilerPaths()) {
    if (tried.includes(candidate)) continue;
    const found = await tryPath(candidate);
    if (found) {
      cachedCompiler = found;
      return found;
    }
  }

  const info: CompilerInfo = {
    available: false,
    name: 'g++',
    error: preferred
      ? `指定的编译器不可用：${preferred}；也未在 PATH 或常见目录找到 g++。请检查路径或重新安装 MinGW-w64。`
      : '未找到 g++。编程题答案仍会生成，但不会进行编译检查。可安装 MinGW-w64 并将 bin 目录加入 PATH。'
  };
  if (!options.preferredPath) cachedCompiler = info;
  return info;
}

export interface CompileCheckResult {
  result: CompileResult;
  exitCode?: number | null;
  durationMs: number;
  ok: boolean;
}

function cleanDiagnostics(text: string, tempDir: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !line.includes('Leaving directory') && !/^In file included from/.test(line.trim()))
    .map((line) => line.replaceAll(tempDir, '<工作目录>').replaceAll(tempDir.replaceAll('/', '\\'), '<工作目录>').replaceAll(tempDir.replaceAll('\\', '/'), '<工作目录>'))
    .join('\n')
    .trim();
}

export async function compileCheck(
  source: string,
  compiler: CompilerInfo,
  options: { timeoutMs?: number } = {}
): Promise<CompileCheckResult> {
  if (!compiler.available || !compiler.path) {
    return {
      result: { status: 'skipped', message: compiler.error ?? '未找到可用的 g++，已跳过编译检查' },
      durationMs: 0,
      ok: false
    };
  }
  const timeoutMs = options.timeoutMs ?? 30000;
  const tempDir = await mkdtemp(join(tmpdir(), 'cg-homework-'));
  const sourceFile = join(tempDir, 'main.cpp');
  const exeFile = join(tempDir, process.platform === 'win32' ? 'main.exe' : 'main');
  try {
    await mkdir(tempDir, { recursive: true });
    await writeFile(sourceFile, source, 'utf8');
    const run = await runProcess(compiler.path, ['-std=c++17', '-O2', '-pipe', '-o', exeFile, sourceFile], {
      cwd: tempDir,
      timeoutMs,
      env: compilerEnv(compiler.path)
    });
    if (run.spawnError) {
      return {
        result: { status: 'skipped', message: `无法启动编译器：${run.spawnError.message}` },
        durationMs: run.durationMs,
        ok: false
      };
    }
    if (run.timedOut) {
      return {
        result: { status: 'failed', message: `编译超时（${Math.round(timeoutMs / 1000)} 秒），可能存在死循环或编译器无响应` },
        exitCode: run.exitCode,
        durationMs: run.durationMs,
        ok: false
      };
    }
    if (run.exitCode === 0) {
      return {
        result: { status: 'passed', message: `g++ 编译通过（${run.durationMs} ms）` },
        exitCode: 0,
        durationMs: run.durationMs,
        ok: true
      };
    }
    const raw = [run.stderr, run.stdout].filter((part) => part.trim()).join('\n');
    const cleaned = cleanDiagnostics(redactDiagnostics(raw), tempDir);
    return {
      result: {
        status: 'failed',
        message: `编译失败（g++ 退出码 ${run.exitCode ?? '未知'}）\n${cleaned.slice(-6000) || '编译器未输出诊断信息'}`
      },
      exitCode: run.exitCode,
      durationMs: run.durationMs,
      ok: false
    };
  } catch (error) {
    return {
      result: { status: 'failed', message: `编译检查过程出错：${error instanceof Error ? error.message : String(error)}` },
      durationMs: 0,
      ok: false
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => undefined);
  }
}

function redactDiagnostics(text: string): string {
  return text.replace(/(?:api[_-]?key|authorization|bearer)\s*[:=]?\s*\S+/gi, '[已隐藏]');
}
