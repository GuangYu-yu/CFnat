export interface IpInfo {
  ip: string;
  colo: string | null;
  delay: number;
  loss: number;
  samples: number;
}

export interface StatusData {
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

export interface ConfigData {
  addr: string;
  delay_limit: number;
  tlr: number;
  ips: number;
  threads: number;
  tls_port: number;
  http_port: number;
  colo: string[] | null;
  http: string;
  ip_file: string;
  max_sticky_slots: number;
}

export interface LogEntry {
  timestamp: string;
  level: string;
  message: string;
}

export interface StartParams {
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
