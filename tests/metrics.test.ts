import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeMetric, httpLabel } from '../packages/runtime/metrics';
test('separate metrics credential and bounded HTTP labels', () => {
  const s = 'fixture-only-long-metrics-secret-00000';
  assert.equal(authorizeMetric('Bearer ' + s, s), true);
  for (const h of [null, '', 'Basic ' + s, 'Bearer ' + s.slice(1)])
    assert.equal(authorizeMetric(h, s), false);
  assert.equal(authorizeMetric('Bearer short', 'short'), false);
  assert.equal(httpLabel('GET', '/api/v1/tasks/private-user-value').route, 'unmatched');
  assert.deepEqual(httpLabel('GET', undefined), { method: 'GET', route: 'unmatched' });
  assert.deepEqual(httpLabel('EXTENSION', undefined), { method: 'OTHER', route: 'unmatched' });
});
