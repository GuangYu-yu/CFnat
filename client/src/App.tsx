import React, { useEffect, useRef, useState } from 'react';
import { ConfigPanel } from './components/ConfigPanel';
import { InfoPanel } from './components/InfoPanel';
import { useCfnatService } from './hooks/useCfnatService';

const CONFIG_BASE_WIDTH = 280;
const CONFIG_MAX_WIDTH = 650;
const LIST_MIN_WIDTH = 700;
const DIVIDER_WIDTH = 1;
const NARROW_THRESHOLD = CONFIG_BASE_WIDTH + LIST_MIN_WIDTH + DIVIDER_WIDTH;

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

  const [viewport, setViewport] = useState({
    width: typeof window !== 'undefined' ? window.innerWidth : 1280,
    height: typeof window !== 'undefined' ? window.innerHeight : 800,
  });
  const [activeTab, setActiveTab] = useState<'config' | 'list'>('config');
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3000);
  };

  const isNarrow = viewport.width < NARROW_THRESHOLD;
  const bodyHeight = Math.max(0, viewport.height - 52);

  // Mirror flexible config panel width calculation from main_screen.dart
  const reservedWidth = viewport.width >= 1400 ? 740 : 680;
  const configWidth = Math.min(
    CONFIG_MAX_WIDTH,
    Math.max(CONFIG_BASE_WIDTH, viewport.width - reservedWidth - DIVIDER_WIDTH),
  );
  const infoWidth = Math.max(0, viewport.width - configWidth - DIVIDER_WIDTH);

  return (
    <div className="app-shell">
      <header className="app-bar">
        <span className="app-bar-title">CFnat</span>
      </header>

      {isNarrow ? (
        <div className="app-body-narrow">
          <div className="narrow-tabs">
            <button
              type="button"
              className={`narrow-tab${activeTab === 'config' ? ' active' : ''}`}
              onClick={() => setActiveTab('config')}
            >
              配置
            </button>
            <button
              type="button"
              className={`narrow-tab${activeTab === 'list' ? ' active' : ''}`}
              onClick={() => setActiveTab('list')}
            >
              列表
            </button>
          </div>
          <div className="narrow-tab-content">
            {activeTab === 'config' ? (
              <ConfigPanel
                config={config}
                status={status}
                connected={connected}
                isRunning={isRunning}
                logs={logs}
                compact
                panelWidth={viewport.width}
                onStart={startService}
                onStop={stopService}
                onClearLogs={clearLogs}
                onNotify={showToast}
              />
            ) : (
              <InfoPanel
                status={status}
                connected={connected}
                forceVertical
                panelWidth={viewport.width}
                panelHeight={Math.max(0, bodyHeight - 44)}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="app-body-flex">
          <aside style={{ width: configWidth, flexShrink: 0, height: '100%' }}>
            <ConfigPanel
              config={config}
              status={status}
              connected={connected}
              isRunning={isRunning}
              logs={logs}
              panelWidth={configWidth}
              onStart={startService}
              onStop={stopService}
              onClearLogs={clearLogs}
              onNotify={showToast}
            />
          </aside>
          <div className="vertical-divider" />
          <InfoPanel
            status={status}
            connected={connected}
            panelWidth={infoWidth}
            panelHeight={bodyHeight}
          />
        </div>
      )}

      {toast && <div className="snackbar">{toast}</div>}
    </div>
  );
};

export default App;
