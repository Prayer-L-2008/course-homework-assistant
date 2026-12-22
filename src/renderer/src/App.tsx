import {
  AlertCircle,
  CheckCircle2,
  GraduationCap,
  Info,
  Loader2,
  RefreshCw,
  X
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import type {
  ApiState,
  AppSettingsState,
  AuthState,
  DeliveryType,
  GenerationRecord,
  Library,
  QuestionType,
  SyncProgress
} from '../../shared/types';
import { Sidebar } from './components/Sidebar';
import type { AppView } from './components/Sidebar';
import { HistoryPage } from './pages/HistoryPage';
import { SettingsPage } from './pages/SettingsPage';
import { WorkspacePage } from './pages/WorkspacePage';
import { messageOf, upsertGeneration } from './lib';
import type { ToastKind } from './lib';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

let toastSequence = 0;

function Splash(): JSX.Element {
  return (
    <div className="splash">
      <div className="splash-mark">
        <GraduationCap size={34} />
      </div>
      <div className="splash-title">课程作业助手</div>
      <div className="splash-sub">
        <Loader2 size={16} className="spin" />
        正在加载本地作业库与配置…
      </div>
    </div>
  );
}

function FatalScreen({ message }: { message: string }): JSX.Element {
  return (
    <div className="splash">
      <div className="splash-mark error">
        <AlertCircle size={34} />
      </div>
      <div className="splash-title">应用启动失败</div>
      <p className="fatal-message">{message}</p>
      <button type="button" className="btn primary" onClick={() => window.location.reload()}>
        <RefreshCw size={15} />
        重新加载
      </button>
    </div>
  );
}

export function App(): JSX.Element {
  const [view, setView] = useState<AppView>('workspace');
  const [booted, setBooted] = useState(false);
  const [fatal, setFatal] = useState<string | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [api, setApi] = useState<ApiState | null>(null);
  const [sync, setSync] = useState<SyncProgress | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const [settings, setSettings] = useState<AppSettingsState | null>(null);
  const [generations, setGenerations] = useState<GenerationRecord[]>([]);
  const [preparingAssignmentId, setPreparingAssignmentId] = useState<string | null>(null);
  const [resuming, setResuming] = useState(false);
  const [historyFocusId, setHistoryFocusId] = useState<string | null>(null);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const autoSyncStartedRef = useRef(false);

  const dismissToast = useCallback((id: number): void => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const notify = useCallback(
    (kind: ToastKind, message: string): void => {
      const id = ++toastSequence;
      setToasts((current) => [...current.slice(-3), { id, kind, message }]);
      window.setTimeout(() => {
        setToasts((current) => current.filter((toast) => toast.id !== id));
      }, 5200);
    },
    []
  );

  useEffect(() => {
    let alive = true;
    const app = window.courseApp;
    if (!app) {
      setFatal('未检测到桌面桥接（window.courseApp），请通过 Electron 应用启动本程序。');
      setBooted(true);
      return undefined;
    }

    const offSync = app.onSync((next) => {
      if (alive) setSync(next);
    });
    const offAuth = app.onAuth((next) => {
      if (alive) setAuth(next);
    });
    const offLibrary = app.onLibrary((next) => {
      if (alive) setLibrary(next);
    });
    const offGeneration = app.onGeneration(({ generation }) => {
      if (alive) setGenerations((current) => upsertGeneration(current, generation));
    });

    void (async () => {
      try {
        const boot = await app.bootstrap();
        if (!alive) return;
        setAuth(boot.auth);
        setApi(boot.api);
        setSync(boot.sync);
        setLibrary(boot.library);
        setSettings(boot.settings);
        setGenerations(boot.generations);
        setBooted(true);
      } catch (error) {
        if (!alive) return;
        setFatal(messageOf(error));
        setBooted(true);
      }
    })();

    return () => {
      alive = false;
      offSync();
      offAuth();
      offLibrary();
      offGeneration();
    };
  }, []);

  // Once both requirements are met (platform login + configured API key), refresh the course list automatically.
  // Resetting on logout / key removal means a later re-login or key save triggers the automatic refresh again.
  useEffect(() => {
    if (!booted || fatal || !sync) return;
    if (!auth?.authenticated || !api?.hasKey) {
      autoSyncStartedRef.current = false;
      return;
    }
    if (autoSyncStartedRef.current) return;
    autoSyncStartedRef.current = true;
    if (sync.running) return;
    void window.courseApp.sync.start().catch((error) => notify('error', messageOf(error)));
  }, [api?.hasKey, auth?.authenticated, booted, fatal, notify, sync]);

  const handleLogin = useCallback(async (): Promise<void> => {
    try {
      await window.courseApp.auth.openLogin();
      setAuth((current) => (current ? { ...current, loginWindowOpen: true } : current));
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleRefreshAuth = useCallback(async (): Promise<void> => {
    try {
      const next = await window.courseApp.auth.check();
      setAuth(next);
      if (next.authenticated) {
        notify('success', '登录状态有效');
      } else if (next.error) {
        notify('error', next.error);
      } else {
        notify('info', '尚未登录课程平台');
      }
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleLogout = useCallback(async (): Promise<void> => {
    try {
      const next = await window.courseApp.auth.logout();
      setAuth(next);
      notify('info', '已退出课程平台登录');
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleSync = useCallback(async (): Promise<void> => {
    try {
      await window.courseApp.sync.start();
      const nextLibrary = await window.courseApp.library.get();
      setLibrary(nextLibrary);
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleCancelSync = useCallback(async (): Promise<void> => {
    try {
      await window.courseApp.sync.cancel();
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleLoadAssignments = useCallback(
    async (courseId: string, force = false): Promise<void> => {
      try {
        const next = await window.courseApp.library.loadAssignments({ courseId, force });
        setLibrary(next);
      } catch (error) {
        notify('error', messageOf(error));
        try {
          setLibrary(await window.courseApp.library.get());
        } catch {
          // Keep the current library if the follow-up refresh also fails.
        }
        throw error;
      }
    },
    [notify]
  );

  const handleLoadQuestions = useCallback(
    async (assignmentId: string, force = false): Promise<void> => {
      try {
        const next = await window.courseApp.library.loadQuestions({ assignmentId, force });
        setLibrary(next);
      } catch (error) {
        notify('error', messageOf(error));
        try {
          setLibrary(await window.courseApp.library.get());
        } catch {
          // Keep the current library if the follow-up refresh also fails.
        }
        throw error;
      }
    },
    [notify]
  );

  const handleUpdateQuestion = useCallback(
    async (
      assignmentId: string,
      questionId: string,
      patch: { type?: QuestionType; delivery?: DeliveryType }
    ): Promise<void> => {
      try {
        const next = await window.courseApp.library.updateQuestion({ assignmentId, questionId, ...patch });
        setLibrary(next);
      } catch (error) {
        notify('error', messageOf(error));
      }
    },
    [notify]
  );

  const refreshGenerationState = useCallback(async (): Promise<void> => {
    const [nextLibrary, nextGenerations] = await Promise.all([
      window.courseApp.library.get(),
      window.courseApp.generation.list()
    ]);
    setLibrary(nextLibrary);
    setGenerations(nextGenerations);
  }, []);

  const reportFinished = useCallback(
    (record: GenerationRecord): void => {
      const name = record.assignmentTitle || '作业';
      if (record.status === 'completed') {
        notify('success', `「${name}」已生成并发布交付文件`);
      } else if (record.status === 'paused') {
        notify('info', record.pausedReason || `「${name}」已暂停，可稍后继续生成`);
      } else if (record.status === 'failed') {
        notify('error', record.error || `「${name}」生成失败`);
      } else if (record.status === 'cancelled') {
        notify('info', '已取消生成，已完成的内容会保留在生成记录中');
      }
    },
    [notify]
  );

  const handleGenerate = useCallback(
    async (assignmentId: string, questionIds: string[], explainQuestionIds: string[]): Promise<void> => {
      setPreparingAssignmentId(assignmentId);
      try {
        const record = await window.courseApp.generation.start({
          assignmentId,
          questionIds,
          explainQuestionIds
        });
        setGenerations((current) => upsertGeneration(current, record));
        const nextLibrary = await window.courseApp.library.get();
        setLibrary(nextLibrary);
        reportFinished(record);
      } catch (error) {
        notify('error', messageOf(error));
        try {
          await refreshGenerationState();
        } catch {
          // Keep the current state when the follow-up refresh also fails.
        }
      } finally {
        setPreparingAssignmentId(null);
      }
    },
    [notify, refreshGenerationState, reportFinished]
  );

  const handleResume = useCallback(
    async (
      generationId: string,
      options?: { questionIds?: string[]; explainQuestionIds?: string[] }
    ): Promise<void> => {
      setResuming(true);
      try {
        const record = await window.courseApp.generation.resume({ generationId, ...options });
        setGenerations((current) => upsertGeneration(current, record));
        const nextLibrary = await window.courseApp.library.get();
        setLibrary(nextLibrary);
        reportFinished(record);
      } catch (error) {
        notify('error', messageOf(error));
        try {
          await refreshGenerationState();
        } catch {
          // Keep the current state when the follow-up refresh also fails.
        }
      } finally {
        setResuming(false);
      }
    },
    [notify, refreshGenerationState, reportFinished]
  );

  const handleCancelGeneration = useCallback(async (): Promise<void> => {
    try {
      await window.courseApp.generation.cancel();
    } catch (error) {
      notify('error', messageOf(error));
    }
  }, [notify]);

  const handleOpenPath = useCallback(
    async (target: string): Promise<void> => {
      if (!target) return;
      try {
        await window.courseApp.settings.openPath(target);
      } catch (error) {
        notify('error', messageOf(error));
      }
    },
    [notify]
  );

  const handleOpenExternal = useCallback(
    async (url: string): Promise<void> => {
      try {
        await window.courseApp.openExternal(url);
      } catch (error) {
        notify('error', messageOf(error));
      }
    },
    [notify]
  );

  const handleViewChange = useCallback((next: AppView): void => {
    setView(next);
    if (next === 'history') setHistoryFocusId(null);
  }, []);

  const handleShowHistory = useCallback((generationId: string): void => {
    setHistoryFocusId(generationId);
    setView('history');
  }, []);

  if (!booted) return <Splash />;
  if (fatal || !auth || !api || !sync || !library || !settings) {
    return <FatalScreen message={fatal || '应用状态未正确初始化，请重新加载。'} />;
  }

  const syncRunning = sync.running;
  const generationRunning = generations.some((generation) => generation.status === 'running');

  return (
    <div className="app-shell">
      <Sidebar
        view={view}
        onViewChange={handleViewChange}
        auth={auth}
        api={api}
        syncRunning={syncRunning}
        generationRunning={generationRunning}
        onOpenSite={() => void handleOpenExternal('https://cg.hnu.edu.cn/indexcs/simple.jsp?loginErr=0')}
      />

      <main className="main-area">
        {view === 'workspace' ? (
          <WorkspacePage
            auth={auth}
            api={api}
            sync={sync}
            library={library}
            generations={generations}
            preparingAssignmentId={preparingAssignmentId}
            resuming={resuming}
            onOpenSettings={() => setView('settings')}
            onLogin={handleLogin}
            onRefreshAuth={handleRefreshAuth}
            onLogout={handleLogout}
            onSync={handleSync}
            onCancelSync={handleCancelSync}
            onLoadAssignments={handleLoadAssignments}
            onLoadQuestions={handleLoadQuestions}
            onUpdateQuestion={handleUpdateQuestion}
            onGenerate={handleGenerate}
            onResume={handleResume}
            onCancelGeneration={handleCancelGeneration}
            onOpenPath={handleOpenPath}
            onOpenExternal={handleOpenExternal}
            onShowHistory={handleShowHistory}
            notify={notify}
          />
        ) : null}

        {view === 'history' ? (
          <HistoryPage
            generations={generations}
            focusId={historyFocusId}
            resuming={resuming}
            onOpenPath={handleOpenPath}
            onOpenExternal={handleOpenExternal}
            onResume={handleResume}
            onCancelGeneration={handleCancelGeneration}
            onGoWorkspace={() => setView('workspace')}
          />
        ) : null}

        {view === 'settings' ? (
          <SettingsPage
            api={api}
            settings={settings}
            auth={auth}
            onApiChange={setApi}
            onSettingsChange={setSettings}
            onAuthChange={setAuth}
            notify={notify}
          />
        ) : null}
      </main>

      <div className="toast-stack" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className={`toast ${toast.kind}`} role="status">
            {toast.kind === 'success' ? (
              <CheckCircle2 size={17} />
            ) : toast.kind === 'error' ? (
              <AlertCircle size={17} />
            ) : (
              <Info size={17} />
            )}
            <span>{toast.message}</span>
            <button type="button" className="toast-close" onClick={() => dismissToast(toast.id)} aria-label="关闭通知">
              <X size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
