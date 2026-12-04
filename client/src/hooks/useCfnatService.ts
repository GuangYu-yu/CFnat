import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConfigData, LogEntry, StartParams, StatusData } from '../types';

export function useCfnatService() {
  const [status, setStatus] = useState<StatusData | null>(null);
  const [config, setConfig] = useState<ConfigData | null>(null);
  const [connected, setConnected] = useState(false);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const disposedRef = useRef(false);

  const connectStream = useCallback(() => {
    if (disposedRef.current) return;
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    const es = new EventSource('/api/stream');
    eventSourceRef.current = es;

    es.onmessage = (event) => {
      if (disposedRef.current) return;
      try {
        const data = JSON.parse(event.data);
        if (data.status) setStatus(data.status as StatusData);
        if (data.config) setConfig(data.config as ConfigData);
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
      setStatus(null);

      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      const attempts = reconnectAttemptsRef.current;
      const delayMs = attempts >= 5 ? 15000 : 500 << attempts;
      reconnectAttemptsRef.current = attempts + 1;
      reconnectTimerRef.current = window.setTimeout(connectStream, delayMs);
    };
  }, []);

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
    async (params: StartParams): Promise<{ success: boolean; error: string | null }> => {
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
          if (data.success === true) {
            connectStream();
            await fetchConfig();
            await fetchLogs();
            return { success: true, error: null };
          }
          const msg = typeof data.message === 'string' && data.message ? data.message : null;
          setLastError(msg);
          await fetchLogs();
          return { success: false, error: msg };
        }
        const msg = `HTTP ${res.status}`;
        setLastError(msg);
        return { success: false, error: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setLastError(msg);
        return { success: false, error: msg };
      }
    },
    [connectStream, fetchConfig, fetchLogs],
  );

  const stopService = useCallback(async (): Promise<{ success: boolean; error: string | null }> => {
    setLastError(null);
    try {
      const res = await fetch('/api/stop', { method: 'POST' });
      if (res.ok) {
        const data = await res.json();
        if (data.success === true) {
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  running: false,
                  uptime_secs: 0,
                  primary_count: 0,
                  primary_target: 0,
                  backup_count: 0,
                  backup_target: 0,
                  primary_ips: [],
                  backup_ips: [],
                  sticky_ips: [],
                }
              : null,
          );
          connectStream();
          await fetchLogs();
          return { success: true, error: null };
        }
        const msg = typeof data.message === 'string' && data.message ? data.message : null;
        setLastError(msg);
        return { success: false, error: msg };
      }
      const msg = `HTTP ${res.status}`;
      setLastError(msg);
      return { success: false, error: msg };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLastError(msg);
      return { success: false, error: msg };
    }
  }, [connectStream, fetchLogs]);

  useEffect(() => {
    disposedRef.current = false;
    connectStream();
    fetchLogs();

    const logInterval = window.setInterval(fetchLogs, 2000);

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
  }, [connectStream, fetchLogs]);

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
