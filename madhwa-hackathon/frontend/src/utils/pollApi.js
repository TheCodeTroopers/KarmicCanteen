// One active request per view. Drop stale results on refresh, navigation or reconnect.
export function pollApi({ read, onData, onError, interval, events = window }) {
  let timer;
  let active;
  let stopped = false;
  async function refresh() {
    if (stopped) return;
    clearTimeout(timer);
    active?.abort();
    const current = new AbortController();
    active = current;
    try {
      const data = await read(current.signal);
      if (!current.signal.aborted) onData(data);
    } catch (error) {
      if (!current.signal.aborted && error.code !== 'cancelled') onError(error);
    } finally {
      if (!current.signal.aborted && !stopped) timer = setTimeout(refresh, interval);
    }
  }
  events.addEventListener('online', refresh);
  refresh();
  return {
    refresh,
    stop() {
      stopped = true;
      clearTimeout(timer);
      active?.abort();
      events.removeEventListener('online', refresh);
    }
  };
}
