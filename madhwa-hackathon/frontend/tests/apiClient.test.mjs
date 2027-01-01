import assert from 'node:assert/strict';
import test from 'node:test';
import { apiOrigin, createClient, isApiEnabled } from '../src/utils/apiClient.js';

test('legacy by default, global opt-in, independent overrides and existing API origin', () => {
  const env = { VITE_USE_BACKEND_API: 'true', VITE_USE_BACKEND_ANALYTICS: 'false' };
  assert.equal(isApiEnabled({}, 'ANALYTICS'), false);
  assert.equal(isApiEnabled(env, 'ANALYTICS'), false);
  assert.equal(isApiEnabled(env, 'USERS'), true);
  assert.equal(isApiEnabled({ VITE_USE_BACKEND_USERS: 'true' }, 'USERS'), true);
  assert.equal(apiOrigin({}), '');
  assert.equal(apiOrigin({ DEV: true }), 'http://localhost:5001');
  assert.equal(apiOrigin({ VITE_ADMIN_API_URL: 'https://example.test/' }), 'https://example.test');
});

const auth = () => ({ currentUser: { getIdToken: async refresh => refresh ? 'new' : 'cached' } });
const denied = () => Response.json({ error: { code: 'unauthenticated' } }, { status: 401 });

test('a rejected ID token refreshes once and only once', async () => {
  const calls = [];
  const request = createClient(auth(), '', async (_, options) => {
    calls.push(options.headers.Authorization);
    return calls.length === 2 ? Response.json({ success: true, data: 42 }) : denied();
  });
  assert.equal((await request('/api/test')).data, 42);
  assert.deepEqual(calls, ['Bearer cached', 'Bearer new']);
  await assert.rejects(request('/api/test'), { status: 401 });
  assert.equal(calls.length, 4);
});

test('no write replay after ambiguous errors, forbidden responses or SPA rewrites', async () => {
  for (const [code, response] of [['network', null], ['invalid-response', new Response('<html>')],
    ['permission-denied', Response.json({ error: { code: 'permission-denied' } }, { status: 403 })]]) {
    let calls = 0;
    const request = createClient(auth(), '', async (url, options) => {
      calls++;
      assert.equal(url, '/api/test');
      assert.equal(options.body, '{"x":1}');
      if (!response) throw new TypeError('network');
      return response;
    });
    await assert.rejects(request('/api/test', { method: 'POST', body: { x: 1 } }), { code });
    assert.equal(calls, 1);
  }
});

test('timeouts, aborts and account changes discard stale work', async () => {
  const session = auth();
  const client = createClient(session, '', async () => {
    session.currentUser = auth().currentUser;
    return Response.json({ success: true });
  });
  await assert.rejects(client('/api/test'), { code: 'cancelled' });
  await assert.rejects(client('/api/test', { signal: AbortSignal.abort() }), { code: 'cancelled' });
  session.currentUser.getIdToken = () => new Promise(() => {});
  await assert.rejects(client('/api/test', { timeout: 10 }), { code: 'timeout' });
  session.currentUser = null;
  await assert.rejects(client('/api/test'), { status: 401 });
});
