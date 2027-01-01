// Run after vite build. A fresh Chrome profile keeps the test signed out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preview } from 'vite';

async function checkShell() {
  const page = document.createElement('iframe');
  document.body.append(page);
  async function navigate(path) {
    await new Promise(resolve => {
      page.onload = resolve;
      page.src = path;
    });
  }
  async function verifyLogin() {
    for (let i = 0; i < 100; i++) {
      if (page.contentDocument?.querySelector('#login-password')) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('Login did not render at ' + page.src);
  }
  await navigate('/login');
  await verifyLogin();
  await navigator.serviceWorker.ready;
  await fetch('/test/outage', { method: 'POST' });
  await navigate('/login?outage');
  await verifyLogin();
  if (!page.contentWindow.navigator.serviceWorker.controller) throw Error('Missing service worker');
  await navigate('/api/v1/auth/me');
  if (page.contentDocument.body.innerText.trim() !== 'Unavailable') throw Error('Unexpected API fallback');
  await fetch('/test/restore', { method: 'POST' });
  await navigate('/login?restored');
  await verifyLogin();
}

test('production PWA serves the login shell during an origin outage and excludes API navigation', async t => {
  let outage = false;
  let finish;
  let apiReachedOrigin = false;
  const result = new Promise(resolve => { finish = resolve; });
  const server = await preview({
    configFile: false,
    preview: { host: '127.0.0.1', port: 0 },
    plugins: [{
      name: 'simulate-outage',
      configurePreviewServer({ middlewares }) {
        middlewares.use((req, res, next) => {
          res.setHeader('Cache-Control', 'no-store');
          if (req.url === '/test') {
            res.setHeader('Content-Type', 'text/html');
            return res.end(`<body><script>
              (${checkShell})().then(() => 'ok', e => e.message)
                .then(body => fetch('/test/result', { method: 'POST', body }));
            </script></body>`);
          }
          if (req.url === '/test/result') {
            let message = '';
            req.on('data', chunk => { message += chunk; });
            req.on('end', () => { res.end(); finish(message); });
            return;
          }
          if (req.url === '/test/outage' || req.url === '/test/restore') {
            outage = req.url === '/test/outage';
            return res.end();
          }
          if (!outage) return next();
          if (req.url === '/api/v1/auth/me') apiReachedOrigin = true;
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('Unavailable');
        });
      }
    }]
  });
  t.after(() => server.close());
  const profile = await mkdtemp(join(tmpdir(), 'canteen-pwa-'));
  const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
    ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
  const child = spawn(chrome, ['--headless=new', '--disable-notifications', '--no-first-run',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.httpServer.address().port + '/test'],
  { windowsHide: true, stdio: 'ignore' });
  child.on('error', error => finish(error.message));
  const timer = setTimeout(() => finish('Timed out waiting for the production PWA'), 60000);
  t.after(async () => {
    clearTimeout(timer);
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'close');
      child.kill();
      await stopped;
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  });
  assert.equal(await result, 'ok');
  assert.equal(apiReachedOrigin, true);
});
