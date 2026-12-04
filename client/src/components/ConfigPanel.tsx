import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Box,
  Building2,
  Fingerprint,
  FolderOpen,
  Gauge,
  Globe,
  List,
  Network,
  Play,
  RefreshCw,
  Scale,
  Server,
  SlidersHorizontal,
  Square,
  Timer,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import type { ConfigData, LogEntry, StartParams } from '../types';

interface ConfigPanelProps {
  config: ConfigData | null;
  isRunning: boolean;
  logs: LogEntry[];
  greenThreshold: number;
  redThreshold: number;
  configCollapsed: boolean;
  logCollapsed: boolean;
  onToggleConfig: () => void;
  onToggleLog: () => void;
  onThresholdsChange: (green: number, red: number) => void;
  onStart: (params: StartParams) => Promise<{ success: boolean; message: string }>;
  onStop: () => Promise<{ success: boolean; message: string }>;
  onClearLogs: () => Promise<boolean>;
  onNotify: (message: string) => void;
  onTlsPortChange?: (port: number) => void;
}

export const ConfigPanel: React.FC<ConfigPanelProps> = ({
  config,
  isRunning,
  logs,
  greenThreshold,
  redThreshold,
  configCollapsed,
  logCollapsed,
  onToggleConfig,
  onToggleLog,
  onThresholdsChange,
  onStart,
  onStop,
  onClearLogs,
  onNotify,
  onTlsPortChange,
}) => {
  const [ipFile, setIpFile] = useState('');
  const [ipText, setIpText] = useState('');
  const [httpUrl, setHttpUrl] = useState('http://cp.cloudflare.com/cdn-cgi/trace');
  const [colo, setColo] = useState('');
  const [delayLimit, setDelayLimit] = useState('300');
  const [tlrPct, setTlrPct] = useState('5.0');
  const [threads, setThreads] = useState('8');
  const [ips, setIps] = useState('10');
  const [tlsPort, setTlsPort] = useState('443');
  const [httpPort, setHttpPort] = useState('80');
  const [addr, setAddr] = useState('127.6.6.6:1234');
  const [maxStickySlots, setMaxStickySlots] = useState('5');
  const [greenInput, setGreenInput] = useState(String(greenThreshold));
  const [redInput, setRedInput] = useState(String(redThreshold));

  const [actionBusy, setActionBusy] = useState(false);

  const cfgLoadedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!config || cfgLoadedRef.current) return;
    cfgLoadedRef.current = true;
    setIpFile(config.ip_file ?? '');
    setHttpUrl(config.http ?? 'http://cp.cloudflare.com/cdn-cgi/trace');
    setDelayLimit(String(config.delay_limit ?? 500));
    setTlrPct(config.tlr != null ? (config.tlr * 100).toFixed(1) : '10.0');
    setIps(String(config.ips ?? 10));
    setThreads(String(config.threads ?? 16));
    setTlsPort(String(config.tls_port ?? 443));
    setHttpPort(String(config.http_port ?? 80));
    setMaxStickySlots(String(config.max_sticky_slots ?? 5));
    setAddr(config.addr ?? '127.6.6.6:1234');
    setColo((config.colo ?? []).join(','));
    onTlsPortChange?.(config.tls_port ?? 443);
  }, [config, onTlsPortChange]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  const ipCount = useMemo(
    () =>
      ipText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.length > 0).length,
    [ipText],
  );

  const buildStartParams = (): StartParams => {
    const ipc = ipText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const coloList = colo
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const parsedTlr = Number.parseFloat(tlrPct);
    const tlrNormalized = Number.isNaN(parsedTlr)
      ? 0.05
      : Math.min(1, Math.max(0, parsedTlr / 100));

    const parseIntOrUndef = (v: string) => {
      const n = Number.parseInt(v, 10);
      return Number.isNaN(n) ? undefined : n;
    };

    return {
      ip_file: ipFile.trim() || undefined,
      ip_content: ipc.length > 0 ? ipc : undefined,
      http: httpUrl.trim() || undefined,
      delay_limit: parseIntOrUndef(delayLimit),
      tlr: tlrNormalized,
      ips: parseIntOrUndef(ips),
      threads: parseIntOrUndef(threads),
      tls_port: parseIntOrUndef(tlsPort),
      http_port: parseIntOrUndef(httpPort),
      colo: coloList,
      addr: addr.trim() || undefined,
      max_sticky_slots: parseIntOrUndef(maxStickySlots),
    };
  };

  const handleStart = async () => {
    setActionBusy(true);
    const res = await onStart(buildStartParams());
    setActionBusy(false);
    onNotify(res.message || '请求完毕');
  };

  const handleStop = async () => {
    setActionBusy(true);
    const res = await onStop();
    setActionBusy(false);
    onNotify(res.message || '请求完毕');
  };

  const handleRestartAndApply = async () => {
    setActionBusy(true);
    if (isRunning) {
      await onStop();
    }
    const res = await onStart(buildStartParams());
    setActionBusy(false);
    onNotify(res.message || '请求完毕');
  };

  const handleUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const text = await f.text();
      setIpText(text);
      setIpFile(f.name);
    } catch {
      onNotify('文件读取失败');
    }
  };

  const handleThresholdUpdate = (nextGStr: string, nextRStr: string) => {
    setGreenInput(nextGStr);
    setRedInput(nextRStr);
    const g = Number.parseInt(nextGStr, 10) || 350;
    let y = Number.parseInt(nextRStr, 10) || 900;
    if (y < g) y = g;
    onThresholdsChange(g, y);
  };

  const latestLogMsg = logs.length > 0 ? logs[logs.length - 1].message : '';

  return (
    <div className="col-left">
      {/* 服务配置 Card */}
      <div className={`card${configCollapsed ? ' collapsed' : ''}`}>
        <div className="chd" onClick={onToggleConfig}>
          <span className="chd-title">
            <SlidersHorizontal size={16} className="chd-icon" />
            <span>服务配置</span>
          </span>
          <div
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            <button
              type="button"
              className={`btn ${isRunning ? 'btn-d' : 'btn-p'}`}
              style={{ padding: '4px 14px', fontSize: 12, width: 'auto' }}
              disabled={actionBusy}
              onClick={() => (isRunning ? void handleStop() : void handleStart())}
            >
              {isRunning ? <Square size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />}
              <span>{isRunning ? '停止' : '启动'}</span>
            </button>
          </div>
        </div>

        {!configCollapsed && (
          <div className="fg">
            <div className="fld fw">
              <label>
                <FolderOpen size={12} />
                <span>测速文件 / 手动输入</span>
              </label>
              <div className="fr">
                <input
                  value={ipFile}
                  placeholder="文件路径或留空 手动IP优先"
                  onChange={(e) => setIpFile(e.target.value)}
                />
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="text/*,.txt"
                  style={{ display: 'none' }}
                  onChange={handleUploadChange}
                />
                <button
                  type="button"
                  className="bic"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload size={13} />
                  <span>上传</span>
                </button>
              </div>
            </div>

            <div className="fld fw">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                <label style={{ marginBottom: 0 }}>
                  <List size={12} />
                  <span>IP列表 (每行一个)</span>
                </label>
                <span className="badge tabular-nums">{ipCount} 个</span>
              </div>
              <textarea
                value={ipText}
                placeholder={'1.1.1.1\n104.16.132.229\n172.64.0.0/13'}
                onChange={(e) => setIpText(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Globe size={12} />
                <span>测速地址</span>
              </label>
              <input
                value={httpUrl}
                placeholder="http://cp.cloudflare.com/cdn-cgi/trace"
                onChange={(e) => setHttpUrl(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Building2 size={12} />
                <span>数据中心</span>
              </label>
              <input
                value={colo}
                placeholder="SJC,LAX"
                onChange={(e) => setColo(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Timer size={12} />
                <span>延迟</span>
              </label>
              <input
                type="number"
                value={delayLimit}
                placeholder="ms"
                onChange={(e) => setDelayLimit(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Box size={12} />
                <span>丢包率(%)</span>
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step={0.1}
                value={tlrPct}
                onChange={(e) => setTlrPct(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Gauge size={12} />
                <span>测速并发</span>
              </label>
              <input
                type="number"
                value={threads}
                onChange={(e) => setThreads(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Scale size={12} />
                <span>负载数量</span>
              </label>
              <input
                type="number"
                value={ips}
                onChange={(e) => setIps(e.target.value)}
              />
            </div>

            <div className="fld">
              <label>
                <Fingerprint size={12} />
                <span>TLS端口</span>
              </label>
              <input
                type="number"
                value={tlsPort}
                onChange={(e) => {
                  setTlsPort(e.target.value);
                  const n = Number.parseInt(e.target.value, 10);
                  if (!Number.isNaN(n)) onTlsPortChange?.(n);
                }}
              />
            </div>

            <div className="fld">
              <label>
                <Network size={12} />
                <span>HTTP端口</span>
              </label>
              <input
                type="number"
                value={httpPort}
                onChange={(e) => setHttpPort(e.target.value)}
              />
            </div>

            <div className="fld fw">
              <div className="two-col-inline">
                <div>
                  <label>
                    <Server size={12} />
                    <span>本地服务器</span>
                  </label>
                  <input value={addr} onChange={(e) => setAddr(e.target.value)} />
                </div>
                <div>
                  <label>
                    <Archive size={12} />
                    <span>最大负载槽</span>
                  </label>
                  <input
                    type="number"
                    value={maxStickySlots}
                    onChange={(e) => setMaxStickySlots(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="fld fw">
              <label>
                <Timer size={12} />
                <span>延迟阈值</span>
              </label>
              <div className="thg">
                <span>绿 ≤</span>
                <input
                  type="number"
                  value={greenInput}
                  placeholder="ms"
                  onChange={(e) => handleThresholdUpdate(e.target.value, redInput)}
                />
                <span style={{ marginLeft: 8 }}>红 ≥</span>
                <input
                  type="number"
                  value={redInput}
                  placeholder="ms"
                  onChange={(e) => handleThresholdUpdate(greenInput, e.target.value)}
                />
              </div>
            </div>

            <div className="acts fw">
              <button
                type="button"
                className={`btn ${isRunning ? 'btn-d' : 'btn-p'}`}
                disabled={actionBusy}
                onClick={() => (isRunning ? void handleStop() : void handleStart())}
              >
                {isRunning ? <Square size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
                <span>{isRunning ? '停止' : '启动'}</span>
              </button>
              <button
                type="button"
                className="btn btn-o"
                disabled={actionBusy}
                onClick={() => void handleRestartAndApply()}
              >
                <RefreshCw size={14} />
                <span>重启并应用</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* 运行日志 Card */}
      <div className={`card${logCollapsed ? ' collapsed' : ''}`}>
        <div className="chd" onClick={onToggleLog}>
          <span className="chd-title">
            <Terminal size={16} className="chd-icon" />
            <span>运行日志</span>
          </span>
          {logCollapsed && (
            <div className="t-el" title={latestLogMsg}>
              {latestLogMsg}
            </div>
          )}
        </div>

        {!logCollapsed && (
          <div className="lgc">
            <div className="lgh">
              <span>最新事件 ({logs.length}/500)</span>
              <button
                type="button"
                className="bic"
                style={{ padding: '4px 12px' }}
                onClick={() => {
                  void onClearLogs();
                }}
              >
                <Trash2 size={13} />
                <span>清空</span>
              </button>
            </div>
            <div className="lg" ref={logBoxRef}>
              {logs.length === 0 ? (
                <div className="lge-row" style={{ color: 'var(--t2)' }}>
                  暂无日志
                </div>
              ) : (
                logs.map((entry, idx) => {
                  const lvl = entry.level.toUpperCase();
                  const lvlClass = lvl === 'ERROR' ? 'lgerr' : lvl === 'WARN' ? 'lgw' : 'lgi';
                  return (
                    <div className="lge-row" key={`${idx}-${entry.timestamp}`}>
                      <span className="lgt tabular-nums">{entry.timestamp}</span>
                      <span className={lvlClass}>[{entry.level}]</span>
                      <span>{entry.message}</span>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
