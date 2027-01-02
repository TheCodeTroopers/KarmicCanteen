import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAdminDate } from '../src/utils/adminDate.js';

test('admin calendar dates stay day-first with four-digit years', () => {
  assert.equal(formatAdminDate('2027-05-04'), '04/05/2027');
  assert.equal(formatAdminDate('2028-02-29'), '29/02/2028');
  assert.equal(formatAdminDate('2027-02-29'), '—');
  assert.equal(formatAdminDate(null, 'Not available'), 'Not available');
});

test('admin profile and announcement dates support Firebase and API timestamps', () => {
  const date = new Date(2027, 0, 2, 13, 5);
  for (const value of [date, date.toISOString(), { seconds: date.getTime() / 1000 }, { toDate: () => date }]) {
    assert.equal(formatAdminDate(value), '02/01/2027');
  }
  assert.match(formatAdminDate(date, undefined, true), /^02\/01\/2027 01:05/);
});
