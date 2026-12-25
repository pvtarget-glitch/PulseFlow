import { storageTime } from './metrics';
import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
  CreateBucketCommand,
  type BucketLocationConstraint,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { Agent } from 'node:https';
import { storageConfig, BucketError, type StorageConfig } from './s3-config';
export class Objects {
  private client: S3Client;
  constructor(
    endpoint: string,
    private config: StorageConfig = storageConfig(),
    requestDeadlineMs = 60000,
  ) {
    if (
      !Number.isSafeInteger(requestDeadlineMs) ||
      requestDeadlineMs < 1 ||
      requestDeadlineMs > 60000
    )
      throw Error('Invalid storage request deadline');
    this.client = new S3Client({
      endpoint,
      forcePathStyle: config.pathStyle,
      region: config.region,
      credentials: config.credentials,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 2,
      requestHandler: {
        httpsAgent: new Agent({ keepAlive: true, rejectUnauthorized: config.verifyTls }),
        connectionTimeout: 4000,
        requestTimeout: requestDeadlineMs,
        throwOnRequestTimeout: true,
      },
    });

    this.client.middlewareStack.add(
      (next, ctx) => async (args) => {
        const name = ctx.commandName || 'Other';
        const operation = [
          'CreateBucketCommand',
          'HeadBucketCommand',
          'HeadObjectCommand',
          'PutObjectCommand',
          'GetObjectCommand',
          'DeleteObjectCommand',
        ].includes(name)
          ? name
          : 'Other';
        const bucket = (args.input as { Bucket?: string }).Bucket;
        const end = storageTime.startTimer({
          operation,
          bucket:
            bucket === config.raw ? 'raw' : bucket === config.processed ? 'processed' : 'other',
        });
        try {
          return await next(args);
        } finally {
          end();
        }
      },
      { step: 'initialize', name: 'pulseflowStorageTiming' },
    );
  }
  async bucketExists(b: string) {
    await this.client.send(new HeadBucketCommand({ Bucket: b }));
    return true;
  }
  async ensureBucket(bucket: string, create = this.config.autoCreate) {
    const status = (e: unknown): number | undefined =>
      (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
    try {
      await this.bucketExists(bucket);
      return;
    } catch (e) {
      if (status(e) === 401 || status(e) === 403) throw new BucketError('ERR_S3_BUCKET_ACCESS');
      if (status(e) !== 404) throw new BucketError('ERR_S3_BUCKET_UNAVAILABLE');
      if (!create) throw new BucketError('ERR_S3_BUCKET_NOT_FOUND');
    }
    try {
      await this.client.send(
        new CreateBucketCommand({
          Bucket: bucket,
          ...(this.config.region === 'us-east-1'
            ? {}
            : {
                CreateBucketConfiguration: {
                  LocationConstraint: this.config.region as BucketLocationConstraint,
                },
              }),
        }),
      );
    } catch (e) {
      if ((e as Error).name !== 'BucketAlreadyOwnedByYou')
        throw new BucketError(
          status(e) === 403 ? 'ERR_S3_BUCKET_ACCESS' : 'ERR_S3_BUCKET_UNAVAILABLE',
        );
    }
    await this.ensureBucket(bucket, false);
  }
  async getObject(b: string, k: string) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: b, Key: k }));
    if (!(r.Body instanceof Readable)) throw Error('Missing object stream');
    return r.Body;
  }
  async putObject(
    b: string,
    k: string,
    body: Buffer | Readable,
    size: number,
    metadata: Record<string, string>,
  ) {
    await this.client.send(
      new PutObjectCommand({
        Bucket: b,
        Key: k,
        Body: body,
        ContentLength: size,
        ContentType: metadata['Content-Type'],
      }),
    );
  }
  /** Bun streams a disk-backed Blob at a known length; the private write URL never leaves the worker. */
  async putFileObject(bucket: string, key: string, file: Blob, mime: string) {
    const end = storageTime.startTimer({
      operation: 'PutObjectCommand',
      bucket:
        bucket === this.config.processed
          ? 'processed'
          : bucket === this.config.raw
            ? 'raw'
            : 'other',
    });
    try {
      const signed = await getSignedUrl(
        this.client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          ContentLength: file.size,
          ContentType: mime,
        }),
        { expiresIn: 120, signableHeaders: new Set(['content-length', 'content-type']) },
      );
      const res = await fetch(signed, {
        method: 'PUT',
        body: file,
        headers: { 'Content-Type': mime, 'Content-Length': String(file.size) },
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
        tls: { rejectUnauthorized: this.config.verifyTls },
      });
      await res.body?.cancel();
      if (!res.ok) throw new Error('Artifact upload rejected');
    } catch {
      // Never retain an SDK URL, signed query string, or provider error body in BullMQ.
      throw new Error('Artifact upload failed');
    } finally {
      end();
    }
  }
  async removeObject(b: string, k: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: b, Key: k }));
  }
  async statObject(b: string, k: string) {
    const r = await this.client.send(new HeadObjectCommand({ Bucket: b, Key: k }));
    return { size: r.ContentLength ?? 0 };
  }
  async presignedGetObject(b: string, k: string, ttl: number) {
    return getSignedUrl(this.client, new GetObjectCommand({ Bucket: b, Key: k }), {
      expiresIn: ttl,
    });
  }
  close() {
    this.client.destroy();
  }
}
