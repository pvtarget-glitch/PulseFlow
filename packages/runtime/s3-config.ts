/** Public and internal origins are distinct: a signed Host must never be rewritten. */
export interface StorageConfig {
  internal: string;
  public: string;
  region: string;
  pathStyle: boolean;
  verifyTls: boolean;
  autoCreate: boolean;
  raw: string;
  processed: string;
  credentials: { accessKeyId: string; secretAccessKey: string };
}
export function flag(value: string | undefined, fallback: boolean, key: string) {
  if (!value) return fallback;
  if (value !== 'true' && value !== 'false') throw Error('Invalid boolean: ' + key);
  return value === 'true';
}
function origin(value: string, key: string) {
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw Error('Invalid endpoint: ' + key);
  }
  if (
    !['https:', 'http:'].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.pathname !== '/' ||
    u.search ||
    u.hash
  )
    throw Error('Expected HTTP(S) origin: ' + key);
  return u.origin;
}
export function storageBuckets(e: NodeJS.ProcessEnv) {
  const raw = e.S3_BUCKET_RAW || 'pulseflow-raw',
    processed = e.S3_BUCKET_PROCESSED || 'pulseflow-processed';
  for (const b of [raw, processed]) {
    if (
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(b) ||
      b.includes('..') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(b)
    )
      throw Error('Invalid S3 bucket name');
  }
  if (raw === processed) throw Error('Raw and processed buckets must differ');
  return { raw, processed };
}
export function storageConfig(e: NodeJS.ProcessEnv = process.env): StorageConfig {
  const local = 'http://minio:9000';
  const internal = origin(e.S3_INTERNAL_ENDPOINT || e.S3_ORIGIN || local, 'S3_INTERNAL_ENDPOINT');
  const publicOrigin = origin(
    e.S3_PUBLIC_ENDPOINT ||
      e.S3_PUBLIC_ORIGIN ||
      (internal === local ? 'http://localhost:9000' : internal),
    'S3_PUBLIC_ENDPOINT',
  );
  const legacy = internal === local || (!e.S3_INTERNAL_ENDPOINT && !!e.S3_ORIGIN);
  const key = e.S3_ACCESS_KEY_ID || (legacy ? 'pulseflow-app' : '');
  const secret = e.S3_SECRET_ACCESS_KEY || (legacy ? e.S3_APP_SECRET : '');
  if (!key || !secret) throw Error('Missing storage credentials');
  const verifyTls = flag(e.S3_TLS_REJECT_UNAUTHORIZED, true, 'S3_TLS_REJECT_UNAUTHORIZED');
  if (!verifyTls && e.PULSEFLOW_ENV !== 'staging')
    throw Error('Unverified storage TLS is allowed only in staging');
  return {
    internal,
    public: publicOrigin,
    credentials: { accessKeyId: key, secretAccessKey: secret },
    region: e.S3_REGION || 'us-east-1',
    ...storageBuckets(e),
    verifyTls,
    autoCreate: flag(e.S3_AUTO_CREATE_BUCKETS, internal === local, 'S3_AUTO_CREATE_BUCKETS'),
    pathStyle: flag(e.S3_FORCE_PATH_STYLE, true, 'S3_FORCE_PATH_STYLE'),
  };
}
export class BucketError extends Error {
  constructor(
    readonly code: 'ERR_S3_BUCKET_NOT_FOUND' | 'ERR_S3_BUCKET_ACCESS' | 'ERR_S3_BUCKET_UNAVAILABLE',
  ) {
    super(code);
  }
}
