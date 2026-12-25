import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
test('HTTP and event contracts: security boundaries, stream input and error envelope', () => {
  const spec = parse(readFileSync('contracts/openapi.yaml', 'utf8')),
    a = parse(readFileSync('contracts/asyncapi.yaml', 'utf8'));
  assert.equal(spec.openapi, '3.1.0');
  assert.equal(Object.keys(spec.paths).length, 27);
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
test('all v1.0 HTTP operations, schemas, security schemes and original event payloads are unchanged', async () => {
  const { createHash } = await import('node:crypto');
  const api = JSON.parse(readFileSync('contracts/openapi.yaml', 'utf8')),
    events = JSON.parse(readFileSync('contracts/asyncapi.yaml', 'utf8'));
  const baseline: Record<string, { keys: string[]; sha256: string }> = JSON.parse(
    readFileSync('tests/v1-contract-fingerprint.json', 'utf8'),
  );
  const groups: Record<string, Record<string, unknown>> = {
    paths: api.paths,
    schemas: api.components.schemas,
    securitySchemes: api.components.securitySchemes,
    channels: events.channels,
  };
  for (const [name, v] of Object.entries(baseline)) {
    const digest = createHash('sha256')
      .update(JSON.stringify(v.keys.map((k) => [k, groups[name][k]])))
      .digest('hex');
    assert.equal(digest, v.sha256, name);
  }
});
