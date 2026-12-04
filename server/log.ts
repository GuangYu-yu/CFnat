import type { LogEntry } from './types.ts';

const MAX_LOG_ENTRIES = 500;

let startTimeMs: number | null = null;

function formatTime(): string {
  if (startTimeMs === null) {
    startTimeMs = Date.now();
  }
  const totalSecs = Math.max(0, Math.floor((Date.now() - startTimeMs) / 1000));
  const hours = Math.floor(totalSecs / 3600);
  const mins = Math.floor((totalSecs % 3600) / 60);
  const secs = totalSecs % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function resetStartTime(): void {
  startTimeMs = Date.now();
}

export class LogBuffer {
  private logs: LogEntry[] = [];

  push(level: string, message: string): void {
    const entry: LogEntry = {
      timestamp: formatTime(),
      level,
      message,
    };
    if (this.logs.length >= MAX_LOG_ENTRIES) {
      this.logs.shift();
    }
    this.logs.push(entry);
  }

  getAll(): LogEntry[] {
    return [...this.logs];
  }

  clear(): void {
    this.logs = [];
  }
}

const logBuffer = new LogBuffer();

export function getLogBuffer(): LogBuffer {
  return logBuffer;
}

export function pushLog(level: string, message: string): void {
  logBuffer.push(level, message);
}
