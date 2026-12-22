import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { KeyRing, sign, verifyMessage, Fault } from '../packages/shared-crypto';
test('raw body signatures, expiry, future timestamp, scoped replay even with a changed request ID', async () => {
  const secret = randomBytes(32).toString('hex'),
    b = Buffer.from('{"name":"событие"}'),
    now = Date.now(),
    t = String(now),
    sig = sign(secret, t, b),
    seen = new Set<string>();
  const consume = async (k: string) => {
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  };
  const v = (scope = 'external', s = sig, body = b, time = t) =>
    verifyMessage(secret, scope, randomUUID(), time, s, body, consume, now);
  await assert.rejects(v('external', sig, Buffer.from('x')), Fault);
  await v();
  await assert.rejects(v(), { code: 'ERR_REPLAY' });
  await v('independent');
  for (const off of [-300001, 300001]) {
    const time = String(now + off);
    await assert.rejects(v('external', sign(secret, time, b), b, time), {
      code: 'ERR_SIGNATURE_EXPIRED',
    });
  }
});
test('rotation keeps previous public keys, issuer and audiences are enforced', async () => {
  const d = await mkdtemp(join(tmpdir(), 'pulse-keys-'));
  try {
    const rotate = () => execFileSync('sh', ['infra/scripts/gen-keys.sh', d]);
    rotate();
    const ring = new KeyRing(d, 'urn:test');
    const a = await ring.issue('a', 'USER');
    rotate();
    assert.equal((await ring.verify(a)).sub, 'a');
    const b = await ring.issue('b', 'USER');
    assert.equal((await ring.verify(b)).sub, 'b');
    assert.equal((await ring.publicSet()).keys.length, 2);
    await assert.rejects(ring.verify(a, 'pulseflow-worker'));
    await assert.rejects(new KeyRing(d, 'urn:other').verify(a));
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});
