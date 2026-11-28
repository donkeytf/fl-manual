// Dev-only Vite plugin: GET/POST /__triage/tricks reads and updates docs/tricks-candidates.md.
// `apply: 'serve'` means it is never part of `astro build`. The file path is hard-coded and
// never derived from the request.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { handleTricksRequest, TRICKS_ROUTE } from './tricks-handler';

export function triagePlugin(root: string = process.cwd()): Plugin {
  const file = resolve(root, 'docs/tricks-candidates.md');
  return {
    name: 'fl-triage-tricks',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(TRICKS_ROUTE, (req, res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (c: Buffer) => {
          size += c.length;
          if (size < 10_000) chunks.push(c);
        });
        req.on('end', () => {
          try {
            const result = handleTricksRequest(
              req.method ?? 'GET',
              size < 10_000 ? Buffer.concat(chunks).toString('utf8') : '',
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
