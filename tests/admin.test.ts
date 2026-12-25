import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import type { EntityManager, QueryRunner } from 'typeorm';
import { CoreSchema1730000000000, AdminGeneration1730000001000 } from '../packages/runtime/db';
import { editQuota, quotaEdit, retryGeneration, parseJob, page } from '../packages/runtime/admin';
test('admin quota/audit and DLQ generation checked inside SQL transactions', async () => {
  const db = new PGlite();
  try {
    const r = { query: (s: string) => db.exec(s) } as unknown as QueryRunner;
    await new CoreSchema1730000000000().up(r);
    await new AdminGeneration1730000001000().up(r);
    const actor = randomUUID(),
      id = randomUUID();
    await db.query(
      "INSERT INTO users(id,sso_subject,email,role,quota_used) VALUES($1,'operator','a@test.invalid','ADMIN',1)",
      [actor],
    );
    await db.query(
      "INSERT INTO tasks(id,user_id,status,idempotency_key,source_s3_key,mime,trace_id) VALUES($1,$2,'FAILED','fixture','fixture','text/plain',$1)",
      [id, actor],
    );
    const transact = <T>(fn: (q: EntityManager) => Promise<T>) =>
      db.transaction((tx) =>
        fn({
          query: async (sql: string, v: unknown[]) => (await tx.query(sql, v)).rows,
        } as unknown as EntityManager),
      );
    await assert.rejects(transact((tx) => retryGeneration(tx, actor, id, 0, async () => false)));
    const retry = () => transact((tx) => retryGeneration(tx, actor, id, 0, async () => true));
    assert.equal((await retry()).replayed, false);
    assert.equal((await retry()).replayed, true);
    assert.equal((await db.query('SELECT id FROM outbox')).rows.length, 1);
    await transact((tx) =>
      editQuota(tx, actor, actor, quotaEdit({ quota_limit: 42, reset: true })),
    );
    assert.deepEqual((await db.query('SELECT quota_limit,quota_used FROM users')).rows, [
      { quota_limit: 42, quota_used: 0 },
    ]);
    assert.equal((await db.query('SELECT id FROM audit_logs')).rows.length, 2);
    for (const x of [
      {},
      { reset: false },
      { quota_limit: 1.5 },
      { quota_limit: -1 },
      { role: 'ADMIN' },
    ])
      assert.throws(() => quotaEdit(x));
    assert.throws(() => page({ limit: '101' }));
    assert.deepEqual(parseJob(id + '-r2'), { id, generation: 2 });
    assert.throws(() => parseJob('not-a-job'));
  } finally {
    await db.close();
  }
});
