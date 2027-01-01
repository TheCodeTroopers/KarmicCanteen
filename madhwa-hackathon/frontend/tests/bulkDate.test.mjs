import test from 'node:test';
import assert from 'node:assert/strict';
import { formatBulkDate, parseBulkDate } from '../src/utils/bulkDate.js';

test('bulk dates keep calendar days and use day first even for ambiguous dates', () => {
  for (const [iso, display] of [['2027-05-04', '04/05/27'], ['2028-02-29', '29/02/28'], ['2027-12-31', '31/12/27']]) {
    assert.equal(formatBulkDate(iso), display);
    assert.equal(parseBulkDate(display), iso);
  }
});

test('invalid dates never become booking keys', () => {
  for (const input of ['', '01/02/', '12/31/27', '29/02/27', '31/04/27', '00/01/27', '01/00/27']) {
    assert.equal(parseBulkDate(input), '');
  }
});
