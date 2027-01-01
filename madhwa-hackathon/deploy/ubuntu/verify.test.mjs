import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createApp } from '../../server/dist/src/app.js';
import { AppError, firebaseIdentityProvider } from '../../server/dist/core/identity.js';
import { verify } from './verify.mjs';

const site = 'https://canteen.example.com';

test('release checks use the compiled API and production React files', async t => {
  let ready = true;
  const app = createApp({ port: 5001, origins: [] }, {
    AppError, authenticate: firebaseIdentityProvider({})
  }, async () => ready, () => {});
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  // Simulate static serving and caching only. Run verify.mjs against Nginx on staging.
  async function serve({ pathname }, options) {
    if (pathname.startsWith('/api')) {
      return fetch('http://127.0.0.1:' + server.address().port + pathname, options);
    }
    const file = pathname === '/login' ? '/index.html' : pathname;
    try {
      const bytes = await readFile(new URL('../../frontend/dist' + file, import.meta.url));
      return new Response(bytes, { headers: {
        'content-type': file.endsWith('.js') ? 'application/javascript' : 'text/html',
        'cache-control': file.startsWith('/assets/') ? 'immutable' : 'no-cache'
      } });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return new Response(null, { status: 404 });
    }
  }
  await verify(site, serve);
  await assert.rejects(verify(site, (url, options) => url.pathname === '/api/v1/unknown-route'
    ? new Response('<html>SPA</html>') : serve(url, options)), /unknown-route returned 200/);
  ready = false;
  await assert.rejects(verify(site, serve), /ready returned 503/);
});

test('release checks require a bare HTTPS origin', async () => {
  await assert.rejects(verify('http://localhost'), /HTTPS origin/);
  await assert.rejects(verify(site + '/api'), /HTTPS origin/);
});
