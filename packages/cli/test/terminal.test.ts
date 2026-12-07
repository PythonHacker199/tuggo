import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSelection } from '../src/terminal.ts';

test('parseSelection', () => {
  assert.deepEqual(parseSelection('1,3-4', 5), [0, 2, 3]);
  assert.deepEqual(parseSelection(' 2 , 2 ', 5), [1]);
  assert.equal(parseSelection('0', 5), null);
  assert.equal(parseSelection('6', 5), null);
  assert.equal(parseSelection('4-2', 5), null);
  assert.equal(parseSelection('abc', 5), null);
});
