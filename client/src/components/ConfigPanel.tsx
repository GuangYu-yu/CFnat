import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cloud,
  FileText,
  FolderOpen,
  PauseCircle,
  Pencil,
  Pin,
  Play,
  PlayCircle,
  Server,
  Square,
  Trash2,
} from 'lucide-react';
import type { ConfigData, LogEntry, StartParams, StatusData } from '../types';

interface ConfigPanelProps {
  config: ConfigData | null;
  status: StatusData | null;
  connected: boolean;
  isRunning: boolean;
  logs: LogEntry[];
  compact?: boolean;
  panelWidth: number;
  onStart: (params: StartParams) => Promise<{ success: boolean; error: string | null }>;
  onStop: () => Promise<{ success: boolean; error: string | null }>;
  onClearLogs: () => Promise<boolean>;
  onNotify: (message: string) => void;
}

function formatUptime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const ConfigPanel: React.FC<ConfigPanelProps> = ({
  config,
  status,
  connected,
  isRunning,
  logs,
  compact = false,
  panelWidth,
  onStart,
  onStop,
  onClearLogs,
  onNotify,
}) => {
  const [speedTestFile, setSpeedTestFile] = useState('ip.txt');
  const [manualInput, setManualInput] = useState('');
  const [dataCenter, setDataCenter] = useState('');
  const [delayLimit, setDelayLimit] = useState('500');
  const [tlr, setTlr] = useState('0.1');
  const [maxConcurrency, setMaxConcurrency] = useState('16');
  const [loadCount, setLoadCount] = useState('10');
  const [maxStickySlots, setMaxStickySlots] = useState('5');
  const [tlsPort, setTlsPort] = useState('443');
  const [httpPort, setHttpPort] = useState('80');
  const [testAddress, setTestAddress] = useState('http://cp.cloudflare.com/cdn-cgi/trace');
  const [localService, setLocalService] = useState('127.6.6.6:1234');

  const [actionInProgress, setActionInProgress] = useState(false);
  const [showManualInput, setShowManualInput] = useState(false);
  const [ipContent, setIpContent] = useState<string[] | null>(null);

  const lastConfigSigRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!config) return;
    const sig = JSON.stringify(config);
    if (sig === lastConfigSigRef.current) return;
    lastConfigSigRef.current = sig;

    setSpeedTestFile(config.ip_file);
    setDataCenter(config.colo ? config.colo.join(',') : '');
    setDelayLimit(String(config.delay_limit));
    setTlr(String(config.tlr));
    setMaxConcurrency(String(config.threads));
    setLoadCount(String(config.ips));
    setMaxStickySlots(String(config.max_sticky_slots));
    setTlsPort(String(config.tls_port));
    setHttpPort(String(config.http_port));
    setTestAddress(config.http);
    setLocalService(config.addr);
  }, [config]);

  const manualIps = useMemo(
    () =>
      manualInput
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0),
    [manualInput],
  );

  const enabled = !isRunning;
  const canFitTwo = compact || panelWidth >= 332;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const content = await file.text();
      const lines = content
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      setIpContent(lines);
      setSpeedTestFile(file.name);
    } catch {
      onNotify('文件读取失败');
    }
  };

  const handleStartClick = async () => {
    if (actionInProgress) return;
    setActionInProgress(true);

    let ipContentToSend: string[] | undefined;
    if (manualIps.length > 0) {
      ipContentToSend = [...manualIps];
    }
    if (ipContent !== null) {
      ipContentToSend = [...(ipContentToSend ?? []), ...ipContent];
    }

    const ipFileToSend =
      ipContent === null && speedTestFile.trim().length > 0 ? speedTestFile.trim() : undefined;

    const parsedDelay = Number.parseInt(delayLimit, 10);
    const parsedTlr = Number.parseFloat(tlr);
    const parsedIps = Number.parseInt(loadCount, 10);
    const parsedThreads = Number.parseInt(maxConcurrency, 10);
    const parsedTlsPort = Number.parseInt(tlsPort, 10);
    const parsedHttpPort = Number.parseInt(httpPort, 10);
    const parsedSticky = Number.parseInt(maxStickySlots, 10);

    const coloList = dataCenter.trim()
      ? dataCenter
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;

    const res = await onStart({
      ip_file: ipFileToSend,
      ip_content: ipContentToSend,
      http: testAddress.trim() || undefined,
      delay_limit: Number.isNaN(parsedDelay) ? undefined : parsedDelay,
      tlr: Number.isNaN(parsedTlr) ? undefined : parsedTlr,
      ips: Number.isNaN(parsedIps) ? undefined : parsedIps,
      threads: Number.isNaN(parsedThreads) ? undefined : parsedThreads,
      tls_port: Number.isNaN(parsedTlsPort) ? undefined : parsedTlsPort,
      http_port: Number.isNaN(parsedHttpPort) ? undefined : parsedHttpPort,
      colo: coloList,
      addr: localService.trim() || undefined,
      max_sticky_slots: Number.isNaN(parsedSticky) ? undefined : parsedSticky,
    });

    setActionInProgress(false);
    if (res.success) {
      onNotify('启动成功');
    } else {
      onNotify(res.error ? `启动失败：${res.error}` : '启动失败');
    }
  };

  const handleStopClick = async () => {
    if (actionInProgress) return;
    setActionInProgress(true);
    const res = await onStop();
    setActionInProgress(false);
    if (res.success) {
      onNotify('停止成功');
    } else {
      onNotify(res.error ? `停止失败：${res.error}` : '停止失败');
    }
  };

  const primaryCount = status?.primary_count ?? 0;
  const primaryTarget = status?.primary_target ?? 0;
  const backupCount = status?.backup_count ?? 0;
  const backupTarget = status?.backup_target ?? 0;
  const stickyCount = status?.sticky_ips.length ?? 0;
  const uptime = status?.running ? status.uptime_secs : 0;

  const progressPct = (count: number, target: number) =>
    target > 0 ? Math.min(100, Math.max(0, (count / target) * 100)) : 0;

  return (
    <div className="config-panel">
      <div className={`config-form-section${compact ? ' compact' : ''}`}>
        {/* File Picker Field */}
        <div>
          <div className="file-row">
            <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
              <legend>测速文件</legend>
              <div className="outlined-input-row">
                <input
                  className="outlined-input"
                  type="text"
                  value={speedTestFile}
                  disabled={!enabled}
                  onChange={(e) => {
                    setIpContent(null);
                    setSpeedTestFile(e.target.value);
                  }}
                />
                {ipContent !== null && <span className="file-loaded-badge">已从文件加载</span>}
              </div>
            </fieldset>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt"
              style={{ display: 'none' }}
              onChange={handleFileChange}
            />
            <button
              type="button"
              className="icon-btn-folder"
              title="选择文件"
              disabled={!enabled}
              onClick={() => fileInputRef.current?.click()}
            >
              <FolderOpen size={18} />
            </button>
          </div>

          <button
            type="button"
            className="manual-toggle-row"
            onClick={() => setShowManualInput((prev) => !prev)}
          >
            <Pencil
              size={14}
              color={showManualInput ? 'var(--color-primary)' : 'var(--text-secondary)'}
            />
            <span>{manualIps.length} 行</span>
            <span className="manual-toggle-spacer" />
            {showManualInput ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </button>

          {showManualInput && (
            <div style={{ marginTop: 6 }}>
              <textarea
                className="manual-textarea"
                rows={4}
                readOnly={!enabled}
                value={manualInput}
                placeholder="每行输入一个 IP 或 CIDR，例如 172.64.0.0/13"
                onChange={(e) => setManualInput(e.target.value)}
              />
            </div>
          )}
        </div>

        {/* 2-Column Fields */}
        <div className={canFitTwo ? 'form-grid-two' : 'form-grid-one'}>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>延迟上限 (ms)</legend>
            <input
              className="outlined-input"
              type="number"
              value={delayLimit}
              disabled={!enabled}
              onChange={(e) => setDelayLimit(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>丢包率上限</legend>
            <input
              className="outlined-input"
              type="number"
              step="0.01"
              value={tlr}
              disabled={!enabled}
              onChange={(e) => setTlr(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>测速并发</legend>
            <input
              className="outlined-input"
              type="number"
              value={maxConcurrency}
              disabled={!enabled}
              onChange={(e) => setMaxConcurrency(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>数据中心</legend>
            <input
              className="outlined-input"
              type="text"
              value={dataCenter}
              disabled={!enabled}
              onChange={(e) => setDataCenter(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>负载数量</legend>
            <input
              className="outlined-input"
              type="number"
              value={loadCount}
              disabled={!enabled}
              onChange={(e) => setLoadCount(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>最大负载槽数</legend>
            <input
              className="outlined-input"
              type="number"
              value={maxStickySlots}
              disabled={!enabled}
              onChange={(e) => setMaxStickySlots(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>TLS 端口</legend>
            <input
              className="outlined-input"
              type="number"
              value={tlsPort}
              disabled={!enabled}
              onChange={(e) => setTlsPort(e.target.value)}
            />
          </fieldset>
          <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
            <legend>HTTP 端口</legend>
            <input
              className="outlined-input"
              type="number"
              value={httpPort}
              disabled={!enabled}
              onChange={(e) => setHttpPort(e.target.value)}
            />
          </fieldset>
        </div>

        <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
          <legend>测速地址</legend>
          <input
            className="outlined-input"
            type="text"
            value={testAddress}
            disabled={!enabled}
            onChange={(e) => setTestAddress(e.target.value)}
          />
        </fieldset>

        <fieldset className={`outlined-field${!enabled ? ' disabled' : ''}`}>
          <legend>本地服务</legend>
          <input
            className="outlined-input"
            type="text"
            value={localService}
            disabled={!enabled}
            onChange={(e) => setLocalService(e.target.value)}
          />
        </fieldset>

        {/* Action Button */}
        {!connected ? (
          <div className="waiting-conn-text">等待连接...</div>
        ) : isRunning ? (
          <button
            type="button"
            className="action-btn stop"
            disabled={actionInProgress}
            onClick={handleStopClick}
          >
            {actionInProgress ? (
              <span className="spinner" />
            ) : (
              <Square size={14} fill="currentColor" />
            )}
            <span>{actionInProgress ? '停止中...' : '停止'}</span>
          </button>
        ) : (
          <button
            type="button"
            className="action-btn start"
            disabled={actionInProgress}
            onClick={handleStartClick}
          >
            {actionInProgress ? (
              <span className="spinner" />
            ) : (
              <Play size={15} fill="currentColor" />
            )}
            <span>{actionInProgress ? '启动中...' : '启动'}</span>
          </button>
        )}

        {/* Status Card */}
        <div className="status-card">
          <div
            className={`status-bar ${
              isRunning ? 'running' : connected ? 'ready' : 'offline'
            }`}
          >
            {isRunning ? (
              <>
                <PlayCircle size={16} />
                <span className="tabular-nums">{formatUptime(uptime)}</span>
              </>
            ) : connected ? (
              <>
                <PauseCircle size={16} />
                <span>已就绪</span>
              </>
            ) : (
              <>
                <AlertTriangle size={16} />
                <span>未就绪</span>
              </>
            )}
          </div>
          <div className="status-bars-body">
            <div className="queue-row">
              <Server size={16} color="var(--color-ok)" />
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${progressPct(primaryCount, primaryTarget)}%`,
                    backgroundColor: 'var(--color-ok)',
                  }}
                />
              </div>
              <span className="queue-count tabular-nums">
                {primaryCount}/{primaryTarget}
              </span>
            </div>

            <div className="queue-row">
              <Cloud size={16} color="var(--color-info)" />
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${progressPct(backupCount, backupTarget)}%`,
                    backgroundColor: 'var(--color-info)',
                  }}
                />
              </div>
              <span className="queue-count tabular-nums">
                {backupCount}/{backupTarget}
              </span>
            </div>

            <div className="queue-row">
              <Pin size={16} color="var(--color-accent)" />
              <div className="progress-track">
                <div
                  className="progress-fill"
                  style={{
                    width: `${progressPct(stickyCount, primaryTarget)}%`,
                    backgroundColor: 'var(--color-accent)',
                  }}
                />
              </div>
              <span className="queue-count tabular-nums">
                {stickyCount}/{primaryTarget}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Log Panel */}
      <div className={`log-panel${compact ? ' compact' : ''}`}>
        <div className="log-header">
          <FileText size={14} color="var(--text-secondary)" />
          <span className="log-title">日志</span>
          <span className="log-spacer" />
          <span className="log-count tabular-nums">{logs.length}/500</span>
          <button
            type="button"
            className="log-clear-btn"
            title="清空日志"
            onClick={() => {
              void onClearLogs();
            }}
          >
            <Trash2 size={15} />
          </button>
        </div>
        <div className="log-list">
          {logs.length === 0 ? (
            <div className="log-empty">暂无日志</div>
          ) : (
            logs.map((entry, idx) => {
              const lvl = entry.level.toUpperCase();
              const lvlClass = lvl === 'ERROR' ? 'error' : lvl === 'WARN' ? 'warn' : 'info';
              return (
                <div className="log-item" key={`${idx}-${entry.timestamp}`}>
                  <span className="log-time tabular-nums">{entry.timestamp}</span>
                  <span className={`log-badge ${lvlClass}`}>{entry.level.padEnd(5, ' ')}</span>
                  <span className="log-msg" title={entry.message}>
                    {entry.message}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
