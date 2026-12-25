import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
test('HTTP and event contracts: security boundaries, stream input and error envelope', () => {
  const spec = parse(readFileSync('contracts/openapi.yaml', 'utf8')),
    a = parse(readFileSync('contracts/asyncapi.yaml', 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(Object.keys(spec.paths).length, 26);
  assert.ok(spec.paths['/api/v1/tasks'].post.requestBody.content['multipart/form-data']);
  assert.deepEqual(spec.paths['/internal/v1/tasks/sync-probe'].post.security, [{ bearer: [] }]);
  assert.deepEqual(Object.keys(a.channels).sort(), [
    'admin.task',
    'media-processing',
    'media-processing-dlq',
    'task.events',
  ]);
  assert.equal(
    spec.paths['/api/v1/tasks'].post.responses['200'].description,
    'Existing task, no extra charge',
  );
});
