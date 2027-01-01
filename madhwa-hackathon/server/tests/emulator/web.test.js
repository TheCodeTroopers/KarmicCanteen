const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { createRequire } = require('node:module');
const admin = require('firebase-admin');
const { createApp } = require('../../dist/src/app');
const { parseConfig } = require('../../dist/src/config');
const { AppError, firebaseIdentityProvider } = require('../../dist/core/identity');

const projectId = 'demo-canteen-web';
const frontend = path.resolve(__dirname, '../../../frontend');
const { build } = createRequire(path.join(frontend, 'package.json'))('esbuild');
const chrome = process.env.CHROME_BIN || (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');

async function bundle(enabled, authHost, firestorePort) {
  const config = `
    import { initializeApp } from 'firebase/app';
    import { getAuth, connectAuthEmulator } from 'firebase/auth';
    import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
    export const firebaseConfig = { projectId: '${projectId}', apiKey: 'demo' };
    const app = initializeApp(firebaseConfig);
    export const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://${authHost}', { disableWarnings: true });
    export const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', ${firestorePort});
    export const getMessagingInstance = async () => null;
  `;
  const output = await build({
    stdin: { contents: fs.readFileSync(path.join(__dirname, 'web.jsx'), 'utf8'), resolveDir: frontend, loader: 'jsx' },
    jsx: 'automatic', bundle: true, write: false, loader: { '.css': 'empty' },
    define: { 'import.meta.env': JSON.stringify({ VITE_USE_BACKEND_API: String(enabled) }), 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'local-only', setup(builder) {
      builder.onResolve({ filter: /firebase\/config$|virtual:pwa-register\/react/ }, args =>
        ({ path: args.path.startsWith('virtual:') ? args.path : 'config', namespace: 'local' }));
      builder.onLoad({ filter: /.*/, namespace: 'local' }, args => ({
        resolveDir: frontend, contents: args.path.startsWith('virtual:')
          ? 'export const useRegisterSW=()=>({offlineReady:[false],needRefresh:[false]})' : config
      }));
    } }]
  });
  return output.outputFiles[0].contents;
}

test('Chrome runs employee, admin and super admin workflows in both modes', async t => {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
  for (const host of [authHost, firestoreHost]) assert.match(host || '', /^127\.0\.0\.1:\d+$/);
  const firebase = admin.initializeApp({ projectId });
  t.after(() => firebase.delete());
  const db = admin.firestore();
  for (const role of ['employee', 'admin', 'super_admin']) {
    try {
      await admin.auth().createUser({ uid: role, email: role + '@example.test', password: 'emulator-test' });
    } catch (error) {
      if (error.code !== 'auth/uid-already-exists' && error.code !== 'auth/email-already-exists') throw error;
    }
    await db.doc('users/' + role).set({ name: role === 'employee' ? 'Test Employee' : role, role, email: role + '@example.test' });
  }
  await db.doc('menus/default').set({ breakfast: ['Bread'] });
  const core = {
    admin, AppError, authenticate: firebaseIdentityProvider(admin),
    sendBulkNotification: async () => ({ failureCount: 0 })
  };
  for (const enabled of [true, false]) {
    await t.test(enabled ? 'Express' : 'legacy rollback', async sub => {
      // Clear this demo employee's previous orders before exercising the other path.
      const orders = await db.collectionGroup('users').get();
      for (const order of orders.docs) {
        if (/^mealSelections\/[^/]+\/users\/employee$/.test(order.ref.path)) await order.ref.delete();
      }
      const bundleJs = await bundle(enabled, authHost, Number(firestoreHost.split(':')[1]));
      const requests = [];
      const api = createApp(parseConfig({ NODE_ENV: 'test' }), core, async () => true, entry => {
        if (entry.event === 'request') requests.push([entry.method, entry.route, entry.status]);
      });
      let finish;
      const result = new Promise(resolve => { finish = resolve; });
      const server = http.createServer((req, res) => {
        if (req.url.startsWith('/api/')) return api(req, res);
        if (req.url === '/done') {
          let message = '';
          req.on('data', data => { message += data; });
          req.on('end', () => { res.end(); finish(message); });
          return;
        }
        if (req.url === '/test.js') {
          res.setHeader('Content-Type', 'text/javascript');
          return res.end(bundleJs);
        }
        res.setHeader('Content-Type', 'text/html');
        res.end('<div id="root"></div><script src="/test.js"></script>');
      });
      await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
      sub.after(() => { server.closeAllConnections(); server.close(); });
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'canteen-demo-'));
      const child = spawn(chrome, ['--headless=new', '--disable-notifications', '--no-first-run',
        '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port], { windowsHide: true, stdio: 'ignore' });
      child.on('error', error => finish(error.message));
      const timer = setTimeout(() => finish('Timed out waiting for Chrome'), 75000);
      sub.after(async () => {
        clearTimeout(timer);
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          const stopped = new Promise(resolve => child.once('close', resolve));
          child.kill();
          await stopped;
        }
        await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 5 });
      });
      const message = await result;
      if (message !== 'ok') sub.diagnostic(JSON.stringify(requests));
      assert.equal(message, 'ok');
      assert.equal(requests.some(([, route]) => route === '/api/v1/auth/me'), enabled);
      assert.equal(requests.filter(([method, route]) => method === 'POST' && route === '/api/v1/bookings/bulk').length, enabled ? 1 : 0);
      assert.deepEqual(requests.filter(([, , status]) => status >= 400 && status !== 404), []);
    });
  }
});
