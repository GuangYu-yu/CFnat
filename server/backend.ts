import { GLOBAL_CONFIG } from './types.ts';

export const BackendState = {
  Warming: 0,
  Active: 1,
  Isolated: 2,
  Removed: 3,
} as const;

export type BackendStateValue = (typeof BackendState)[keyof typeof BackendState];

export class Backend {
  readonly ip: string;
  readonly port: number;
  readonly addr: string;
  private colo: string | null;
  private _connections = 0;
  private avgDelay: number;
  private avgLoss: number;
  private sampleCount = 1;
  private state: BackendStateValue = BackendState.Warming;
  private enteredStateAt: number = Date.now();
  private _consecutiveFailures = 0;
  private _fastFailCount = 0;

  constructor(ip: string, port: number, initialDelay: number, initialLoss: number, colo: string | null) {
    this.ip = ip;
    this.port = port;
    this.addr = ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`;
    this.colo = colo;
    this.avgDelay = initialDelay;
    this.avgLoss = initialLoss;
  }

  setColo(colo: string | null): void {
    this.colo = colo;
  }

  getColo(): string | null {
    return this.colo;
  }

  record(delayMs: number | null, loss: number): void {
    const isFirst = this.sampleCount === 0;
    this.sampleCount = isFirst ? 1 : Math.min(this.sampleCount + 1, GLOBAL_CONFIG.sampleWindow);

    const alpha = GLOBAL_CONFIG.alpha;
    if (delayMs !== null) {
      this.avgDelay = isFirst ? delayMs : this.avgDelay * (1 - alpha) + delayMs * alpha;
    }
    this.avgLoss = isFirst ? loss : this.avgLoss * (1 - alpha) + loss * alpha;
  }

  getAvgDelay(): number {
    return Math.max(0, this.avgDelay);
  }

  getLossRate(): number {
    return Math.max(0, this.avgLoss);
  }

  getSampleCount(): number {
    return this.sampleCount;
  }

  isRemoved(): boolean {
    return this.state === BackendState.Removed;
  }

  isWarming(): boolean {
    return this.state === BackendState.Warming;
  }

  isIsolated(): boolean {
    return this.state === BackendState.Isolated;
  }

  isSelectable(): boolean {
    if (this.state === BackendState.Active) return true;
    if (this.state === BackendState.Warming) return this.sampleCount > 0;
    return false;
  }

  markRemoved(): void {
    this.state = BackendState.Removed;
    this.enteredStateAt = Date.now();
  }

  markActive(): void {
    this.state = BackendState.Active;
    this.enteredStateAt = Date.now();
    this._consecutiveFailures = 0;
  }

  markIsolated(): void {
    this.state = BackendState.Isolated;
    this.enteredStateAt = Date.now();
  }

  resetMetrics(): void {
    this.sampleCount = 0;
    this._consecutiveFailures = 0;
  }

  recordSuccess(): void {
    this._consecutiveFailures = 0;
  }

  recordFailure(): void {
    this._consecutiveFailures++;
  }

  consecutiveFailures(): number {
    return this._consecutiveFailures;
  }

  recordFastFail(): void {
    this._fastFailCount++;
  }

  resetFastFail(): void {
    this._fastFailCount = 0;
  }

  getFastFailCount(): number {
    return this._fastFailCount;
  }

  checkWarmingExpired(): boolean {
    if (this.isWarming()) {
      return Date.now() - this.enteredStateAt >= GLOBAL_CONFIG.warmingDurationMs;
    }
    return false;
  }

  connections(): number {
    return this._connections;
  }

  addConnection(val = 1): void {
    this._connections += val;
  }

  subConnection(val = 1): void {
    this._connections = Math.max(0, this._connections - val);
  }

  private static readonly DELAY_COMPARE_THRESHOLD = 20.0;
  private static readonly LOSS_COMPARE_THRESHOLD = 0.01;

  static cmpEviction(a: Backend, b: Backend): number {
    const da = a.getAvgDelay();
    const db = b.getAvgDelay();
    if (Math.abs(da - db) > Backend.DELAY_COMPARE_THRESHOLD) {
      return db - da;
    }
    const la = a.getLossRate();
    const lb = b.getLossRate();
    if (Math.abs(la - lb) > Backend.LOSS_COMPARE_THRESHOLD) {
      return lb - la;
    }
    return a.connections() - b.connections();
  }
}
