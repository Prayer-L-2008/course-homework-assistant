import { describe, expect, it, vi } from 'vitest';
import {
  handleMainWindowClosed,
  handleSecondInstance,
  type MainWindowLike
} from '../src/main/lifecycle';

function fakeWindow(overrides: Partial<MainWindowLike> = {}): MainWindowLike {
  return {
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => false),
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    ...overrides
  };
}

describe('handleMainWindowClosed', () => {
  it('quits the app on Windows so hidden site windows cannot keep the process alive', () => {
    const quitApp = vi.fn();
    const destroySiteBrowser = vi.fn();

    handleMainWindowClosed({ platform: 'win32', shuttingDown: false, quitApp, destroySiteBrowser });

    expect(quitApp).toHaveBeenCalledTimes(1);
    expect(destroySiteBrowser).not.toHaveBeenCalled();
  });

  it('does not trigger another quit while shutdown is already in progress', () => {
    const quitApp = vi.fn();
    const destroySiteBrowser = vi.fn();

    handleMainWindowClosed({ platform: 'win32', shuttingDown: true, quitApp, destroySiteBrowser });
    handleMainWindowClosed({ platform: 'darwin', shuttingDown: true, quitApp, destroySiteBrowser });

    expect(quitApp).not.toHaveBeenCalled();
    expect(destroySiteBrowser).not.toHaveBeenCalled();
  });

  it('on macOS tears down hidden browser windows but keeps the app alive', () => {
    const quitApp = vi.fn();
    const destroySiteBrowser = vi.fn();

    handleMainWindowClosed({ platform: 'darwin', shuttingDown: false, quitApp, destroySiteBrowser });

    expect(destroySiteBrowser).toHaveBeenCalledTimes(1);
    expect(quitApp).not.toHaveBeenCalled();
  });
});

describe('handleSecondInstance', () => {
  it('restores, shows and focuses a minimized workbench', () => {
    const mainWindow = fakeWindow({ isMinimized: vi.fn(() => true) });
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow, initialized: true, shuttingDown: false, createMainWindow });

    expect(mainWindow.restore).toHaveBeenCalledTimes(1);
    expect(mainWindow.show).toHaveBeenCalledTimes(1);
    expect(mainWindow.focus).toHaveBeenCalledTimes(1);
    expect(createMainWindow).not.toHaveBeenCalled();
  });

  it('shows and focuses an existing workbench without recreating it', () => {
    const mainWindow = fakeWindow();
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow, initialized: true, shuttingDown: false, createMainWindow });

    expect(mainWindow.restore).not.toHaveBeenCalled();
    expect(mainWindow.show).toHaveBeenCalledTimes(1);
    expect(mainWindow.focus).toHaveBeenCalledTimes(1);
    expect(createMainWindow).not.toHaveBeenCalled();
  });

  it('recreates the workbench when the main window is gone after initialization', () => {
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow: null, initialized: true, shuttingDown: false, createMainWindow });

    expect(createMainWindow).toHaveBeenCalledTimes(1);
  });

  it('recreates the workbench when the old main window was destroyed', () => {
    const mainWindow = fakeWindow({ isDestroyed: vi.fn(() => true) });
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow, initialized: true, shuttingDown: false, createMainWindow });

    expect(mainWindow.show).not.toHaveBeenCalled();
    expect(createMainWindow).toHaveBeenCalledTimes(1);
  });

  it('leaves initial window creation to bootstrap before startup has finished', () => {
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow: null, initialized: false, shuttingDown: false, createMainWindow });

    expect(createMainWindow).not.toHaveBeenCalled();
  });

  it('does not reopen the workbench while the app is already shutting down', () => {
    const createMainWindow = vi.fn();

    handleSecondInstance({ mainWindow: null, initialized: true, shuttingDown: true, createMainWindow });

    expect(createMainWindow).not.toHaveBeenCalled();
  });
});
