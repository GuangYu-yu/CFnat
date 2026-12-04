import { Backend } from './backend.ts';
import { httpPingMulti, parseUrl, type HttpingLoadBalancer, type PingConfig, type PingResultDetail } from './httping.ts';
import { pushLog } from './log.ts';
import { GLOBAL_CONFIG } from './types.ts';

const MAX_CONSECUTIVE_FAILURES = 3;
const PRIMARY_CHECK_INTERVAL_MULT = 4;
const HALF_TARGET_DIVISOR = 2.0;
const MIN_BACKUP_TARGET = 2;
const DEFAULT_MAX_STICKY_SLOTS = 5;

interface StickySlot {
  backend: Backend;
  lastSwitchMs: number;
  lastAccessMs: number;
  intervalMs: number;
}

export class LoadBalancer implements HttpingLoadBalancer {
  private primary: Backend[] = [];
  private backup: Backend[] = [];
  private ipSet = new Set<string>();
  private primaryIndex = 0;
  readonly primaryTarget: number;
  readonly backupTarget: number;
  readonly minActiveTarget: number;
  private healthCheckUrl = '';
  private tlsPort = 443;
  private httpPort = 80;
  private timeoutMs = 2000;
  private delayThreshold = 0;
  private lossThreshold = 0;
  private coloFilter: string[] | null = null;
  private stickySlots: StickySlot[] = [];
  private lastExpandMs = performance.now();
  private maxStickySlots = DEFAULT_MAX_STICKY_SLOTS;
  private nextHealthCheckWallMs = Date.now();
  private resumeWaiters: Array<() => void> = [];
  private stopped = false;

  constructor(primaryTarget: number) {
    this.primaryTarget = primaryTarget;
    const half = Math.ceil(primaryTarget / HALF_TARGET_DIVISOR);
    this.backupTarget = Math.max(MIN_BACKUP_TARGET, Math.min(GLOBAL_CONFIG.maxBackupTarget, half));
    this.minActiveTarget = half;
  }

  withDelayThreshold(v: number): this {
    this.delayThreshold = v;
    return this;
  }

  withLossThreshold(v: number): this {
    this.lossThreshold = v;
    return this;
  }

  withColoFilter(v: string[] | null): this {
    this.coloFilter = v;
    return this;
  }

  withHealthCheckUrl(url: string): this {
    this.healthCheckUrl = url;
    return this;
  }

  withPorts(tlsPort: number, httpPort: number): this {
    this.tlsPort = tlsPort;
    this.httpPort = httpPort;
    return this;
  }

  withTimeout(timeoutMs: number): this {
    this.timeoutMs = timeoutMs;
    return this;
  }

  withMaxStickySlots(maxStickySlots: number): this {
    this.maxStickySlots = maxStickySlots;
    return this;
  }

  contains(ip: string): boolean {
    return this.ipSet.has(ip);
  }

  primaryFull(): boolean {
    return this.primary.length >= this.primaryTarget;
  }

  backupFull(): boolean {
    return this.backup.length >= this.backupTarget;
  }

  shouldPause(): boolean {
    return this.primaryFull() && this.backupFull();
  }

  notifyResume(): void {
    const waiters = this.resumeWaiters.splice(0);
    for (const w of waiters) {
      w();
    }
  }

  waitForResume(signal: AbortSignal): Promise<void> {
    if (signal.aborted || this.stopped) return Promise.resolve();
    return new Promise((resolve) => {
      let resolved = false;
      const done = () => {
        if (resolved) return;
        resolved = true;
        signal.removeEventListener('abort', done);
        clearTimeout(safetyTimer);
        resolve();
      };
      // Safety fallback wakeup in case state changed concurrently
      const safetyTimer = setTimeout(done, 1000);
      this.resumeWaiters.push(done);
      signal.addEventListener('abort', done, { once: true });
    });
  }

  tryAddBackend(
    ip: string,
    port: number,
    delay: number,
    colo: string | null,
  ): 'AddedToPrimary' | 'AddedToBackup' | 'QueueFull' | 'AlreadyExists' {
    if (this.contains(ip)) {
      return 'AlreadyExists';
    }

    const addr = ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`;

    if (this.primary.length < this.primaryTarget) {
      this.addToPrimary(ip, port, delay, 0, colo);
      pushLog('INFO', `[+] ${addr} ${Math.round(delay)}ms [${colo ?? ''}]`);
      return 'AddedToPrimary';
    }
    if (this.backup.length < this.backupTarget) {
      this.addToBackup(ip, port, delay, 0, colo);
      pushLog('INFO', `[+] ${addr} ${Math.round(delay)}ms [${colo ?? ''}] (备选)`);
      return 'AddedToBackup';
    }
    return 'QueueFull';
  }

  addToPrimary(ip: string, port: number, initialDelay: number, initialLoss: number, colo: string | null): void {
    const backend = new Backend(ip, port, initialDelay, initialLoss, colo);
    this.primary.push(backend);
    this.ipSet.add(ip);
  }

  addToBackup(ip: string, port: number, initialDelay: number, initialLoss: number, colo: string | null): void {
    const backend = new Backend(ip, port, initialDelay, initialLoss, colo);
    this.backup.push(backend);
    this.ipSet.add(ip);
  }

  select(): Backend | null {
    const usableSlots = this.stickySlots.filter((s) => s.backend.isSelectable());
    if (usableSlots.length > 0) {
      return this.selectFromSlots(usableSlots);
    }
    if (this.primary.length > 0) {
      return this.selectFromPool(this.primary);
    }
    if (this.backup.length > 0) {
      return this.selectFromPool(this.backup);
    }
    return null;
  }

  private selectFromSlots(slots: StickySlot[]): Backend | null {
    const currentMs = performance.now();
    if (slots.length === 1) {
      slots[0].lastAccessMs = currentMs;
      slots[0].backend.addConnection(1);
      return slots[0].backend;
    }
    return this.selectByConnection(
      slots,
      (s) => s.backend,
      (s) => {
        s.lastAccessMs = currentMs;
      },
    );
  }

  private selectFromPool(pool: Backend[]): Backend | null {
    const selectable = pool.filter((b) => b.isSelectable());
    const candidates = selectable.length > 0 ? selectable : pool.filter((b) => b.isIsolated());
    if (candidates.length === 0) return null;
    if (candidates.length === 1) {
      candidates[0].addConnection(1);
      return candidates[0];
    }
    return this.selectByConnection(
      candidates,
      (b) => b,
      () => {},
    );
  }

  private selectByConnection<T>(
    items: T[],
    getBackend: (item: T) => Backend,
    onSelect: (item: T) => void,
  ): Backend | null {
    const len = items.length;
    if (len === 0) return null;
    const i = this.primaryIndex++ % len;
    const j = (i + Math.floor(len / 2)) % len;
    const bI = getBackend(items[i]);
    const bJ = getBackend(items[j]);
    const idx = bI.connections() <= bJ.connections() ? i : j;
    const chosen = items[idx];
    onSelect(chosen);
    getBackend(chosen).addConnection(1);
    return getBackend(chosen);
  }

  private maintainStickySlots(pool: Backend[]): void {
    const now = performance.now();
    const ttlMs = GLOBAL_CONFIG.stickySlotTtlMs;
    const expandIntervalMs = GLOBAL_CONFIG.stickySlotExpandIntervalMs;

    this.stickySlots = this.stickySlots.filter((s) => {
      if (s.backend.isIsolated() || s.backend.isRemoved()) return false;
      return now - s.lastAccessMs < ttlMs;
    });

    const getActiveUnused = (usedAddrs: Set<string>): Backend | null => {
      let best: Backend | null = null;
      for (const b of pool) {
        if (b.isSelectable() && !usedAddrs.has(b.addr)) {
          if (!best || b.connections() < best.connections()) {
            best = b;
          }
        }
      }
      return best;
    };

    const usedAddrs = new Set(this.stickySlots.map((s) => s.backend.addr));
    for (const s of this.stickySlots) {
      if (now - s.lastSwitchMs >= s.intervalMs) {
        const newB = getActiveUnused(usedAddrs);
        if (newB) {
          usedAddrs.add(newB.addr);
          s.backend = newB;
          s.lastSwitchMs = now;
        }
      }
    }

    const totalConns = this.stickySlots.reduce((acc, s) => acc + s.backend.connections(), 0);
    const shouldExpand =
      this.stickySlots.length === 0 ||
      (this.stickySlots.length < this.maxStickySlots &&
        (now - this.lastExpandMs >= expandIntervalMs ||
          this.stickySlots.length * this.stickySlots.length < totalConns));

    if (shouldExpand) {
      const currentUsed = new Set(this.stickySlots.map((s) => s.backend.addr));
      const b = getActiveUnused(currentUsed);
      if (b) {
        const intervalMs =
          GLOBAL_CONFIG.stickyBaseIntervalMs +
          this.stickySlots.length * GLOBAL_CONFIG.stickyIncrementIntervalMs;
        this.stickySlots.push({
          backend: b,
          lastSwitchMs: now,
          lastAccessMs: now,
          intervalMs,
        });
        this.lastExpandMs = now;
      }
    }
  }

  release(backend: Backend): void {
    backend.subConnection(1);
  }

  record(backend: Backend, delayMs: number | null, loss: number): void {
    backend.record(delayMs, loss);
  }

  checkAndEvict(backend: Backend): boolean {
    if (backend.isIsolated() || backend.isRemoved()) return false;
    if (backend.getSampleCount() < GLOBAL_CONFIG.evictThreshold) return false;

    const avgDelay = backend.getAvgDelay();
    const lossRate = backend.getLossRate();

    if (avgDelay > this.delayThreshold || lossRate > this.lossThreshold) {
      if (this.tryDeactivate()) {
        backend.markIsolated();
        pushLog(
          'WARN',
          `[→] ${backend.addr} 进入隔离状态 (延迟${Math.round(avgDelay)}ms 丢包${Math.round(lossRate * 100)}%)`,
        );
        return true;
      }
    }
    return false;
  }

  tryDeactivate(): boolean {
    const selectable = this.primary.filter((b) => b.isSelectable()).length;
    if (selectable > this.minActiveTarget) {
      return true;
    }

    const pos = this.backup.findIndex((b) => b.isSelectable());
    if (pos === -1) return false;

    const [replacement] = this.backup.splice(pos, 1);
    replacement.markActive();

    if (this.primary.length >= this.primaryTarget) {
      const isoPos = this.primary.findIndex((b) => !b.isSelectable());
      if (isoPos !== -1) {
        const [evicted] = this.primary.splice(isoPos, 1);
        this.ipSet.delete(evicted.ip);
      }
    }
    this.primary.push(replacement);
    this.notifyResume();
    pushLog('INFO', `[↑] ${replacement.addr} 从备选补充到负载均衡队列`);
    return true;
  }

  refillFromBackup(): void {
    let promoted = 0;
    while (this.primary.length < this.primaryTarget && this.backup.length > 0) {
      const backend = this.backup.shift()!;
      this.primary.push(backend);
      promoted++;
    }
    if (promoted > 0) {
      pushLog('INFO', `[↑] ${promoted} 个备选提升到主队列`);
    }
    this.notifyResume();
  }

  private checkWarmingBackends(pool: Backend[]): void {
    for (const b of pool) {
      if (b.checkWarmingExpired()) {
        b.markActive();
      }
    }
  }

  private cleanupRemoved(): void {
    const removedIps: string[] = [];
    for (const b of this.primary) {
      if (b.isRemoved()) removedIps.push(b.ip);
    }
    for (const b of this.backup) {
      if (b.isRemoved()) removedIps.push(b.ip);
    }

    const primaryBefore = this.primary.length;
    this.primary = this.primary.filter((b) => !b.isRemoved());
    const primaryRemoved = primaryBefore - this.primary.length;

    const backupBefore = this.backup.length;
    this.backup = this.backup.filter((b) => !b.isRemoved());
    const backupRemoved = backupBefore - this.backup.length;

    for (const ip of removedIps) {
      this.ipSet.delete(ip);
    }

    const totalRemoved = primaryRemoved + backupRemoved;
    if (totalRemoved > 0) {
      pushLog('INFO', `[-] 清理 ${totalRemoved} 个失效节点`);
      this.notifyResume();
    }
  }

  private sortBackup(): void {
    this.backup.sort((a, b) => Backend.cmpEviction(b, a));
  }

  private refreshNextHealthCheckMs(): void {
    this.nextHealthCheckWallMs = Date.now() + GLOBAL_CONFIG.healthCheckIntervalMs;
  }

  getNextHealthCheckSecs(): number {
    const diff = this.nextHealthCheckWallMs - Date.now();
    return diff > 0 ? Math.floor(diff / 1000) : 0;
  }

  getPrimaryCount(): number {
    return this.primary.length;
  }

  getBackupCount(): number {
    return this.backup.length;
  }

  getPrimaryBackends(): Backend[] {
    return [...this.primary];
  }

  getBackupBackends(): Backend[] {
    return [...this.backup];
  }

  getStickyIps(): string[] {
    return this.stickySlots.map((s) => s.backend.ip);
  }

  stop(): void {
    this.stopped = true;
    this.notifyResume();
  }

  startBackgroundTasks(signal: AbortSignal): Promise<void>[] {
    const stickyTask = this.runStickyMaintainer(signal);

    const parsed = parseUrl(this.healthCheckUrl);
    if (!parsed) {
      pushLog('WARN', `健康检查 URL 无法解析，本次未启动健康检查: ${this.healthCheckUrl}`);
      return [stickyTask];
    }

    const pingConfig: PingConfig = {
      tlsPort: this.tlsPort,
      httpPort: this.httpPort,
      host: parsed.host,
      scheme: parsed.scheme,
      path: parsed.path,
      timeoutMs: this.timeoutMs,
      coloFilter: this.coloFilter,
    };

    this.refreshNextHealthCheckMs();
    const healthTask = this.runHealthCheckLoop(pingConfig, signal);
    return [stickyTask, healthTask];
  }

  private runStickyMaintainer(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const timer = setInterval(() => {
        if (signal.aborted) return;
        if (this.primary.length > 0) {
          this.maintainStickySlots(this.primary);
        } else if (this.backup.length > 0) {
          this.maintainStickySlots(this.backup);
        }
      }, 1000);

      const onAbort = () => {
        clearInterval(timer);
        resolve();
      };
      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private runHealthCheckLoop(pingConfig: PingConfig, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const backupIntervalMs = GLOBAL_CONFIG.healthCheckIntervalMs;
      const primaryIntervalMs = backupIntervalMs * PRIMARY_CHECK_INTERVAL_MULT;
      let runningCheck = false;

      const backupTimer = setInterval(() => {
        if (signal.aborted || runningCheck) return;
        runningCheck = true;
        this.runHealthCheckForPool(pingConfig, false, signal).finally(() => {
          runningCheck = false;
        });
      }, backupIntervalMs);

      const primaryTimer = setInterval(() => {
        if (signal.aborted || runningCheck) return;
        runningCheck = true;
        this.runHealthCheckForPool(pingConfig, true, signal).finally(() => {
          runningCheck = false;
        });
      }, primaryIntervalMs);

      const onAbort = () => {
        clearInterval(backupTimer);
        clearInterval(primaryTimer);
        pushLog('INFO', '[健康检查] 收到停止信号，退出');
        resolve();
      };

      if (signal.aborted) {
        onAbort();
      } else {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  private async runHealthCheckForPool(
    pingConfig: PingConfig,
    isPrimary: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const pool = isPrimary ? this.primary : this.backup;
    this.checkWarmingBackends(pool);
    const snapshot = [...pool];

    if (snapshot.length === 0) {
      if (!isPrimary) {
        this.refreshNextHealthCheckMs();
      }
      return;
    }

    const poolLabel = isPrimary ? '主队列' : '备选';
    const concurrency = GLOBAL_CONFIG.healthCheckConcurrency;
    let removedCount = 0;
    let cursor = 0;

    const worker = async () => {
      while (!signal.aborted) {
        const idx = cursor++;
        if (idx >= snapshot.length) break;
        const backend = snapshot[idx];
        if (backend.isRemoved()) continue;

        const result = await httpPingMulti(backend.ip, pingConfig, signal);
        if (signal.aborted) break;
        if (this.handleHealthCheckResult(backend, result, isPrimary)) {
          removedCount++;
        }
      }
    };

    const workers: Promise<void>[] = [];
    for (let i = 0; i < Math.min(concurrency, snapshot.length); i++) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (signal.aborted) return;

    this.cleanupRemoved();
    if (removedCount > 0) {
      pushLog('INFO', `[${poolLabel}] 检查完成，移除 ${removedCount} 个`);
    }
    if (isPrimary) {
      this.refillFromBackup();
    } else {
      this.sortBackup();
      this.refreshNextHealthCheckMs();
    }
  }

  private handleHealthCheckResult(
    backend: Backend,
    result: PingResultDetail | null,
    isPrimary: boolean,
  ): boolean {
    if (result && result.coloMismatch) {
      const reason = `数据中心[${result.colo ?? '未知'}]不匹配`;
      if (this.tryDeactivate()) {
        backend.markRemoved();
        pushLog('WARN', `[-] ${backend.addr} 移除 (${reason})`);
        if (isPrimary) this.refillFromBackup();
        return true;
      }
      return false;
    }

    if (result) {
      const pingTimes = GLOBAL_CONFIG.pingTimes;
      backend.record(result.delay, (pingTimes - result.successCount) / pingTimes);
      if (result.colo) {
        backend.setColo(result.colo);
      }

      if (backend.getSampleCount() < GLOBAL_CONFIG.sampleWindow) {
        return false;
      }

      if (backend.getAvgDelay() > this.delayThreshold || backend.getLossRate() > this.lossThreshold) {
        if (backend.isIsolated() || !isPrimary) {
          if (this.tryDeactivate()) {
            backend.markRemoved();
            pushLog('WARN', `[-] ${backend.addr} 移除 (隔离后仍不达标)`);
            if (isPrimary) this.refillFromBackup();
            return true;
          }
          return false;
        }
        if (this.tryDeactivate()) {
          backend.markIsolated();
          pushLog(
            'WARN',
            `[→] ${backend.addr} 隔离 (延迟${Math.round(backend.getAvgDelay())}ms 丢包${Math.round(backend.getLossRate() * 100)}%)`,
          );
          return true;
        }
        return false;
      }

      backend.recordSuccess();
      if (backend.isIsolated()) {
        backend.markActive();
        pushLog('INFO', `[←] ${backend.addr} 恢复正常`);
      }
      return false;
    }

    // No response
    backend.record(null, 1.0);
    backend.recordFailure();

    const lossRate = backend.getLossRate();
    const failures = backend.consecutiveFailures();
    const overLimit = lossRate > this.lossThreshold || failures >= MAX_CONSECUTIVE_FAILURES;

    if (backend.getSampleCount() >= GLOBAL_CONFIG.sampleWindow && overLimit) {
      if (backend.isIsolated() || !isPrimary) {
        if (this.tryDeactivate()) {
          backend.markRemoved();
          pushLog('WARN', `[-] ${backend.addr} 移除 (无响应)`);
          if (isPrimary) this.refillFromBackup();
          return true;
        }
        return false;
      }
      if (this.tryDeactivate()) {
        backend.markIsolated();
        pushLog(
          'WARN',
          `[→] ${backend.addr} 隔离 (延迟${Math.round(backend.getAvgDelay())}ms 丢包${Math.round(backend.getLossRate() * 100)}%)`,
        );
        return true;
      }
    }

    return false;
  }
}
