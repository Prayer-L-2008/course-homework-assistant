export interface MainWindowClosedContext {
  platform: NodeJS.Platform;
  shuttingDown: boolean;
  /** macOS keeps the app alive after the workbench closes; hidden site windows must not linger. */
  destroySiteBrowser: () => void;
  quitApp: () => void;
}

/**
 * Decide what happens after the primary workbench window has closed.
 *
 * SiteBrowser keeps hidden/auxiliary BrowserWindows alive (the scraper window and possibly the
 * login window), so Electron's `window-all-closed` event never fires after the workbench closes.
 * On Windows/Linux we therefore have to quit explicitly instead of relying on that event.
 */
export function handleMainWindowClosed(ctx: MainWindowClosedContext): void {
  if (ctx.shuttingDown) return;
  if (ctx.platform === 'darwin') {
    ctx.destroySiteBrowser();
    return;
  }
  ctx.quitApp();
}

export interface MainWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
}

export interface SecondInstanceContext {
  mainWindow: MainWindowLike | null;
  initialized: boolean;
  shuttingDown: boolean;
  createMainWindow: () => void;
}

/**
 * Bring the workbench forward when the user starts the app a second time. If the main window is
 * already gone while the app is still running (for example an older build that kept hidden site
 * windows alive), recreate it instead of leaving the second launch stuck behind the single-instance
 * lock. While a quit is already in flight, leave shutdown alone.
 */
export function handleSecondInstance(ctx: SecondInstanceContext): void {
  if (ctx.shuttingDown) return;
  const win = ctx.mainWindow && !ctx.mainWindow.isDestroyed() ? ctx.mainWindow : null;
  if (win) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  if (ctx.initialized) ctx.createMainWindow();
}
