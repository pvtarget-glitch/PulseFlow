import { enqueueForOwner } from '../packages/runtime/webhooks';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { CoreSchema1730000000000 } from '../packages/runtime/db';
import type { QueryRunner } from 'typeorm';
test('migration on PostgreSQL WASM: rollback, owner-scoped keys, quota and unique outbox', async () => {
  const db = new PGlite(),
    migration = new CoreSchema1730000000000();
  try {
    await migration.up({ query: (sql: string) => db.exec(sql) } as unknown as QueryRunner);
    const u = randomUUID(),
      v = randomUUID(),
      a = randomUUID();
    await db.query(
      "INSERT INTO users(id,sso_subject,email,role,quota_limit) VALUES($1,'a','a@example.test','USER',1),($2,'b','b@example.test','USER',1)",
      [u, v],
    );
    const insert =
      "INSERT INTO tasks(id,user_id,idempotency_key,mime,source_s3_key,trace_id) VALUES($1::uuid,$2,'identical','text/plain',$1::uuid::text,$1)";
    await assert.rejects(
      db.transaction(async (tx) => {
        await tx.query('UPDATE users SET quota_used=quota_used+1 WHERE id=$1', [u]);
        await tx.query(insert, [a, u]);
        throw Error('interrupted');
      }),
    );
    assert.equal(
      (await db.query<{ n: number }>('SELECT quota_used n FROM users WHERE id=$1', [u])).rows[0].n,
      0,
    );
    await db.transaction(async (tx) => {
      await tx.query(insert, [a, u]);
      await tx.query(
        'UPDATE users SET quota_used=quota_used+1 WHERE id=$1 AND quota_used<quota_limit',
        [u],
      );
      await tx.query("INSERT INTO outbox(kind,task_id) VALUES('job',$1)", [a]);
    });
    await assert.rejects(db.query(insert, [randomUUID(), u]));
    await db.query(insert, [randomUUID(), v]);
    assert.equal(
      (
        await db.query(
          'UPDATE users SET quota_used=quota_used+1 WHERE id=$1 AND quota_used<quota_limit RETURNING id',
          [u],
        )
      ).rows.length,
      0,
    );
    await assert.rejects(db.query("INSERT INTO outbox(kind,task_id) VALUES('job',$1)", [a]));
    await db.query('DELETE FROM outbox');
    await db.query(enqueueForOwner, [a, v]);
    assert.equal((await db.query('SELECT id FROM outbox')).rows.length, 0);
    await db.query(enqueueForOwner, [a, u]);
    await db.query(enqueueForOwner, [a, u]);
    assert.equal((await db.query('SELECT id FROM outbox')).rows.length, 1);
    await db.query('DELETE FROM outbox');
    await db.query("UPDATE tasks SET status='COMPLETED' WHERE id=$1", [a]);
    await db.query(enqueueForOwner, [a, u]);
    assert.equal((await db.query('SELECT id FROM outbox')).rows.length, 0);
    await migration.down({ query: (sql: string) => db.exec(sql) } as unknown as QueryRunner);
    assert.equal(
      (await db.query<{ x: string | null }>("SELECT to_regclass('tasks') x")).rows[0].x,
      null,
    );
  } finally {
    await db.close();
  }
});
