import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

// Read-only probes. Reject redirects so an Auth gateway or SPA rewrite cannot pass.
export async function verify(origin, request = fetch) {
  const url = new URL(origin);
  assert.ok(url.protocol === 'https:' && url.pathname === '/' &&
    !url.username && !url.password && !url.search && !url.hash, 'Supply an HTTPS origin only');
  async function check(path, status, type, cache) {
    const response = await request(new URL(path, url), {
      redirect: 'error', signal: AbortSignal.timeout(10000)
    });
    assert.equal(response.status, status, path + ' returned ' + response.status);
    if (type) assert.match(response.headers.get('content-type') || '', type, path + ' content type');
    if (cache) assert.match(response.headers.get('cache-control') || '', cache, path + ' caching');
    return response.text();
  }
  for (const [path, status, expected] of [
    ['/api/health', 200, 'ok'],
    ['/api/v1/ready', 200, 'ready'],
    ['/api/v1/auth/me', 401, 'unauthenticated'],
    ['/api', 404, 'not-found'],
    ['/api/v1/unknown-route', 404, 'not-found']
  ]) {
    const body = JSON.parse(await check(path, status, /^application\/json/i));
    assert.equal(status === 200 ? body.status : body.error?.code, expected, path);
  }
  const html = await check('/login', 200, /^text\/html/i, /no-cache/i);
  const asset = html.match(/<script[^>]*src="(\/assets\/[\w.-]+\.js)"/)?.[1];
  assert.ok(asset, 'Missing production script on /login');
  const js = /^(application|text)\/javascript/i;
  await check(asset, 200, js, /immutable/i);
  await check('/assets/missing-release-file.js', 404);
  for (const path of ['/sw.js', '/firebase-messaging-sw.js']) {
    await check(path, 200, js, /no-cache/i);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await verify(process.argv[2]);
  console.log('HTTPS, API routing, readiness, React and worker checks passed.');
}
