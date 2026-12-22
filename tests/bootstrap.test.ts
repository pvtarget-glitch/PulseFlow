import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
test('local bootstrap is private, independent and idempotent', async () => {
  const d = await mkdtemp(join(tmpdir(), 'pulse-bootstrap-'));
  try {
    await cp('infra', join(d, 'infra'), { recursive: true });
    const run = () => execFileSync('sh', ['infra/scripts/bootstrap.sh'], { cwd: d });
    run();
    const cfg = await readFile(join(d, '.env'), 'utf8'),
      accounts = await readFile(join(d, '.local/demo-accounts'), 'utf8'),
      kid = await readFile(join(d, '.local/keys/current'), 'utf8');
    const lines = accounts.trim().split('\n');
    assert.equal(lines.length, 2, 'one line per test operator');
    const users = new Map(
      lines.map((l) => {
        const [name, pass] = l.split(' ');
        return [name, pass] as const;
      }),
    );
    const realm = JSON.parse(await readFile(join(d, '.local/realm.json'), 'utf8'));
    for (const u of realm.users) {
      assert.ok(users.has(u.username));
      assert.ok(
        users.get(u.username) === u.credentials[0].value,
        'demo and realm credentials must agree',
      );
    }
    assert.equal((await stat(join(d, '.env'))).mode & 0o077, 0);
    assert.equal((await stat(join(d, '.local/demo-accounts'))).mode & 0o077, 0);
    const entries = Object.fromEntries(
      cfg
        .trim()
        .split('\n')
        .map((l) => l.split('=')),
    );
    for (const k of [
      'POSTGRES_PASSWORD',
      'PG_APP_PASSWORD',
      'MONGO_PASSWORD',
      'MONGO_APP_PASSWORD',
      'INTERNAL_HMAC',
      'WEBHOOK_HMAC',
    ])
      assert.match(entries[k], /^[a-f0-9]{64}$/);
    assert.notEqual(entries.POSTGRES_PASSWORD, entries.PG_APP_PASSWORD);
    assert.notEqual(entries.MONGO_PASSWORD, entries.MONGO_APP_PASSWORD);
    assert.notEqual(entries.WEBHOOK_HMAC, entries.INTERNAL_HMAC);
    run();
    assert.ok(
      (await readFile(join(d, '.env'), 'utf8')) === cfg,
      'bootstrap must not rotate service credentials',
    );
    assert.ok(
      (await readFile(join(d, '.local/demo-accounts'), 'utf8')) === accounts,
      'bootstrap must not rotate demo credentials',
    );
    assert.equal(await readFile(join(d, '.local/keys/current'), 'utf8'), kid);
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});
