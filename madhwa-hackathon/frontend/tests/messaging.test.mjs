import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

test('the web worker displays one data message and waits for the browser', async () => {
  const worker = readFileSync(new URL('../public/firebase-messaging-sw.js', import.meta.url), 'utf8');
  const shown = [];
  let receive;
  const displayed = Promise.resolve();
  runInNewContext(worker, {
    URLSearchParams,
    importScripts() {},
    firebase: {
      initializeApp() {},
      messaging: () => ({ onBackgroundMessage(callback) { receive = callback; } })
    },
    self: {
      location: { search: '?apiKey=test&projectId=demo&messagingSenderId=123&appId=test' },
      addEventListener() {},
      registration: {
        showNotification(title, options) {
          shown.push([title, options.body, options.tag]);
          return displayed;
        }
      }
    }
  });
  const completion = receive({ data: { title: 'Booking', body: 'Saved', tag: 'meal-1' } });
  assert.equal(completion, displayed);
  await completion;
  assert.deepEqual(shown, [['Booking', 'Saved', 'meal-1']]);
});
