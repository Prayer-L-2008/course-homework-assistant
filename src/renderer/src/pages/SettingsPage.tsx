import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  Globe,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  ShieldCheck,
  Terminal,
  Trash2
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { API_PRESETS } from '../../../shared/types';
import type { ApiState, ApiTestResult, AppSettingsState, AuthState } from '../../../shared/types';
import { SITE_URL, messageOf, type ToastKind } from '../lib';

interface SettingsPageProps {
  api: ApiState;
  settings: AppSettingsState;
  auth: AuthState;
  onApiChange: (api: ApiState) => void;
  onSettingsChange: (settings: AppSettingsState) => void;
  onAuthChange: (auth: AuthState) => void;
  notify: (kind: ToastKind, message: string) => void;
}

export function SettingsPage({
  api,
  settings,
  auth,
  onApiChange,
  onSettingsChange,
  onAuthChange,
  notify
}: SettingsPageProps): JSX.Element {
  const [preset, setPreset] = useState(api.preset || 'deepseek');
  const [baseUrl, setBaseUrl] = useState(api.baseUrl);
  const [model, setModel] = useState(api.model);
  const [supportsVision, setSupportsVision] = useState(api.supportsVision);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [loadingModels, setLoadingModels] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [testResult, setTestResult] = useState<ApiTestResult | null>(null);
  const [choosingDir, setChoosingDir] = useState(false);
  const [refreshingCompiler, setRefreshingCompiler] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<{ ok: boolean; message: string } | null>(null);
  const [clearingSite, setClearingSite] = useState(false);

  useEffect(() => {
    setPreset(api.preset || 'deepseek');
    setBaseUrl(api.baseUrl);
    setModel(api.model);
    setSupportsVision(api.supportsVision);
    setApiKey('');
    setTestResult(null);
  }, [api]);

  const activePreset = API_PRESETS.find((item) => item.id === preset);
  const keyHint = api.hasKey
    ? api.keyEncrypted
      ? '已保存（Windows 系统安全存储加密）'
      : '已保存（本机加密文件）'
    : '未保存';

  const handlePresetChange = (nextPreset: string): void => {
    setPreset(nextPreset);
    setTestResult(null);
    setModels([]);
    if (nextPreset === 'custom') return;
    const found = API_PRESETS.find((item) => item.id === nextPreset);
    if (found) {
      setBaseUrl(found.baseUrl);
      setModel(found.defaultModel);
    }
  };

  const handleSave = async (): Promise<void> => {
    setSaving(true);
    try {
      const saved = await window.courseApp.api.save({
        preset,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        supportsVision,
        apiKey: apiKey.trim() || undefined
      });
      onApiChange(saved);
      notify('success', 'API 配置已保存');
    } catch (error) {
      notify('error', messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (): Promise<void> => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await window.courseApp.api.test({
        baseUrl: baseUrl.trim(),
        model: model.trim() || undefined,
        apiKey: apiKey.trim() || undefined
      });
      setTestResult(result);
      if (result.models && result.models.length > 0) setModels(result.models);
    } catch (error) {
      setTestResult({ ok: false, message: messageOf(error) });
    } finally {
      setTesting(false);
    }
  };

  const handleListModels = async (): Promise<void> => {
    setLoadingModels(true);
    try {
      const list = await window.courseApp.api.listModels({
        baseUrl: baseUrl.trim() || undefined,
        model: model.trim() || undefined,
        apiKey: apiKey.trim() || undefined
      });
      setModels(list);
      if (list.length === 0) {
        notify('info', '接口没有返回模型列表，可以手动填写模型名称');
      } else {
        notify('success', `已获取 ${list.length} 个可用模型`);
        if (model.trim() && !list.includes(model.trim())) {
          notify('info', '当前填写的模型不在返回列表中，请确认模型名称是否正确');
        }
      }
    } catch (error) {
      notify('error', messageOf(error));
    } finally {
      setLoadingModels(false);
    }
  };

  const handleClearKey = async (): Promise<void> => {
    try {
      const next = await window.courseApp.api.clearKey();
      onApiChange(next);
      notify('info', '已清除保存的 API Key');
    } catch (error) {
      notify('error', messageOf(error));
    }
  };

  const handleChooseDir = async (): Promise<void> => {
    setChoosingDir(true);
    try {
      const next = await window.courseApp.settings.chooseOutputDir();
      if (next) {
        onSettingsChange(next);
        notify('success', '输出目录已更新');
      }
    } catch (error) {
      notify('error', messageOf(error));
    } finally {
      setChoosingDir(false);
    }
  };

  const handleOpenOutputDir = async (): Promise<void> => {
    try {
      await window.courseApp.settings.openOutputDir();
    } catch (error) {
      notify('error', messageOf(error));
    }
  };

  const handleRefreshCompiler = async (): Promise<void> => {
    setRefreshingCompiler(true);
    try {
      const next = await window.courseApp.settings.refreshCompiler();
      onSettingsChange(next);
      if (next.compiler.available) {
        notify('success', `已检测到 C++ 编译器：${next.compiler.name ?? 'g++'}`);
      } else {
        notify('info', '未检测到 g++，编程题仍会生成 CPP 文件，但无法进行编译检查');
      }
    } catch (error) {
      notify('error', messageOf(error));
    } finally {
      setRefreshingCompiler(false);
    }
  };

  const handleOpenSite = async (): Promise<void> => {
    setImportMessage(null);
    try {
      await window.courseApp.site.openBrowser();
    } catch (error) {
      notify('error', messageOf(error));
    }
  };

  const handleImportCurrent = async (): Promise<void> => {
    setImporting(true);
    setImportMessage(null);
    try {
      const result = await window.courseApp.site.importCurrent();
      setImportMessage({ ok: result.ok, message: result.message });
      notify(result.ok ? 'success' : 'info', result.message);
    } catch (error) {
      const message = messageOf(error);
      setImportMessage({ ok: false, message });
      notify('error', message);
    } finally {
      setImporting(false);
    }
  };

  const handleClearSite = async (): Promise<void> => {
    const confirmed = window.confirm(
      '清除站点数据会退出课程平台登录，并中止正在进行的同步或生成任务。已生成的答案文件和作业库不会删除。确定继续吗？'
    );
    if (!confirmed) return;
    setClearingSite(true);
    try {
      const next = await window.courseApp.site.clearData();
      onAuthChange(next);
      setImportMessage(null);
      notify('info', '已清除站点登录数据');
    } catch (error) {
      notify('error', messageOf(error));
    } finally {
      setClearingSite(false);
    }
  };

  return (
    <div className="page settings-page">
      <header className="page-head">
        <div>
          <div className="eyebrow">SETTINGS</div>
          <h1>设置</h1>
          <p>配置模型 API、交付目录与 C++ 编译器，管理课程平台的登录数据。</p>
        </div>
      </header>

      <div className="settings-stack">
        <section className="settings-card">
          <div className="settings-card-head">
            <div className="settings-card-icon">
              <KeyRound size={19} />
            </div>
            <div>
              <h2>模型 API</h2>
              <p>使用 OpenAI 兼容接口生成答案。配置只保存在这台电脑上，不会上传到其他服务器。</p>
            </div>
            <span className={`key-status${api.hasKey ? ' ok' : ''}`}>
              <span className="status-dot" />
              {api.hasKey ? '密钥已保存' : '尚未配置密钥'}
            </span>
          </div>

          <div className="form-grid">
            <label className="form-field">
              <span className="form-label">服务商预设</span>
              <select value={preset} onChange={(event) => handlePresetChange(event.target.value)}>
                {API_PRESETS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
              <span className="form-hint">
                {preset === 'custom'
                  ? '填写任意兼容 OpenAI /chat/completions 的服务地址。'
                  : activePreset?.note || '选择预设后会自动填入接口地址与推荐模型，仍可手动修改。'}
              </span>
            </label>

            <label className="form-field">
              <span className="form-label">接口地址 Base URL</span>
              <input
                type="url"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder="https://api.example.com/v1"
                spellCheck={false}
                autoComplete="off"
              />
              <span className="form-hint">需包含版本路径（例如 /v1），应用会自动拼接 /chat/completions。</span>
            </label>

            <label className="form-field">
              <span className="form-label">API Key</span>
              <div className="input-with-action">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder={api.hasKey ? '已保存，留空则保持不变' : '输入 API Key'}
                  spellCheck={false}
                  autoComplete="new-password"
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setShowKey((visible) => !visible)}
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                  title={showKey ? '隐藏' : '显示'}
                >
                  {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
              <span className="form-hint">
                {keyHint}
                {api.hasKey ? '。输入新的密钥并保存可覆盖旧密钥。' : '。密钥不会显示在日志或生成记录中。'}
              </span>
            </label>

            <label className="form-field">
              <span className="form-label">模型名称</span>
              <div className="input-with-action">
                <input
                  type="text"
                  list="api-model-options"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder="例如 deepseek-chat"
                  spellCheck={false}
                  autoComplete="off"
                />
                <datalist id="api-model-options">
                  {models.map((item) => (
                    <option key={item} value={item} />
                  ))}
                </datalist>
                <button
                  type="button"
                  className="btn small ghost inline-action"
                  onClick={() => void handleListModels()}
                  disabled={loadingModels || (!baseUrl.trim() && !api.baseUrl)}
                  title="从接口获取可用模型列表"
                >
                  {loadingModels ? <Loader2 size={14} className="spin" /> : <Download size={14} />}
                  {loadingModels ? '获取中…' : '获取模型'}
                </button>
              </div>
              <span className="form-hint">可直接输入模型名称，或点击「获取模型」后从下拉建议中选择。</span>
            </label>
          </div>

          <label className="vision-toggle">
            <input
              type="checkbox"
              checked={supportsVision}
              onChange={(event) => setSupportsVision(event.target.checked)}
            />
            <span className="vision-toggle-text">
              <strong>允许把题目图片发送给模型</strong>
              <span>当题目包含图片时，把图片作为多模态输入发送。请确认所选模型支持图片输入；关闭后模型只能读取文字内容。</span>
            </span>
          </label>

          <div className="form-actions">
            <button type="button" className="btn primary" onClick={() => void handleSave()} disabled={saving || testing}>
              {saving ? <Loader2 size={15} className="spin" /> : <Save size={15} />}
              {saving ? '保存中…' : '保存 API 配置'}
            </button>
            <button type="button" className="btn ghost" onClick={() => void handleTest()} disabled={testing || saving || (!baseUrl.trim() && !api.baseUrl)}>
              {testing ? <Loader2 size={15} className="spin" /> : <RefreshCw size={15} />}
              {testing ? '测试中…' : '测试连接'}
            </button>
            {api.hasKey ? (
              <button type="button" className="btn ghost danger-text" onClick={() => void handleClearKey()}>
                <Trash2 size={15} />
                清除已保存密钥
              </button>
            ) : null}
            {apiKey ? <span className="unsaved-hint">有未保存的 API Key 修改</span> : null}
          </div>

          {testResult ? (
            <div className={`test-result ${testResult.ok ? 'ok' : 'error'}`}>
              {testResult.ok ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
              <div>
                <strong>{testResult.ok ? '连接成功' : '连接失败'}</strong>
                <span>
                  {testResult.message}
                  {testResult.ok && testResult.latencyMs !== undefined ? ` · 延迟 ${testResult.latencyMs} ms` : ''}
                  {testResult.ok && testResult.usedStoredKey ? ' · 使用已保存的密钥' : ''}
                </span>
              </div>
            </div>
          ) : null}

          <div className="info-strip">
            <Info size={15} />
            <span>
              提示：测试连接只验证当前填写的接口地址、模型与密钥，不会自动保存。修改配置后请先点击「保存 API 配置」。
            </span>
          </div>
        </section>

        <div className="settings-two-col">
          <section className="settings-card compact">
            <div className="settings-card-head">
              <div className="settings-card-icon mint">
                <FolderOpen size={19} />
              </div>
              <div>
                <h2>输出目录</h2>
                <p>生成的文本文档与 CPP 文件按「作业名_时间」归档在此目录。</p>
              </div>
            </div>
            <div className="path-box" title={settings.outputDir}>
              {settings.outputDir}
            </div>
            <div className="form-actions">
              <button type="button" className="btn small primary" onClick={() => void handleChooseDir()} disabled={choosingDir}>
                {choosingDir ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />}
                {choosingDir ? '选择中…' : '更换目录'}
              </button>
              <button type="button" className="btn small ghost" onClick={() => void handleOpenOutputDir()}>
                打开目录
              </button>
            </div>
          </section>

          <section className="settings-card compact">
            <div className="settings-card-head">
              <div className="settings-card-icon amber">
                <Terminal size={19} />
              </div>
              <div>
                <h2>C++ 编译器</h2>
                <p>用于对 CPP 交付文件做 g++ 编译检查，不会运行生成出来的程序。</p>
              </div>
              <span className={`key-status${settings.compiler.available ? ' ok' : ''}`}>
                <span className="status-dot" />
                {settings.compiler.available ? '已就绪' : '未检测到'}
              </span>
            </div>
            {settings.compiler.available ? (
              <div className="compiler-info">
                <strong>
                  {settings.compiler.name || 'g++'} {settings.compiler.version ? `· ${settings.compiler.version}` : ''}
                </strong>
                <code title={settings.compiler.path}>{settings.compiler.path || '—'}</code>
              </div>
            ) : (
              <div className="compiler-missing">
                <AlertCircle size={15} />
                <span>
                  {settings.compiler.error ||
                    '未检测到 g++。可安装 MinGW-w64 并将 g++ 加入 PATH 后点击重新检测。不影响文字题生成与 CPP 文件交付，只是跳过编译验证。'}
                </span>
              </div>
            )}
            <div className="form-actions">
              <button type="button" className="btn small ghost" onClick={() => void handleRefreshCompiler()} disabled={refreshingCompiler}>
                {refreshingCompiler ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                {refreshingCompiler ? '检测中…' : '重新检测'}
              </button>
            </div>
          </section>
        </div>

        <section className="settings-card">
          <div className="settings-card-head">
            <div className="settings-card-icon violet">
              <Globe size={19} />
            </div>
            <div>
              <h2>站点数据与登录</h2>
              <p>站点登录信息只保存在隔离的应用会话中，可在独立窗口浏览课程平台或手动导入当前页面。</p>
            </div>
            <span className={`key-status${auth.authenticated ? ' ok' : ''}`}>
              <span className="status-dot" />
              {auth.authenticated ? '当前已登录' : '当前未登录'}
            </span>
          </div>

          <div className="site-actions">
            <button type="button" className="btn ghost" onClick={() => void handleOpenSite()}>
              <ExternalLink size={15} />
              打开课程平台窗口
            </button>
            <button type="button" className="btn primary" onClick={() => void handleImportCurrent()} disabled={importing}>
              {importing ? <Loader2 size={15} className="spin" /> : <Download size={15} />}
              {importing ? '正在导入…' : '导入当前页面'}
            </button>
            <button
              type="button"
              className="btn ghost danger-text"
              onClick={() => void handleClearSite()}
              disabled={clearingSite}
            >
              {clearingSite ? <Loader2 size={15} className="spin" /> : <Trash2 size={15} />}
              {clearingSite ? '清理中…' : '清除站点登录数据'}
            </button>
          </div>

          {importMessage ? (
            <div className={`test-result ${importMessage.ok ? 'ok' : 'error'}`}>
              {importMessage.ok ? <CheckCircle2 size={17} /> : <AlertCircle size={17} />}
              <div>
                <strong>{importMessage.ok ? '导入完成' : '未能导入当前页面'}</strong>
                <span>{importMessage.message}</span>
              </div>
            </div>
          ) : null}

          <div className="site-help-grid">
            <div>
              <strong>如何手动导入？</strong>
              <p>
                点击「打开课程平台窗口」，在弹出窗口内登录并进入<em>作业列表页</em>或<em>某一项作业的详情页</em>，然后回到本页点击「导入当前页面」。适合自动同步只抓到标题、遗漏作业或只想补抓某一项作业的情况。
              </p>
            </div>
            <div>
              <strong>数据保存在哪里？</strong>
              <p>
                作业库、生成记录与 API 配置都位于本机应用数据目录：
                <code>{settings.userDataDir}</code>
              </p>
            </div>
          </div>

          <div className="info-strip warn">
            <ShieldCheck size={15} />
            <span>
              本应用仅在本机读取课程平台页面内容，不会向平台提交答案或修改作业。清除站点数据只会退出平台登录并删除浏览器会话，不会删除已抓取的作业库与输出文件。
            </span>
          </div>
        </section>
      </div>
    </div>
  );
}
