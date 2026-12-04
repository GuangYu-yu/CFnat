import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Link2,
  Moon,
  PauseCircle,
  PlayCircle,
  SlidersHorizontal,
  Sun,
  Terminal,
  Zap,
} from 'lucide-react';
import { ConfigPanel } from './components/ConfigPanel';
import { InfoPanel } from './components/InfoPanel';
import { useCfnatService } from './hooks/useCfnatService';

const THEME_KEY = 'cfnat-theme';
const THRESHOLD_KEY = 'th';

function readInitialThresholds(): { green: number; red: number } {
  try {
    const raw = localStorage.getItem(THRESHOLD_KEY);
    if (raw) {
      const [gStr, rStr] = raw.split(',');
      const g = Number.parseInt(gStr, 10) || 350;
      const r = Math.max(g, Number.parseInt(rStr, 10) || 900);
      return { green: g, red: r };
    }
  } catch {
    // ignore
  }
  return { green: 350, red: 900 };
}

export const App: React.FC = () => {
  const {
    status,
    config,
    connected,
    isRunning,
    logs,
    startService,
    stopService,
    clearLogs,
  } = useCfnatService();

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const initialThresholds = readInitialThresholds();
  const [greenThreshold, setGreenThreshold] = useState(initialThresholds.green);
  const [redThreshold, setRedThreshold] = useState(initialThresholds.red);
  const [tlsPort, setTlsPort] = useState(443);

  const [configCollapsed, setConfigCollapsed] = useState(false);
  const [logCollapsed, setLogCollapsed] = useState(false);
  const [statusCollapsed, setStatusCollapsed] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.body.classList.remove('dark', 'light');
    document.body.classList.add(theme);
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3000);
  };

  const handleThresholdsChange = (g: number, r: number) => {
    setGreenThreshold(g);
    setRedThreshold(r);
    try {
      localStorage.setItem(THRESHOLD_KEY, `${g},${r}`);
    } catch {
      // ignore
    }
  };

  return (
    <div className="app">
      <header className="hd">
        <div className="fr2">
          <span className="ttl">
            <Zap size={22} className="ttl-icon" fill="currentColor" />
            <span>CFnat</span>
          </span>
          <span className="conn-status" title={connected ? '已连接' : '离线'}>
            {connected ? (
              <>
                <Link2 size={14} color="var(--sc)" />
                <span>已连接</span>
              </>
            ) : (
              <>
                <AlertTriangle size={14} color="var(--dg)" />
                <span>离线</span>
              </>
            )}
          </span>
        </div>

        <div className="hd-actions">
          <button
            type="button"
            className="bic"
            style={{ padding: 8 }}
            title="折叠/展开服务配置"
            onClick={() => setConfigCollapsed((v) => !v)}
          >
            <SlidersHorizontal size={14} />
          </button>
          <button
            type="button"
            className="bic"
            style={{ padding: 8 }}
            title="折叠/展开运行日志"
            onClick={() => setLogCollapsed((v) => !v)}
          >
            <Terminal size={14} />
          </button>
          <button
            type="button"
            className="bic"
            style={{ padding: '6px 12px', fontWeight: 600, fontSize: 13 }}
            title="折叠/展开实时状态"
            onClick={() => setStatusCollapsed((v) => !v)}
          >
            {isRunning ? (
              <>
                <PlayCircle size={14} color="var(--gn)" />
                <span style={{ color: 'var(--gn)' }}>运行中</span>
              </>
            ) : (
              <>
                <PauseCircle size={14} color="var(--dg)" />
                <span style={{ color: 'var(--dg)' }}>已停止</span>
              </>
            )}
          </button>
          <button
            type="button"
            className="thm"
            onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'light' ? <Sun size={14} /> : <Moon size={14} />}
            <span>{theme === 'light' ? '亮色' : '暗色'}</span>
          </button>
        </div>
      </header>

      <div className="grid">
        <ConfigPanel
          config={config}
          isRunning={isRunning}
          logs={logs}
          greenThreshold={greenThreshold}
          redThreshold={redThreshold}
          configCollapsed={configCollapsed}
          logCollapsed={logCollapsed}
          onToggleConfig={() => setConfigCollapsed((v) => !v)}
          onToggleLog={() => setLogCollapsed((v) => !v)}
          onThresholdsChange={handleThresholdsChange}
          onStart={startService}
          onStop={stopService}
          onClearLogs={clearLogs}
          onNotify={showToast}
          onTlsPortChange={setTlsPort}
        />

        <InfoPanel
          status={status}
          tlsPort={tlsPort}
          greenThreshold={greenThreshold}
          redThreshold={redThreshold}
          collapsed={statusCollapsed}
          onToggleCollapse={() => setStatusCollapsed((v) => !v)}
          onNotify={showToast}
        />
      </div>

      {toast && <div className="snackbar">{toast}</div>}
    </div>
  );
};

export default App;
