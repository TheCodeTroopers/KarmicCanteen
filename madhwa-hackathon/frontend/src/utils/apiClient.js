// Only the literal value "true" enables a feature. Blank overrides inherit the global switch.
export function isApiEnabled(env, feature) {
  const override = env['VITE_USE_BACKEND_' + feature]?.trim();
  return (override || env.VITE_USE_BACKEND_API)?.trim().toLowerCase() === 'true';
}

export function apiOrigin(env) {
  return env.VITE_ADMIN_API_URL?.trim().replace(/\/+$/, '') || (env.DEV ? 'http://localhost:5001' : '');
}

export class ApiError extends Error {
  constructor(code, message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export function createClient(auth, origin, transport = fetch) {
  return async function request(path, { method = 'GET', body, signal, timeout = 20000 } = {}) {
    if (!path.startsWith('/api/')) throw new TypeError('Expected an API path.');
    const user = auth.currentUser;
    if (!user) throw new ApiError('unauthenticated', 'Please sign in.', 401);
    const controller = new AbortController();
    const cancel = () => controller.abort(new ApiError('cancelled', 'Request cancelled.'));
    if (signal?.aborted) cancel();
    signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => controller.abort(new ApiError('timeout',
      'The request timed out. Check the saved state before retrying.')), timeout);
    const check = () => {
      if (controller.signal.aborted) throw controller.signal.reason;
      if (auth.currentUser !== user) throw new ApiError('cancelled', 'Account changed.');
    };
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
    });
    async function send(refresh) {
      check();
      const token = await user.getIdToken(refresh);
      check();
      const response = await transport(origin + path, {
        method, signal: controller.signal, cache: 'no-store', redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const result = await response.json().catch(() => null);
      check();
      // The authentication guard rejects an invalid token before a handler can write.
      if (!refresh && response.status === 401 && result?.error?.code === 'unauthenticated') return send(true);
      if (!response.ok || result?.success === false) {
        throw new ApiError(result?.error?.code || result?.code || 'internal',
          result?.error?.message || result?.message || 'Request failed (HTTP ' + response.status + ').', response.status);
      }
      if (!result || typeof result !== 'object') {
        throw new ApiError('invalid-response', 'Expected JSON. Check the API address and deployment.');
      }
      return result;
    }
    try {
      return await Promise.race([send(false), aborted]);
    } catch (error) {
      check();
      if (error instanceof ApiError) throw error;
      throw new ApiError(error.code || 'network', 'Could not complete the request. Check your connection and sign-in.');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
  };
}
