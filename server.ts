import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { prisma } from './server/db.ts';
import { apiRouter } from './server/routes/api.ts';
import { clearAllTempFiles, initTempDirectories } from './server/security/tempStore.ts';

async function bootstrap() {
  const app = express();
  const port = Number(process.env.PORT ?? 3000);

  // Trust reverse proxy headers for accurate rate limiting in hosted environments
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  // Security headers (kept iframe-compatible for preview environments)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-XSS-Protection', '0');
    next();
  });

  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: false, limit: '1mb' }));

  await initTempDirectories();

  app.use('/api', apiRouter);

  // Handle unknown API routes as JSON 404
  app.use('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Production static serving vs Vite dev middleware
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (isProd && fs.existsSync(distDir)) {
    app.use(express.static(distDir, { index: false }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Centralized error handler (never expose internal stack traces)
  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[DataShadow] Unhandled server error:', err.message);
    if (!res.headersSent) {
      res.status(500).json({ error: 'An unexpected server error occurred.' });
    }
  });

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`DataShadow server listening on http://localhost:${port}`);
  });

  const shutdown = async () => {
    server.close();
    await clearAllTempFiles().catch(() => {});
    await prisma.$disconnect().catch(() => {});
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('Failed to start DataShadow server:', err);
  process.exit(1);
});
