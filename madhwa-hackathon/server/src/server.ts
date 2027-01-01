import { createApp } from './app';
import { loadConfig } from './config';

export function start() {
  const config = loadConfig();
  // Load the shared CommonJS module only after environment validation.
  const core: typeof import('../core/userManager') = require('../core/userManager');
  let stopping = false;
  let probe: Promise<boolean> | undefined;
  let validUntil = 0;
  async function ready() {
    if (stopping) return false;
    if (Date.now() < validUntil) return true;
    // Bound reads and share pending work even if a client times out.
    probe ??= core.admin.firestore().doc('settings/deadline').get()
      .then(() => {
        validUntil = Date.now() + 15000;
        return true;
      })
      .catch(() => false)
      .finally(() => { probe = undefined; });
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([probe, new Promise<boolean>(resolve => {
        timer = setTimeout(() => resolve(false), 3000);
      })]);
    } finally {
      clearTimeout(timer);
    }
  }

  const server = createApp(config, core, ready).listen(config.port, config.host, () => {
    console.log(JSON.stringify({ event: 'listening', host: config.host, port: config.port }));
  });
  function shutdown() {
    if (stopping) return;
    stopping = true;
    console.log(JSON.stringify({ event: 'shutdown' }));
    setTimeout(() => process.exit(1), 15000).unref();
    server.close(async error => {
      try {
        await core.admin.app().delete();
        process.exitCode = error ? 1 : 0;
      } catch {
        process.exitCode = 1;
      }
    });
  }
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
  return server;
}

if (require.main === module) start();
