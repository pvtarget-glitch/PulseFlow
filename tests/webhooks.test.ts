import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { sources, intent } from '../packages/runtime/webhooks';
test('webhook routing derives owner from trusted configuration rather than the payload', () => {
  const key = () => randomBytes(32).toString('hex'),
    owner = randomUUID(),
    taskId = randomUUID();
  const m = sources(key(), undefined, JSON.stringify({ media: { secret: key(), owner } }));
  assert.throws(() => intent(m.get('external')!, { type: 'media.reconcile', taskId, owner }), {
    code: 'ERR_WEBHOOK_ROUTE',
  });
  assert.deepEqual(
    intent(m.get('media')!, { type: 'media.reconcile', taskId, owner: randomUUID() }),
    { dispatchState: 'pending', routeOwner: owner, routeTask: taskId },
  );
  assert.deepEqual(intent(m.get('external')!, { example: true }), {});
  assert.throws(() => intent(m.get('media')!, { type: 'media.reconcile', taskId: 'invalid' }));
  const same = key();
  assert.throws(() => sources(same, undefined, JSON.stringify({ second: { secret: same } })));
});
