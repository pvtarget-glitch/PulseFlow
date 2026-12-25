import { requests, latency, httpLabel } from '../../../packages/runtime/metrics';
import { Admin } from './admin';
import { BucketError } from '../../../packages/runtime/s3-config';
import { realtime } from './realtime';
import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import { Access, rt } from './auth';
import { Errors, Http, throttleProvider, redisThrottle } from './http';
import { ctx, log } from '../../../packages/runtime';
import { dispatcher } from '../../../packages/runtime/outbox';
import { correlation } from '../../../packages/shared-crypto/identity';
@Module({
  imports: [
    ThrottlerModule.forRoot({ throttlers: [{ ttl: 60000, limit: 120 }], storage: redisThrottle }),
  ],
  controllers: [Http, Admin],
  providers: [Access, throttleProvider],
})
class Gateway {}
async function boot() {
  await rt.start(true);
  const app = await NestFactory.create(Gateway, { bodyParser: false, logger: false });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const start = performance.now();
    res.once('finish', () => {
      const labels = httpLabel(req.method, req.route?.path);
      requests.inc({ ...labels, status_code: String(res.statusCode) });
      latency.observe(labels, (performance.now() - start) / 1000);
    });
    const id = correlation(req.header('x-request-id'));
    res.setHeader('X-Request-Id', id);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (process.env.PUBLIC_ORIGIN?.startsWith('https://'))
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    ctx.run(id, () => {
      res.on('finish', () =>
        log.info({ traceId: id, status: res.statusCode, method: req.method }, 'http'),
      );
      next();
    });
  });
  app.use(
    express.json({
      limit: '256kb',
      verify(req, _r, b) {
        (req as Request & { rawBody: Buffer }).rawBody = b;
      },
    }),
  );
  app.useGlobalFilters(new Errors());
  const server = await app.listen(3000, '0.0.0.0');
  server.requestTimeout = 65000;
  server.headersTimeout = 15000;
  const stop = dispatcher(rt),
    stopRealtime = await realtime(server);
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await stopRealtime();
    await app.close();
    await stop();
    await rt.close();
  };
  process.once('SIGTERM', () => void close());
  process.once('SIGINT', () => void close());
}
boot().catch((e: unknown) => {
  log.fatal({ code: e instanceof BucketError ? e.code : 'ERR_STARTUP' }, 'gateway startup failed');
  process.exit(1);
});
