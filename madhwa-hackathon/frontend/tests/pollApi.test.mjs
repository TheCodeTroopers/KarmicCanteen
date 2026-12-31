import test from 'node:test';
import assert from 'node:assert/strict';
import { pollApi } from '../src/utils/pollApi.js';

test('polling cancels overlapping work, refreshes on reconnect and stops on unmount', async () => {
  const events = new EventTarget();
  const reads = [], output = [];
  const poll = pollApi({
    read: signal => new Promise(resolve => reads.push({ resolve, signal })),
    onData: data => output.push(data), onError: assert.fail, interval: 60000, events
  });
  try {
    events.dispatchEvent(new Event('online'));
    assert.equal(reads[0].signal.aborted, true);
    reads[0].resolve('stale');
    reads[1].resolve('current');
    await Promise.resolve();
    poll.refresh();
    poll.stop();
    reads[2].resolve('late');
    events.dispatchEvent(new Event('online'));
    await Promise.resolve();
    assert.equal(reads.length, 3);
    assert.deepEqual(output, ['current']);
  } finally {
    poll.stop();
  }
});
