import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import fs from 'fs';

function apiDevPlugin(): Plugin {
  return {
    name: 'vite-api-dev-middleware',
    configureServer(server) {
      server.middlewares.use(async (req: any, res: any, next: any) => {
        if (!req.url || !req.url.startsWith('/api/')) {
          return next();
        }

        try {
          const host = req.headers.host || 'localhost:5173';
          const fullUrl = new URL(req.url, `http://${host}`);

          // ── Resolve nested API file paths ───────────────────────────────
          // /api/payments/create-order → api/payments/create-order.js
          // /api/payments/cashfree/webhook → api/payments/cashfree/webhook.js
          // Falls back to shorter prefix if deeper file not found
          const pathSegments = fullUrl.pathname.replace(/^\/api\//, '').split('/').filter(Boolean);
          const apiDir = path.resolve(process.cwd(), 'api');
          let apiFilePath: string | null = null;

          for (let depth = pathSegments.length; depth >= 1; depth--) {
            const candidate = path.resolve(apiDir, `${pathSegments.slice(0, depth).join('/')}.js`);
            if (fs.existsSync(candidate)) {
              apiFilePath = candidate;
              break;
            }
          }

          if (!apiFilePath) {
            res.statusCode = 404;
            res.setHeader('Content-Type', 'application/json');
            return res.end(JSON.stringify({ error: `API route ${fullUrl.pathname} not found` }));
          }

          const query: Record<string, string> = {};
          fullUrl.searchParams.forEach((val, key) => {
            query[key] = val;
          });
          req.query = query;

          // ── Body handling ────────────────────────────────────────────────
          // For the webhook route: capture raw body WITHOUT JSON-parsing.
          // Webhook signature verification requires the exact raw bytes.
          // For all other routes: parse JSON as before.
          const isWebhookRoute = fullUrl.pathname === '/api/payments/cashfree/webhook';

          if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method || '')) {
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
            }
            const rawBuffer = Buffer.concat(chunks);
            req.rawBody = rawBuffer; // Always store raw bytes (webhook needs this)

            if (!isWebhookRoute) {
              const bodyStr = rawBuffer.toString('utf-8');
              try {
                req.body = bodyStr ? JSON.parse(bodyStr) : {};
              } catch {
                req.body = {};
              }
            }
          }

          res.status = function (code: number) {
            res.statusCode = code;
            return res;
          };
          res.json = function (data: any) {
            if (!res.getHeader('Content-Type')) {
              res.setHeader('Content-Type', 'application/json');
            }
            res.end(JSON.stringify(data));
            return res;
          };

          // Load module using path relative to api/ directory
          const routeRelPath = path.relative(apiDir, apiFilePath).replace(/\\/g, '/');
          const mod = await server.ssrLoadModule(`./api/${routeRelPath}`);
          const handler = mod.default || mod;
          await handler(req, res);
        } catch (err: any) {
          console.error(`[API Dev Error] ${req.url}:`, err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ error: err?.message || 'Internal API Error' }));
          }
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig(async ({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  Object.assign(process.env, env);

  const plugins: any[] = [react(), tailwindcss(), apiDevPlugin()];
  try {
    // @ts-ignore
    const m = await import('./.vite-source-tags.js');
    plugins.push(m.sourceTags());
  } catch {}

  const processEnvDefines: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      processEnvDefines[`process.env.${key}`] = JSON.stringify(value);
    }
  }

  return {
    plugins,
    envPrefix: ['VITE_', 'NEXT_PUBLIC_'],
    define: processEnvDefines,
  };
});
