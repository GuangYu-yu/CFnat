import net from 'node:net';
import { performance } from 'node:perf_hooks';
import type { Backend } from './backend.ts';
import type { LoadBalancer } from './loadbalancer.ts';
import { pushLog } from './log.ts';

const CONNECT_TIMEOUT_MS = 2000;
const PEEK_TIMEOUT_MS = 5000;
const FAST_FAIL_THRESHOLD_MS = 3000;
const FAST_FAIL_LIMIT = 2;

export class ConnectionRegistry {
  private sockets = new Set<net.Socket>();

  register(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.once('close', () => {
      this.sockets.delete(socket);
    });
  }

  shutdownAll(): void {
    for (const sock of this.sockets) {
      sock.destroy();
    }
    this.sockets.clear();
  }
}

export function bindTcpListener(addrStr: string): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const { host, port } = parseSocketAddr(addrStr);
    const server = net.createServer({ pauseOnConnect: true });
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export function parseSocketAddr(addr: string): { host: string; port: number } {
  const trimmed = addr.trim();
  if (trimmed.startsWith('[')) {
    const closeBracket = trimmed.indexOf(']');
    if (closeBracket === -1) {
      throw new Error(`无效的监听地址: ${addr}`);
    }
    const host = trimmed.slice(1, closeBracket);
    const rest = trimmed.slice(closeBracket + 1);
    if (!rest.startsWith(':')) {
      throw new Error(`无效的监听地址: ${addr}`);
    }
    const port = Number(rest.slice(1));
    if (!net.isIPv6(host) || !Number.isInteger(port) || port < 0 || port > 65535) {
      throw new Error(`无效的监听地址: ${addr}`);
    }
    return { host, port };
  }

  const lastColon = trimmed.lastIndexOf(':');
  if (lastColon === -1) {
    throw new Error(`无效的监听地址: ${addr}`);
  }
  const host = trimmed.slice(0, lastColon);
  const port = Number(trimmed.slice(lastColon + 1));
  if (!net.isIPv4(host) || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`无效的监听地址: ${addr}`);
  }
  return { host, port };
}

function raceConnect(
  backends: Backend[],
  port: number,
  lb: LoadBalancer,
): Promise<{ backend: Backend; socket: net.Socket } | null> {
  return new Promise((resolve) => {
    let settled = false;
    let remaining = backends.length;
    const failed: Backend[] = [];
    const pendingSockets: net.Socket[] = [];

    for (const backend of backends) {
      const sock = net.createConnection({ host: backend.ip, port });
      pendingSockets.push(sock);
      sock.setTimeout(CONNECT_TIMEOUT_MS, () => {
        sock.destroy(new Error('connect timeout'));
      });

      sock.once('connect', () => {
        sock.setTimeout(0);
        if (settled) {
          sock.destroy();
          return;
        }
        settled = true;
        for (const other of pendingSockets) {
          if (other !== sock) {
            other.destroy();
          }
        }
        resolve({ backend, socket: sock });
      });

      sock.once('error', () => {
        if (settled) return;
        failed.push(backend);
        remaining--;
        if (remaining === 0) {
          settled = true;
          for (const b of failed) {
            lb.record(b, null, 1.0);
          }
          resolve(null);
        }
      });
    }
  });
}

function readFirstByte(client: net.Socket): Promise<Buffer | null> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (buf: Buffer | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.removeListener('data', onData);
      client.removeListener('end', onEnd);
      client.removeListener('error', onErr);
      client.pause();
      resolve(buf);
    };

    const onData = (chunk: Buffer) => {
      finish(chunk);
    };
    const onEnd = () => finish(null);
    const onErr = () => finish(null);

    const timer = setTimeout(() => finish(null), PEEK_TIMEOUT_MS);

    client.once('data', onData);
    client.once('end', onEnd);
    client.once('error', onErr);
    client.resume();
  });
}

export function runForward(
  server: net.Server,
  lb: LoadBalancer,
  tlsPort: number,
  httpPort: number,
  registry: ConnectionRegistry,
  signal: AbortSignal,
  onFault: (reason: string) => void,
): Promise<void> {
  return new Promise((resolve) => {
    const addressInfo = server.address();
    const localDesc =
      addressInfo && typeof addressInfo !== 'string'
        ? `${addressInfo.address}:${addressInfo.port}`
        : String(addressInfo ?? '');

    pushLog('INFO', `转发服务 ${localDesc} (TLS:${tlsPort}, HTTP:${httpPort})`);

    let warnedNoBackend = false;

    const handleConnection = async (client: net.Socket) => {
      registry.register(client);
      const connectStart = performance.now();

      let initialChunk: Buffer | null = null;
      let targetPort = tlsPort;

      if (tlsPort !== httpPort) {
        initialChunk = await readFirstByte(client);
        if (!initialChunk || initialChunk.length === 0) {
          client.destroy();
          return;
        }
        targetPort = initialChunk[0] === 0x16 ? tlsPort : httpPort;
      }

      const backends: Backend[] = [];
      while (backends.length < 2) {
        const b = lb.select();
        if (!b) break;
        if (backends.includes(b)) {
          lb.release(b);
          break;
        }
        backends.push(b);
      }

      if (backends.length === 0) {
        if (!warnedNoBackend) {
          warnedNoBackend = true;
          pushLog('WARN', '有客户端连接但无可用后端');
        }
        client.destroy();
        return;
      }
      warnedNoBackend = false;

      const winner = await raceConnect(backends, targetPort, lb);
      if (!winner) {
        for (const b of backends) {
          lb.checkAndEvict(b);
          lb.release(b);
        }
        client.destroy();
        return;
      }

      for (const b of backends) {
        if (b !== winner.backend) {
          lb.release(b);
        }
      }

      const { backend, socket: upstream } = winner;
      registry.register(upstream);
      upstream.setNoDelay(true);
      client.setNoDelay(true);

      const start = performance.now();
      let recordedFirstByte = false;
      let hadError = false;

      if (initialChunk) {
        upstream.write(initialChunk);
      }

      upstream.once('data', () => {
        if (!recordedFirstByte) {
          recordedFirstByte = true;
          lb.record(backend, performance.now() - start, 0);
        }
      });

      const cleanup = () => {
        lb.checkAndEvict(backend);
        lb.release(backend);

        const lifetime = performance.now() - connectStart;
        if (hadError && lifetime < FAST_FAIL_THRESHOLD_MS) {
          backend.recordFastFail();
          if (backend.getFastFailCount() >= FAST_FAIL_LIMIT && lb.tryDeactivate()) {
            pushLog('WARN', `[-] ${backend.addr} 连续快速断开，移除`);
            backend.markRemoved();
          }
        } else if (!hadError) {
          backend.resetFastFail();
        }
      };

      let closedCount = 0;
      const onHalfClose = (isErr: boolean) => {
        if (isErr) hadError = true;
        closedCount++;
        if (closedCount === 1) {
          // Tear down the other side cleanly
          client.destroy();
          upstream.destroy();
        } else if (closedCount === 2) {
          cleanup();
        }
      };

      client.on('error', () => onHalfClose(true));
      upstream.on('error', () => onHalfClose(true));
      client.on('close', (err) => onHalfClose(err));
      upstream.on('close', (err) => onHalfClose(err));

      client.pipe(upstream);
      upstream.pipe(client);
      client.resume();
    };

    server.on('connection', (client) => {
      handleConnection(client).catch(() => {
        client.destroy();
      });
    });

    server.on('error', (err) => {
      const reason = err.message || '转发监听错误';
      onFault(reason);
      pushLog('ERROR', `转发服务错误：${reason}`);
    });

    const onAbort = () => {
      registry.shutdownAll();
      server.close(() => {
        pushLog('INFO', '[转发服务] 收到停止信号，退出');
        resolve();
      });
      // Safety resolve if close lingers
      setTimeout(() => resolve(), 500);
    };

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}
