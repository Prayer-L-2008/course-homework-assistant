import {
  ExternalLink,
  GraduationCap,
  History,
  LayoutGrid,
  Settings
} from 'lucide-react';
import type { JSX } from 'react';
import type { ApiState, AuthState } from '../../../shared/types';
import { SITE_URL } from '../lib';

export type AppView = 'workspace' | 'history' | 'settings';

interface SidebarProps {
  view: AppView;
  onViewChange: (view: AppView) => void;
  auth: AuthState;
  api: ApiState;
  syncRunning: boolean;
  generationRunning: boolean;
  onOpenSite: () => void;
}

const NAV_ITEMS: Array<{ view: AppView; label: string; icon: typeof LayoutGrid }> = [
  { view: 'workspace', label: '作业工作台', icon: LayoutGrid },
  { view: 'history', label: '生成记录', icon: History },
  { view: 'settings', label: '设置', icon: Settings }
];

export function Sidebar({
  view,
  onViewChange,
  auth,
  api,
  syncRunning,
  generationRunning,
  onOpenSite
}: SidebarProps): JSX.Element {
  const apiReady = api.hasKey && Boolean(api.baseUrl) && Boolean(api.model);

  return (
    <aside className="sidebar">
      <div className="brand">
        <div className="brand-mark">
          <GraduationCap size={22} strokeWidth={2.2} />
        </div>
        <div>
          <div className="brand-name">课程作业助手</div>
          <div className="brand-sub">抓取 · 作答 · 交付</div>
        </div>
      </div>

      <nav className="nav" aria-label="主导航">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.view;
          return (
            <button
              key={item.view}
              type="button"
              className={`nav-item${active ? ' active' : ''}`}
              onClick={() => onViewChange(item.view)}
              aria-current={active ? 'page' : undefined}
            >
              <Icon size={18} />
              <span>{item.label}</span>
              {item.view === 'workspace' && (syncRunning || generationRunning) ? (
                <span className="nav-pulse" title="有任务正在进行" />
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar-spacer" />

      <div className="side-status">
        <div className="side-status-title">连接状态</div>
        <div className="side-status-row">
          <span className={`status-dot ${auth.authenticated ? 'ok' : 'warn'}`} />
          <span>课程平台</span>
          <strong>{auth.authenticated ? '已登录' : '未登录'}</strong>
        </div>
        <div className="side-status-row">
          <span className={`status-dot ${apiReady ? 'ok' : 'warn'}`} />
          <span>模型 API</span>
          <strong>{apiReady ? '已配置' : '待配置'}</strong>
        </div>
      </div>

      <button type="button" className="side-site-link" onClick={onOpenSite}>
        <ExternalLink size={15} />
        <span>在浏览器中打开课程平台</span>
      </button>

      <div className="side-foot">
        <span>v1.0.0</span>
        <span>本地运行 · 密钥加密保存</span>
      </div>
    </aside>
  );
}
