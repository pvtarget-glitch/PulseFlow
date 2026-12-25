import 'reflect-metadata';
import { DataSource, type MigrationInterface, type QueryRunner } from 'typeorm';
export class CoreSchema1730000000000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(`
 CREATE TYPE pulse_role AS ENUM ('USER','ADMIN'); CREATE TYPE task_status AS ENUM ('PENDING','PROCESSING','COMPLETED','FAILED');
 CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),sso_subject varchar NOT NULL UNIQUE,email varchar NOT NULL UNIQUE,role pulse_role NOT NULL,telegram_chat_id bigint UNIQUE,quota_limit int NOT NULL DEFAULT 100 CHECK(quota_limit>=0),quota_used int NOT NULL DEFAULT 0 CHECK(quota_used>=0),created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE tasks(id uuid PRIMARY KEY,user_id uuid NOT NULL REFERENCES users,idempotency_key varchar(128) NOT NULL,status task_status NOT NULL DEFAULT 'PENDING',source_s3_key text NOT NULL,result_s3_key text,error_message text,mime text NOT NULL,trace_id uuid NOT NULL,metrics jsonb,created_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz,UNIQUE(user_id,idempotency_key));
 CREATE INDEX tasks_owner_time ON tasks(user_id,created_at DESC,id);
 CREATE TABLE audit_logs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),actor_id uuid REFERENCES users,action text NOT NULL,resource_id uuid NOT NULL,metadata jsonb NOT NULL DEFAULT '{}',created_at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE refresh_sessions(token_hash char(64) PRIMARY KEY,user_id uuid NOT NULL REFERENCES users,expires_at timestamptz NOT NULL); CREATE INDEX refresh_expiry ON refresh_sessions(expires_at);
 CREATE TABLE staging(id uuid PRIMARY KEY,expires_at timestamptz NOT NULL DEFAULT now()+interval '1 hour');
 CREATE TABLE outbox(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,kind text NOT NULL CHECK(kind IN ('job','terminal','dlq')),task_id uuid NOT NULL REFERENCES tasks,created_at timestamptz NOT NULL DEFAULT now(),UNIQUE(kind,task_id));
 `);
  }
  async down(r: QueryRunner) {
    await r.query(
      'DROP TABLE outbox,staging,refresh_sessions,audit_logs,tasks,users; DROP TYPE task_status,pulse_role',
    );
  }
}
export class AdminGeneration1730000001000 implements MigrationInterface {
  async up(r: QueryRunner) {
    await r.query(
      'ALTER TABLE tasks ADD COLUMN attempt_generation integer NOT NULL DEFAULT 0 CHECK(attempt_generation>=0); CREATE INDEX tasks_admin_status ON tasks(status,created_at DESC,id); CREATE INDEX audit_admin_time ON audit_logs(created_at DESC,id)',
    );
  }
  async down(r: QueryRunner) {
    await r.query(
      'DROP INDEX audit_admin_time;DROP INDEX tasks_admin_status;ALTER TABLE tasks DROP COLUMN attempt_generation',
    );
  }
}
export const env = (name: string) => {
  const s = process.env[name];
  if (!s) throw Error('Missing configuration: ' + name);
  return s;
};
export const database = () =>
  new DataSource({
    type: 'postgres',
    url: env('PG_URL'),
    migrations: [CoreSchema1730000000000, AdminGeneration1730000001000],
    synchronize: false,
    extra: {
      max: 12,
      connectionTimeoutMillis: 5000,
      statement_timeout: 20000,
      idle_in_transaction_session_timeout: 30000,
    },
  });
