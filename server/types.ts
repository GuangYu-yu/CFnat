export const GLOBAL_CONFIG = {
  sampleWindow: 50,
  alpha: 2.0 / (50.0 + 1.0),
  evictThreshold: Math.floor(50 * 0.4), // 20
  maxBackupTarget: 10,
  pingTimes: 4,
  healthCheckConcurrency: 2,
  healthCheckIntervalMs: 25_000,
  warmingDurationMs: 60_000,
  stickyBaseIntervalMs: 10_000,
  stickyIncrementIntervalMs: 5_000,
  stickySlotTtlMs: 15_000,
  stickySlotExpandIntervalMs: 10_000,
  requestTimeoutMs: 1800,
} as const;

export interface IpInfo {
  ip: string;
  colo: string | null;
  delay: number;
  loss: number;
  samples: number;
}

export interface StatusInfo {
  running: boolean;
  uptime_secs: number;
  health_check_interval: number;
  next_health_check: number;
  primary_count: number;
  primary_target: number;
  backup_count: number;
  backup_target: number;
  primary_ips: IpInfo[];
  backup_ips: IpInfo[];
  sticky_ips: string[];
}

export interface ServiceConfig {
  ip_file: string;
  http: string;
  delay_limit: number;
  tlr: number;
  ips: number;
  threads: number;
  tls_port: number;
  http_port: number;
  colo: string[] | null;
  addr: string;
  max_sticky_slots: number;
}

export interface StartRequest {
  ip_file?: string;
  ip_content?: string[];
  http?: string;
  delay_limit?: number;
  tlr?: number;
  ips?: number;
  threads?: number;
  tls_port?: number;
  http_port?: number;
  colo?: string[];
  addr?: string;
  max_sticky_slots?: number;
}

export interface ApiResponse {
  success: boolean;
  message: string;
}

export interface LogEntry {
  timestamp: string;
  level: string;
  message: string;
}

export type ErrorCategory = 'Validation' | 'Lifecycle' | 'Runtime';

export class ServiceError extends Error {
  category: ErrorCategory;

  constructor(category: ErrorCategory, message: string) {
    super(message);
    this.category = category;
    this.name = 'ServiceError';
  }

  static validation(message: string): ServiceError {
    return new ServiceError('Validation', message);
  }

  static lifecycle(message: string): ServiceError {
    return new ServiceError('Lifecycle', message);
  }

  static runtime(message: string): ServiceError {
    return new ServiceError('Runtime', message);
  }
}

export function createEmptyStatus(): StatusInfo {
  return {
    running: false,
    uptime_secs: 0,
    health_check_interval: Math.floor(GLOBAL_CONFIG.healthCheckIntervalMs / 1000),
    next_health_check: 0,
    primary_count: 0,
    primary_target: 0,
    backup_count: 0,
    backup_target: 0,
    primary_ips: [],
    backup_ips: [],
    sticky_ips: [],
  };
}

export function createDefaultConfig(): ServiceConfig {
  return {
    ip_file: 'ip.txt',
    http: 'http://cp.cloudflare.com/cdn-cgi/trace',
    delay_limit: 500,
    tlr: 0.1,
    ips: 10,
    threads: 16,
    tls_port: 443,
    http_port: 80,
    colo: null,
    addr: '127.6.6.6:1234',
    max_sticky_slots: 5,
  };
}
