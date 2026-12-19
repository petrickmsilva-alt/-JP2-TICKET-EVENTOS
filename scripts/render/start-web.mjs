import { createRequire } from 'node:module';
import path from 'node:path';
import { port, root, startChild } from './shared.mjs';

async function start() {
  if (process.env.NODE_ENV !== 'production') throw new Error('Render Web start requires NODE_ENV=production');
  const target = process.env.API_PROXY_URL ?? process.env.API_INTERNAL_URL;
  if (process.env.RENDER === 'true' && !target) throw new Error('API_PROXY_URL is required on Render');
  if (target) {
    const url = new URL(target);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password
      || url.pathname !== '/' || url.search || url.hash) {
      throw new Error('API proxy target must be an HTTP(S) origin without credentials, path, query or hash');
    }
    if (process.env.RENDER === 'true' && process.env.API_PROXY_URL && url.protocol !== 'https:') {
      throw new Error('The free public API proxy target must use HTTPS');
    }
  }
  const webRequire = createRequire(path.join(root, 'apps/web/package.json'));
  const nextBin = webRequire.resolve('next/dist/bin/next');
  const listenPort = port(process.env.PORT, 3000);
  process.exitCode = await startChild(
    process.execPath,
    [nextBin, 'start', '-H', '0.0.0.0', '-p', String(listenPort)],
    { cwd: path.join(root, 'apps/web') },
  );
}

start().catch((error) => {
  console.error(error instanceof Error ? error.message : 'Web start failed');
  process.exitCode = 1;
});
