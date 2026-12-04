import fs from 'node:fs';
import type net from 'node:net';
import { IpPool } from './ip.ts';
import { LoadBalancer } from './loadbalancer.ts';
import { parseUrl, runContinuousHttping } from './httping.ts';
import { bindTcpListener, ConnectionRegistry, parseSocketAddr, runForward } from './forward.ts';
import { getLogBuffer, pushLog, resetStartTime } from './log.ts';
import {
  createDefaultConfig,
  createEmptyStatus,
  GLOBAL_CONFIG,
  ServiceError,
  type ServiceConfig,
  type StartRequest,
  type StatusInfo,
} from './types.ts';

type Phase = 'Stopped' | 'Starting' | 'Running' | 'Stopping';

interface ServiceInstance {
  abortController: AbortController;
  lb: LoadBalancer;
  registry: ConnectionRegistry;
  startTimeMs: number;
  tasks: Promise<void>[];
  forwardFault: string | null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

export class ServiceState {
  private phase: Phase = 'Stopped';
  private instance: ServiceInstance | null = null;
  private config: ServiceConfig = createDefaultConfig();

  isRunning(): boolean {
    return this.phase === 'Running' && this.instance !== null;
  }

  getConfig(): ServiceConfig {
    return {
      ...this.config,
      colo: this.config.colo ? [...this.config.colo] : null,
    };
  }

  updateConfig(newConfig: ServiceConfig): void {
    this.config = {
      ...newConfig,
      colo: newConfig.colo ? [...newConfig.colo] : null,
    };
  }

  applyOverrides(req: StartRequest): ServiceConfig {
    const next = this.getConfig();
    if (req.ip_file !== undefined) next.ip_file = req.ip_file;
    if (req.http !== undefined) next.http = req.http;
    if (req.delay_limit !== undefined && Number.isFinite(req.delay_limit)) {
      next.delay_limit = clamp(Math.trunc(req.delay_limit), 1, 2000);
    }
    if (req.tlr !== undefined && Number.isFinite(req.tlr)) {
      next.tlr = clamp(req.tlr, 0.0, 1.0);
    }
    if (req.ips !== undefined && Number.isFinite(req.ips)) {
      next.ips = clamp(Math.trunc(req.ips), 1, 128);
    }
    if (req.threads !== undefined && Number.isFinite(req.threads)) {
      next.threads = clamp(Math.trunc(req.threads), 1, 1024);
    }
    if (req.tls_port !== undefined && Number.isFinite(req.tls_port)) {
      next.tls_port = Math.trunc(req.tls_port);
    }
    if (req.http_port !== undefined && Number.isFinite(req.http_port)) {
      next.http_port = Math.trunc(req.http_port);
    }
    if (req.colo !== undefined) {
      const cleaned = req.colo.map((c) => c.trim()).filter(Boolean);
      next.colo = cleaned.length > 0 ? cleaned : null;
    }
    if (req.addr !== undefined) next.addr = req.addr.trim();
    if (req.max_sticky_slots !== undefined && Number.isFinite(req.max_sticky_slots)) {
      next.max_sticky_slots = clamp(Math.trunc(req.max_sticky_slots), 1, 32);
    }
    this.updateConfig(next);
    return next;
  }

  validateConfig(cfg: ServiceConfig): void {
    if (cfg.tls_port <= 0 || cfg.tls_port > 65535 || cfg.http_port <= 0 || cfg.http_port > 65535) {
      throw ServiceError.validation(
        `端口必须为 1..=65535（tls_port=${cfg.tls_port}, http_port=${cfg.http_port}）`,
      );
    }
    if (!parseUrl(cfg.http)) {
      throw ServiceError.validation(`测速地址无效（需包含 scheme 与 host）: ${cfg.http}`);
    }
    try {
      parseSocketAddr(cfg.addr);
    } catch {
      throw ServiceError.validation(`本地监听地址无效: ${cfg.addr}`);
    }
  }

  buildFullStatus(): StatusInfo {
    if (this.phase !== 'Running' || !this.instance) {
      return createEmptyStatus();
    }
    const inst = this.instance;
    if (inst.forwardFault !== null) {
      return createEmptyStatus();
    }

    const lb = inst.lb;
    const primaryBackends = lb.getPrimaryBackends();
    const backupBackends = lb.getBackupBackends();

    return {
      running: true,
      uptime_secs: Math.max(0, Math.floor((Date.now() - inst.startTimeMs) / 1000)),
      health_check_interval: Math.floor(GLOBAL_CONFIG.healthCheckIntervalMs / 1000),
      next_health_check: lb.getNextHealthCheckSecs(),
      primary_count: lb.getPrimaryCount(),
      primary_target: lb.primaryTarget,
      backup_count: lb.getBackupCount(),
      backup_target: lb.backupTarget,
      primary_ips: primaryBackends.map((b) => ({
        ip: b.ip,
        colo: b.getColo(),
        delay: b.getAvgDelay(),
        loss: b.getLossRate(),
        samples: b.getSampleCount(),
      })),
      backup_ips: backupBackends.map((b) => ({
        ip: b.ip,
        colo: b.getColo(),
        delay: b.getAvgDelay(),
        loss: b.getLossRate(),
        samples: b.getSampleCount(),
      })),
      sticky_ips: lb.getStickyIps(),
    };
  }

  async startWithIps(ipFile?: string, ipContent?: string[]): Promise<void> {
    if (this.phase === 'Starting') throw ServiceError.lifecycle('服务正在启动');
    if (this.phase === 'Running') throw ServiceError.lifecycle('服务已在运行');
    if (this.phase === 'Stopping') throw ServiceError.lifecycle('服务正在停止');

    this.phase = 'Starting';
    try {
      const config = this.getConfig();
      this.validateConfig(config);

      const allIps: string[] = [];
      const hasInlineContent = Boolean(ipContent && ipContent.length > 0);
      if (ipFile && ipFile.trim().length > 0) {
        const trimmedPath = ipFile.trim();
        if (fs.existsSync(trimmedPath) || !hasInlineContent) {
          try {
            const raw = fs.readFileSync(trimmedPath, 'utf-8');
            for (const line of raw.split(/\r?\n/)) {
              const trimmed = line.trim();
              if (trimmed) allIps.push(trimmed);
            }
          } catch (err) {
            pushLog('WARN', `IP 文件打开失败: ${ipFile} (${(err as Error).message})`);
          }
        }
      }

      if (ipContent && ipContent.length > 0) {
        allIps.push(...ipContent);
      }

      let ipPool = new IpPool(allIps);
      if (ipPool.totalCount() === 0) {
        if (ipFile && ipFile.trim().length > 0) {
          throw ServiceError.validation(`IP 文件 ${ipFile} 未提供有效 IP`);
        }
        if (ipContent && ipContent.length > 0) {
          throw ServiceError.validation('填入的 IP 中没有有效条目');
        }
        ipPool = IpPool.fromFile(config.ip_file);
        if (ipPool.totalCount() === 0) {
          throw ServiceError.validation('未找到有效的 IP');
        }
      }

      await this.finishStart(config, ipPool);
    } catch (err) {
      this.phase = 'Stopped';
      throw err;
    }
  }

  private async finishStart(config: ServiceConfig, ipPool: IpPool): Promise<void> {
    let listener: net.Server;
    try {
      listener = await bindTcpListener(config.addr);
    } catch (err) {
      throw ServiceError.runtime(`端口 ${config.addr} 无法绑定：${(err as Error).message}`);
    }

    resetStartTime();
    getLogBuffer().clear();

    const abortController = new AbortController();
    const lb = new LoadBalancer(config.ips)
      .withDelayThreshold(config.delay_limit)
      .withLossThreshold(config.tlr)
      .withHealthCheckUrl(config.http)
      .withPorts(config.tls_port, config.http_port)
      .withTimeout(GLOBAL_CONFIG.requestTimeoutMs)
      .withColoFilter(config.colo)
      .withMaxStickySlots(config.max_sticky_slots);

    const registry = new ConnectionRegistry();
    const inst: ServiceInstance = {
      abortController,
      lb,
      registry,
      startTimeMs: Date.now(),
      tasks: [],
      forwardFault: null,
    };

    const httpingTask = runContinuousHttping(
      ipPool,
      lb,
      config.http,
      {
        tlsPort: config.tls_port,
        httpPort: config.http_port,
        timeoutMs: GLOBAL_CONFIG.requestTimeoutMs,
        delayLimit: config.delay_limit,
        coloFilter: config.colo,
        threads: config.threads,
      },
      abortController.signal,
    );

    const bgTasks = lb.startBackgroundTasks(abortController.signal);
    const forwardTask = runForward(
      listener,
      lb,
      config.tls_port,
      config.http_port,
      registry,
      abortController.signal,
      (reason) => {
        if (inst.forwardFault === null) {
          inst.forwardFault = reason;
        }
      },
    );

    inst.tasks = [httpingTask, ...bgTasks, forwardTask];
    this.instance = inst;
    this.phase = 'Running';
  }

  async stop(): Promise<void> {
    if (this.phase === 'Stopping') throw ServiceError.lifecycle('服务正在停止');
    if (this.phase === 'Starting') throw ServiceError.lifecycle('服务正在启动');
    if (this.phase === 'Stopped' || !this.instance) throw ServiceError.lifecycle('服务未运行');

    const inst = this.instance;
    this.instance = null;
    this.phase = 'Stopping';

    inst.abortController.abort();
    inst.lb.stop();
    inst.registry.shutdownAll();

    await Promise.race([
      Promise.allSettled(inst.tasks),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);

    this.phase = 'Stopped';
    pushLog('INFO', '服务已停止');
  }
}
