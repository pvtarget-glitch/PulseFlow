import { test } from 'node:test';
import assert from 'node:assert/strict';
import { correlation, uuid4 } from '../packages/shared-crypto/identity';
test('correlation IDs preserve only UUID v4 input', () => {
  const id = correlation();
  assert.match(id, uuid4);
  assert.equal(correlation(id), id);
  assert.notEqual(correlation('bad'), 'bad');
});
