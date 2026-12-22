import {
  S3Client,
  GetObjectCommand,
  PutObjectCommand,
  DeleteObjectCommand,
  HeadObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'node:stream';
import { env } from './db';
export class Objects {
  private client: S3Client;
  constructor(endpoint: string) {
    this.client = new S3Client({
      endpoint,
      forcePathStyle: true,
      region: 'us-east-1',
      credentials: { accessKeyId: 'pulseflow-app', secretAccessKey: env('S3_APP_SECRET') },
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 4000, requestTimeout: 60000 },
    });
  }
  async bucketExists(b: string) {
    await this.client.send(new HeadBucketCommand({ Bucket: b }));
    return true;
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
