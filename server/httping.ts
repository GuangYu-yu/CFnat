import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';
import { GLOBAL_CONFIG } from './types.ts';
import { pushLog } from './log.ts';
import type { IpPool } from './ip.ts';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const PING_GAP_MS = 200;
const RESULT_CACHE_CAPACITY = 50;

export interface ParsedUrl {
  host: string;
  scheme: 'http' | 'https';
  path: string;
}

export function parseUrl(urlStr: string): ParsedUrl | null {
  try {
    const trimmed = urlStr.trim();
    if (!trimmed) return null;
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (!parsed.hostname) {
      return null;
    }
    const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
    const path = (parsed.pathname || '/') + (parsed.search || '');
    return {
      host: parsed.hostname,
      scheme,
      path,
    };
  } catch {
    return null;
  }
}

export interface PingConfig {
  tlsPort: number;
  httpPort: number;
  host: string;
  scheme: 'http' | 'https';
  path: string;
  timeoutMs: number;
  coloFilter: string[] | null;
}

export interface PingResultDetail {
  ip: string;
  port: number;
  addr: string;
  delay: number;
  colo: string | null;
  successCount: number;
  coloMismatch: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function extractColo(headers: http.IncomingHttpHeaders): string | null {
  const cfRay = headers['cf-ray'];
  const val = Array.isArray(cfRay) ? cfRay[0] : cfRay;
  if (!val) return null;
  const idx = val.lastIndexOf('-');
  if (idx === -1) return val;
  return val.slice(idx + 1) || null;
}

function singlePing(
  ip: string,
  port: number,
  host: string,
  scheme: 'http' | 'https',
  path: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ delay: number; colo: string | null } | null> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(null);
      return;
    }

    const start = performance.now();
    let settled = false;

    const finish = (res: { delay: number; colo: string | null } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(res);
    };

    const reqOptions: https.RequestOptions = {
      host: ip,
      port,
      path,
      method: 'HEAD',
      headers: {
        Host: host,
        'User-Agent': USER_AGENT,
        Connection: 'close',
      },
      agent: false,
      ...(scheme === 'https'
        ? {
            rejectUnauthorized: false,
            servername: host,
          }
        : {}),
    };

    const req = (scheme === 'https' ? https : http).request(reqOptions, (res) => {
      const delay = performance.now() - start;
      const colo = extractColo(res.headers);
      res.resume();
      finish({ delay, colo });
    });

    const onAbort = () => {
      req.destroy();
      finish(null);
    };

    const timer = setTimeout(() => {
      req.destroy();
      finish(null);
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    req.on('error', () => {
      finish(null);
    });

    req.end();
  });
}

export async function httpPingMulti(
  ip: string,
  config: PingConfig,
  signal?: AbortSignal,
): Promise<PingResultDetail | null> {
  const port = config.scheme === 'https' ? config.tlsPort : config.httpPort;
  const addr = ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`;

  let totalDelay = 0;
  let successCount = 0;
  let colo: string | null = null;
  let coloMismatch = false;

  const pingTimes = GLOBAL_CONFIG.pingTimes;
  for (let i = 0; i < pingTimes; i++) {
    if (signal?.aborted || coloMismatch) break;

    const res = await singlePing(ip, port, config.host, config.scheme, config.path, config.timeoutMs, signal);
    if (res) {
      totalDelay += res.delay;
      successCount++;

      if (colo === null) {
        if (config.coloFilter && config.coloFilter.length > 0) {
          if (res.colo) {
            const target = res.colo.toUpperCase();
            if (!config.coloFilter.some((f) => f.toUpperCase() === target)) {
              coloMismatch = true;
            }
          } else {
            coloMismatch = true;
          }
        }
        colo = res.colo;
      }

      if (!coloMismatch && i + 1 < pingTimes) {
        await sleep(PING_GAP_MS);
      }
    }
  }

  if (successCount === 0) return null;

  return {
    ip,
    port,
    addr,
    delay: totalDelay / successCount,
    colo,
    successCount,
    coloMismatch,
  };
}

export interface HttpingLoadBalancer {
  contains(ip: string): boolean;
  shouldPause(): boolean;
  tryAddBackend(ip: string, port: number, delay: number, colo: string | null): 'AddedToPrimary' | 'AddedToBackup' | 'QueueFull' | 'AlreadyExists';
  waitForResume(signal: AbortSignal): Promise<void>;
}

export interface HttpingConfig {
  tlsPort: number;
  httpPort: number;
  timeoutMs: number;
  delayLimit: number;
  coloFilter: string[] | null;
  threads: number;
}

export async function runContinuousHttping(
  ipPool: IpPool,
  lb: HttpingLoadBalancer,
  url: string,
  config: HttpingConfig,
  signal: AbortSignal,
): Promise<void> {
  const parsed = parseUrl(url);
  if (!parsed) {
    pushLog('ERROR', 'URL 解析失败');
    return;
  }

  const pingConfig: PingConfig = {
    tlsPort: config.tlsPort,
    httpPort: config.httpPort,
    host: parsed.host,
    scheme: parsed.scheme,
    path: parsed.path,
    timeoutMs: config.timeoutMs,
    coloFilter: config.coloFilter,
  };

  pushLog('INFO', '测速启动...');

  const concurrency = Math.max(1, config.threads);
  const resultCache: Array<{ ip: string; port: number; delay: number; colo: string | null }> = [];

  const tryFillFromCache = () => {
    while (resultCache.length > 0) {
      const item = resultCache.shift()!;
      const res = lb.tryAddBackend(item.ip, item.port, item.delay, item.colo);
      if (res === 'QueueFull') {
        resultCache.unshift(item);
        return;
      }
    }
  };

  const inFlight = new Set<Promise<void>>();

  while (!signal.aborted) {
    tryFillFromCache();

    if (lb.shouldPause()) {
      await lb.waitForResume(signal);
      continue;
    }

    const sweepLimit = ipPool.totalCount();
    let consecutiveHits = 0;

    while (inFlight.size < concurrency && !signal.aborted) {
      const ip = ipPool.pop();
      if (!ip) break;

      if (lb.contains(ip)) {
        consecutiveHits++;
        if (consecutiveHits >= sweepLimit) {
          break;
        }
        continue;
      }

      consecutiveHits = 0;
      const task = httpPingMulti(ip, pingConfig, signal)
        .then((res) => {
          if (signal.aborted) return;
          if (res && !res.coloMismatch && res.delay <= config.delayLimit) {
            const addRes = lb.tryAddBackend(res.ip, res.port, res.delay, res.colo);
            if (addRes === 'QueueFull' && resultCache.length < RESULT_CACHE_CAPACITY) {
              resultCache.push({
                ip: res.ip,
                port: res.port,
                delay: res.delay,
                colo: res.colo,
              });
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          inFlight.delete(task);
        });

      inFlight.add(task);
    }

    if (inFlight.size === 0) {
      await lb.waitForResume(signal);
      continue;
    }

    await Promise.race(inFlight);
  }
}
