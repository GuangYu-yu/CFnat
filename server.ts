import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createViteServer } from 'vite';
import { ServiceState } from './server/service.ts';
import { getLogBuffer } from './server/log.ts';
import { ServiceError, type StartRequest } from './server/types.ts';

const PORT = 3000;
const HOST = '0.0.0.0';

async function bootstrap() {
  const app = express();
  const service = new ServiceState();

  app.use(express.json({ limit: '4mb' }));

  // Origin guard on POST requests matching src/api/routes.rs
  app.use((req, res, next) => {
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin) {
        const host = req.headers.host;
        let matches = false;
        if (host) {
          try {
            const originAuthority = new URL(origin).host;
            matches = originAuthority === host;
          } catch {
            matches = false;
          }
        }
        if (!matches) {
          res.status(403).send('cross-origin request rejected');
          return;
        }
      }
    }
    next();
  });

  app.get('/api/status', (_req, res) => {
    res.json(service.buildFullStatus());
  });

  app.get('/api/config', (_req, res) => {
    res.json(service.getConfig());
  });

  app.post('/api/start', async (req, res) => {
    try {
      const body = (req.body ?? {}) as StartRequest;
      service.applyOverrides(body);
      await service.startWithIps(body.ip_file, body.ip_content);
      res.json({ success: true, message: '服务已启动' });
    } catch (err) {
      const message =
        err instanceof ServiceError
          ? err.message
          : err instanceof Error
            ? err.message
            : '启动失败';
      res.json({ success: false, message });
    }
  });

  app.post('/api/stop', async (_req, res) => {
    try {
      await service.stop();
      res.json({ success: true, message: '服务已停止' });
    } catch (err) {
      const message =
        err instanceof ServiceError
          ? err.message
          : err instanceof Error
            ? err.message
            : '停止失败';
      res.json({ success: false, message });
    }
  });

  app.get('/api/health', (_req, res) => {
    res.json({ success: true, message: '服务运行正常' });
  });

  app.get('/api/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const pushUpdate = () => {
      const payload = JSON.stringify({
        status: service.buildFullStatus(),
        config: service.getConfig(),
      });
      res.write(`data: ${payload}\n\n`);
    };

    pushUpdate();
    const interval = setInterval(pushUpdate, 1000);
    const keepAlive = setInterval(() => {
      res.write(': keep-alive\n\n');
    }, 10000);

    req.on('close', () => {
      clearInterval(interval);
      clearInterval(keepAlive);
    });
  });

  app.get('/api/logs', (_req, res) => {
    res.json(getLogBuffer().getAll());
  });

  app.post('/api/logs/clear', (_req, res) => {
    getLogBuffer().clear();
    res.json({ success: true, message: '日志已清空' });
  });

  const distDir = path.resolve(import.meta.dirname, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.use((_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`CFnat server listening on http://${HOST}:${PORT}`);
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start CFnat server:', err);
  process.exit(1);
});
