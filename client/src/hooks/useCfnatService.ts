import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfigData, LogEntry, StartParams, StatusData } from '../types';

const LAST_STATUS_KEY = 'cfnat-last';

function readCachedStatus(): StatusData | null {
  try {
    const raw = localStorage.getItem(LAST_STATUS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StatusData;
    return { ...parsed, running: false };
  } catch {
    return null;
  }
}

export function useCfnatService() {
  const [status, setStatus] = useState<StatusData | null>(() => readCachedStatus());
  const [config, setConfig] = useState<ConfigData | null>(null);
  const [connected, setConnected] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const disposedRef = useRef(false);
  const isRunningRef = useRef(false);

  const applyStatusUpdate = useCallback((incoming: StatusData) => {
    if (incoming.running) {
      isRunningRef.current = true;
      try {
        localStorage.setItem(LAST_STATUS_KEY, JSON.stringify(incoming));
      } catch {
        // ignore storage quota errors
      }
      setStatus(incoming);
    } else {
      isRunningRef.current = false;
      const cached = readCachedStatus();
      if (cached) {
        setStatus({
          ...cached,
          running: false,
          health_check_interval: incoming.health_check_interval,
        });
      } else {
        setStatus(incoming);
      }
    }
  }, []);

  const connectStream = useCallback(() => {
    if (disposedRef.current) return;
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    const es = new EventSource('/api/stream');
    eventSourceRef.current = es;

    es.onopen = () => {
      if (disposedRef.current) return;
      setConnected(true);
      reconnectAttemptsRef.current = 0;
    };

    es.onmessage = (event) => {
      if (disposedRef.current) return;
      try {
        const data = JSON.parse(event.data);
        if (data.status) applyStatusUpdate(data.status as StatusData);
        if (data.config && !isRunningRef.current) {
          setConfig(data.config as ConfigData);
        }
        setConnected(true);
        reconnectAttemptsRef.current = 0;
      } catch {
        // ignore parse errors
      }
    };

    es.onerror = () => {
      if (disposedRef.current) return;
      es.close();
      eventSourceRef.current = null;
      setConnected(false);

      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      const attempts = reconnectAttemptsRef.current;
      const delayMs = attempts >= 5 ? 15000 : 500 << attempts;
      reconnectAttemptsRef.current = attempts + 1;
      reconnectTimerRef.current = window.setTimeout(connectStream, delayMs);
    };
  }, [applyStatusUpdate]);

  const fetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/config');
      if (res.ok) {
        const data = (await res.json()) as ConfigData;
        setConfig(data);
        setConnected(true);
      }
    } catch {
      // handled by SSE
    }
  }, []);

  const fetchLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/logs');
      if (res.ok) {
        const data = (await res.json()) as LogEntry[];
        setLogs(data);
      }
    } catch {
      // ignore
    }
  }, []);

  const clearLogs = useCallback(async (): Promise<boolean> => {
    try {
      const res = await fetch('/api/logs/clear', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        await fetchLogs();
        return data.success === true;
      }
      return false;
    } catch {
      return false;
    }
  }, [fetchLogs]);

  const startService = useCallback(
    async (params: StartParams): Promise<{ success: boolean; message: string }> => {
      setLastError(null);
      try {
        const cleanedBody: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(params)) {
          if (val !== undefined && val !== null) {
            cleanedBody[key] = val;
          }
        }
        const res = await fetch('/api/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(cleanedBody),
        });
        if (res.ok) {
          const data = await res.json();
          const message =
            typeof data.message === 'string' && data.message ? data.message : '请求完毕';
          if (data.success === true) {
            isRunningRef.current = true;
            setStatus((prev) =>
              prev
                ? { ...prev, running: true }
                : {
                    running: true,
                    uptime_secs: 0,
                    health_check_interval: 25,
                    next_health_check: 0,
                    primary_count: 0,
                    primary_target: params.ips ?? 10,
                    backup_count: 0,
                    backup_target: 0,
                    primary_ips: [],
                    backup_ips: [],
                    sticky_ips: [],
                  },
            );
            connectStream();
            window.setTimeout(() => {
              void fetchConfig();
            }, 500);
            await fetchLogs();
            return { success: true, message };
          }
          setLastError(message);
          await fetchLogs();
          return { success: false, message };
        }
        const msg = `HTTP ${res.status}`;
        setLastError(msg);
        return { success: false, message: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '网络异常';
        setLastError(msg);
        return { success: false, message: msg };
      }
    },
    [connectStream, fetchConfig, fetchLogs],
  );

  const stopService = useCallback(async (): Promise<{ success: boolean; message: string }> => {
    setLastError(null);
    try {
      const res = await fetch('/api/stop', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        const message =
          typeof data.message === 'string' && data.message ? data.message : '请求完毕';
        if (data.success === true) {
          isRunningRef.current = false;
          setStatus((prev) => (prev ? { ...prev, running: false } : null));
          connectStream();
          await fetchLogs();
          return { success: true, message };
        }
        setLastError(message);
        return { success: false, message };
      }
      const msg = `HTTP ${res.status}`;
      setLastError(msg);
      return { success: false, message: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络异常';
      setLastError(msg);
      return { success: false, message: msg };
    }
  }, [connectStream, fetchLogs]);

  useEffect(() => {
    disposedRef.current = false;
    void fetchConfig();
    connectStream();
    void fetchLogs();

    const logInterval = window.setInterval(fetchLogs, 3000);

    return () => {
      disposedRef.current = true;
      window.clearInterval(logInterval);
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, [connectStream, fetchConfig, fetchLogs]);

  return {
    status,
    config,
    connected,
    isRunning: status?.running ?? false,
    logs,
    lastError,
    startService,
    stopService,
    fetchLogs,
    clearLogs,
  };
}
