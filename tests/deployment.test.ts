import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
test('external realm has no demo accounts and exactly one HTTPS callback', async () => {
  const d = await mkdtemp(join(tmpdir(), 'pulse-prod-'));
  try {
    const p = join(d, 'realm.json');
    const run = (url: string) =>
      execFileSync('python3', ['infra/scripts/production-realm.py', url, p], { stdio: 'pipe' });
    assert.throws(() => run('http://gw.example.test'));
    assert.throws(() => run('https://gw.example.test/path'));
    run('https://gw.example.test');
    const realm = JSON.parse(await readFile(p, 'utf8'));
    assert.equal(realm.users, undefined);
    assert.equal(realm.sslRequired, 'all');
    assert.deepEqual(realm.clients[0].redirectUris, [
      'https://gw.example.test/api/v1/auth/sso/callback',
    ]);
    assert.throws(() => run('https://other.example.test'));
  } finally {
    await rm(d, { recursive: true, force: true });
  }
});
