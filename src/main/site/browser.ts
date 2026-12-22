import { BrowserWindow, app, session, shell, type Session } from 'electron';
import { isAbortError, sleep } from '../util';
import { ASSIGNMENT_INDEX_URL, LOGIN_URL, SITE_ORIGIN, SITE_PARTITION, isAllowedSiteUrl } from './constants';

export { ASSIGNMENT_INDEX_URL, LOGIN_URL, SITE_ORIGIN, SITE_PARTITION, isAllowedSiteUrl } from './constants';

export interface LoadedPage {
  requestedUrl: string;
  finalUrl: string;
  title: string;
  html: string;
  frames: Array<{ url: string; html: string }>;
}

export interface LoadPageOptions {
  timeoutMs?: number;
  settleMs?: number;
  signal?: AbortSignal;
}

export class SiteBrowser {
  private scraperWindow: BrowserWindow | null = null;
  private loginWindow: BrowserWindow | null = null;
  private sessionConfigured = false;
  private loadChain: Promise<void> = Promise.resolve();
  private readonly onLoginWindowClosed?: () => void;
  private readonly onLoginWindowNavigated?: (url: string) => void;

  constructor(callbacks: {
    onLoginWindowClosed?: () => void;
    onLoginWindowNavigated?: (url: string) => void;
  } = {}) {
    this.onLoginWindowClosed = callbacks.onLoginWindowClosed;
    this.onLoginWindowNavigated = callbacks.onLoginWindowNavigated;
  }

  getSession(): Session {
    const ses = session.fromPartition(SITE_PARTITION);
    if (!this.sessionConfigured) {
      this.sessionConfigured = true;
      const chromeVersion = process.versions.chrome ?? '130.0.0.0';
      ses.setUserAgent(
        `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`
      );
      ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
      ses.setPermissionCheckHandler(() => false);
      ses.on('will-download', (event) => {
        event.preventDefault();
      });
    }
    return ses;
  }

  private secureWebPreferences(): Electron.WebPreferences {
    return {
      partition: SITE_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      webviewTag: false,
      webSecurity: true,
      javascript: true,
      images: true,
      spellcheck: false,
      backgroundThrottling: false,
      devTools: !app.isPackaged || process.env.CG_ENABLE_DEVTOOLS === '1'
    };
  }

  private attachNavigationGuard(win: BrowserWindow, allowInternalPopupInSameWindow: boolean): void {
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (isAllowedSiteUrl(url) && allowInternalPopupInSameWindow) {
        void win.loadURL(url).catch(() => undefined);
      } else if (/^https?:\/\//i.test(url) && !isAllowedSiteUrl(url)) {
        void shell.openExternal(url).catch(() => undefined);
      }
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', (event, url) => {
      if (isAllowedSiteUrl(url)) return;
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => undefined);
    });
  }

  private ensureScraperWindow(): BrowserWindow {
    if (this.scraperWindow && !this.scraperWindow.isDestroyed()) return this.scraperWindow;
    this.getSession();
    const win = new BrowserWindow({
      show: false,
      width: 1180,
      height: 860,
      webPreferences: this.secureWebPreferences()
    });
    this.attachNavigationGuard(win, false);
    win.webContents.setAudioMuted(true);
    win.on('closed', () => {
      if (this.scraperWindow === win) this.scraperWindow = null;
    });
    this.scraperWindow = win;
    return win;
  }

  getLoginWindow(): BrowserWindow | null {
    return this.loginWindow && !this.loginWindow.isDestroyed() ? this.loginWindow : null;
  }

  async openLoginWindow(): Promise<BrowserWindow> {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      if (this.loginWindow.isMinimized()) this.loginWindow.restore();
      this.loginWindow.show();
      this.loginWindow.focus();
      return this.loginWindow;
    }
    this.getSession();
    const win = new BrowserWindow({
      show: true,
      width: 1120,
      height: 860,
      minWidth: 860,
      minHeight: 640,
      title: '登录课程平台',
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: this.secureWebPreferences()
    });
    this.attachNavigationGuard(win, true);
    win.webContents.on('did-navigate', (_event, url) => this.onLoginWindowNavigated?.(url));
    win.webContents.on('did-navigate-in-page', (_event, url) => this.onLoginWindowNavigated?.(url));
    win.webContents.on('did-finish-load', () => {
      const url = win.webContents.getURL();
      this.onLoginWindowNavigated?.(url);
    });
    win.webContents.on('page-title-updated', (event, title) => {
      event.preventDefault();
      if (title && title.length <= 40) win.setTitle(`登录课程平台 - ${title}`);
    });
    win.on('closed', () => {
      if (this.loginWindow === win) this.loginWindow = null;
      this.onLoginWindowClosed?.();
    });
    this.loginWindow = win;
    await win.loadURL(LOGIN_URL).catch(() => undefined);
    return win;
  }

  closeLoginWindow(): void {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.close();
    }
  }

  async loadPage(url: string, options: LoadPageOptions = {}): Promise<LoadedPage> {
    const task = this.loadChain.then(() => this.performLoad(url, options));
    this.loadChain = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  }

  private async performLoad(url: string, options: LoadPageOptions = {}): Promise<LoadedPage> {
    if (!isAllowedSiteUrl(url)) throw new Error('只允许访问湖南大学课程平台（https://*.hnu.edu.cn）');
    const win = this.ensureScraperWindow();
    const timeoutMs = options.timeoutMs ?? 35000;
    const settleMs = options.settleMs ?? 450;

    // Serialize loads on the single hidden window; callers await each load.
    let cancelLoad: (() => void) | null = null;
    const onAbort = () => {
      cancelLoad?.();
    };
    options.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        let timer: NodeJS.Timeout | null = null;
        const cleanup = () => {
          if (timer) clearTimeout(timer);
          win.webContents.removeListener('did-finish-load', onFinish);
          win.webContents.removeListener('did-fail-load', onFail);
          cancelLoad = null;
        };
        const finishError = (error: unknown) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        };
        const onFinish = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const onFail = (
          _event: Electron.Event,
          errorCode: number,
          errorDescription: string,
          _validatedUrl: string,
          isMainFrame: boolean
        ) => {
          if (!isMainFrame) return;
          if (errorCode === -3) return; // aborted navigation, usually superseded by a redirect
          finishError(new Error(`页面加载失败（${errorCode}）：${errorDescription}`));
        };
        cancelLoad = () => finishError(Object.assign(new Error('同步已取消'), { name: 'AbortError' }));
        timer = setTimeout(() => finishError(new Error('页面加载超时')), timeoutMs);
        win.webContents.once('did-finish-load', onFinish);
        win.webContents.on('did-fail-load', onFail);
        if (options.signal?.aborted) {
          finishError(Object.assign(new Error('同步已取消'), { name: 'AbortError' }));
          return;
        }
        win.loadURL(url).catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          if (message.includes('ERR_ABORTED') || message.includes('(-3)')) return;
          finishError(error);
        });
      });

      await sleep(settleMs, options.signal);
      return await this.captureCurrentPage(url);
    } catch (error) {
      if (isAbortError(error) || (error instanceof Error && error.message === '同步已取消')) {
        throw Object.assign(new Error('同步已取消'), { name: 'AbortError' });
      }
      throw error;
    } finally {
      options.signal?.removeEventListener('abort', onAbort);
    }
  }

  async captureCurrentPage(requestedUrl?: string): Promise<LoadedPage> {
    const win = this.scraperWindow ?? this.loginWindow;
    if (!win || win.isDestroyed()) throw new Error('尚未打开课程平台页面');
    return this.captureWindowPage(win, requestedUrl);
  }

  /** Capture the page the user is currently viewing in the visible platform window. */
  async captureVisiblePage(requestedUrl?: string): Promise<LoadedPage> {
    const win = this.loginWindow;
    if (!win || win.isDestroyed()) throw new Error('请先点击“打开课程平台”，并在平台页面中打开要导入的作业');
    return this.captureWindowPage(win, requestedUrl);
  }

  private async captureWindowPage(win: BrowserWindow, requestedUrl?: string): Promise<LoadedPage> {
    const wc = win.webContents;
    const finalUrl = wc.getURL();
    if (!finalUrl || finalUrl === 'about:blank') throw new Error('页面尚未加载');
    const script = `(() => {
      try {
        return document.documentElement ? document.documentElement.outerHTML : '';
      } catch (error) {
        return '';
      }
    })()`;
    const html = await wc.executeJavaScript(script, true).catch(() => '');
    let title = '';
    try {
      title = await wc.executeJavaScript('document.title || ""', true);
    } catch {
      title = '';
    }
    const frames: Array<{ url: string; html: string }> = [];
    try {
      const childFrames = wc.mainFrame.frames;
      for (const frame of childFrames) {
        if (frame.isDestroyed()) continue;
        try {
          const frameHtml = await frame.executeJavaScript(script, true);
          if (typeof frameHtml === 'string' && frameHtml.trim()) frames.push({ url: frame.url, html: frameHtml });
        } catch {
          // cross-origin or already detached frame; main frame content is still usable
        }
      }
    } catch {
      // older Electron or detached frame tree
    }
    return {
      requestedUrl: requestedUrl ?? finalUrl,
      finalUrl,
      title: typeof title === 'string' ? title : '',
      html: typeof html === 'string' ? html : '',
      frames
    };
  }

  async bringToFront(): Promise<void> {
    const win = this.ensureScraperWindow();
    win.show();
    win.focus();
  }

  hideScraperWindow(): void {
    if (this.scraperWindow && !this.scraperWindow.isDestroyed()) this.scraperWindow.hide();
  }

  async clearSiteData(): Promise<void> {
    this.closeLoginWindow();
    if (this.scraperWindow && !this.scraperWindow.isDestroyed()) {
      this.scraperWindow.destroy();
      this.scraperWindow = null;
    }
    const ses = session.fromPartition(SITE_PARTITION);
    await ses.clearStorageData().catch(() => undefined);
    await ses.clearCache().catch(() => undefined);
    await ses.clearAuthCache().catch(() => undefined);
  }

  destroy(): void {
    this.closeLoginWindow();
    if (this.scraperWindow && !this.scraperWindow.isDestroyed()) this.scraperWindow.destroy();
    this.scraperWindow = null;
  }
}
