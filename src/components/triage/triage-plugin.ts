// Dev-only Vite plugin: GET/POST /__triage/tricks reads and updates docs/tricks-candidates.md.
// `apply: 'serve'` means it is never part of `astro build`. The file path is hard-coded and
// never derived from the request.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import {
  checkRequest,
  handleTricksRequest,
  MAX_BODY_BYTES,
  TRICKS_ROUTE,
} from './tricks-handler';

export function triagePlugin(root: string = process.cwd()): Plugin {
  const file = resolve(root, 'docs/tricks-candidates.md');
  return {
    name: 'fl-triage-tricks',
    apply: 'serve',
    configureServer(server) {
      // No CORS headers are ever set and an OPTIONS preflight gets 405, so cross-site
      // pages cannot send the application/json POST.
      server.middlewares.use(TRICKS_ROUTE, (req, res) => {
        const rejected = checkRequest(req.method ?? 'GET', req.headers);
        if (rejected) {
          res.statusCode = rejected.status;
          res.setHeader('Content-Type', rejected.contentType);
          res.setHeader('Cache-Control', 'no-store');
          res.end(rejected.body);
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', (c: Buffer) => {
          if (tooLarge) return;
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            tooLarge = true;
            chunks.length = 0;
            res.statusCode = 413;
            res.setHeader('Connection', 'close');
            res.end('{"error":"body too large"}', () => req.destroy());
            return;
          }
          chunks.push(c);
        });
        req.on('end', () => {
          if (tooLarge) return;
          try {
            const result = handleTricksRequest(
              req.method ?? 'GET',
              Buffer.concat(chunks).toString('utf8'),
              readFileSync(file, 'utf8'),
            );
            if (result.write !== undefined) {
              const tmp = `${file}.tmp-${process.pid}`;
              writeFileSync(tmp, result.write);
              renameSync(tmp, file);
            }
            res.statusCode = result.status;
            res.setHeader('Content-Type', result.contentType);
            res.setHeader('Cache-Control', 'no-store');
            res.end(result.body);
          } catch {
            res.statusCode = 500;
            res.end('{"error":"server error"}');
          }
        });
      });
    },
  };
}
