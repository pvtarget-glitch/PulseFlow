import {
  authorizeMetric,
  registry,
  renderMetrics,
  tasksCreated,
} from '../../../packages/runtime/metrics';
import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Req,
  Res,
  Body,
  UseGuards,
  HttpCode,
  Injectable,
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { SkipThrottle, ThrottlerGuard, type ThrottlerStorage } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import {
  Access,
  rt,
  ring,
  Roles,
  login,
  panelExchange,
  panelOrigin,
  callback,
  refresh,
  type UserReq,
} from './auth';
import { ingest } from './tasks';
import { Fault, digest, opaque, sign, verifyMessage } from '../../../packages/shared-crypto';
import { uuid4, correlation } from '../../../packages/shared-crypto/identity';
import { ctx, log, type Row } from '../../../packages/runtime';
import { env } from '../../../packages/runtime/db';
import { sources, intent } from '../../../packages/runtime/webhooks';
const hookSources = sources(
  env('WEBHOOK_HMAC'),
  process.env.WEBHOOK_TASK_OWNER,
  process.env.WEBHOOK_SOURCES_JSON,
);
const guid = (v: string) => {
  if (!uuid4.test(v)) throw new Fault(400, 'ERR_ID', 'Invalid identifier');
  return v;
};
const trace = () => ctx.getStore() || randomUUID();
export const throttleProvider = { provide: APP_GUARD, useClass: ThrottlerGuard };
export const redisThrottle: ThrottlerStorage = {
  async increment(key, ttl, limit, blockDuration) {
    const v = (await rt.redis.eval(
      "local b=redis.call('PTTL',KEYS[2]);if b>0 then return {0,b,b} end;local n=redis.call('INCR',KEYS[1]);if n==1 then redis.call('PEXPIRE',KEYS[1],ARGV[1]) end;local e=redis.call('PTTL',KEYS[1]);if n>tonumber(ARGV[2]) then redis.call('SET',KEYS[2],1,'PX',ARGV[3]);return {n,e,tonumber(ARGV[3])} end;return {n,e,0}",
      2,
      'rate:' + key,
      'blocked:' + key,
      ttl,
      limit,
      blockDuration || ttl,
    )) as number[];
    return {
      totalHits: v[0],
      timeToExpire: Math.ceil(v[1] / 1000),
      isBlocked: v[2] > 0,
      timeToBlockExpire: Math.ceil(v[2] / 1000),
    };
  },
};
@Catch()
@Injectable()
export class Errors implements ExceptionFilter {
  catch(e: unknown, h: ArgumentsHost) {
    const r = h.switchToHttp().getResponse<Response>();
    if (r.headersSent) return;
    const status = e instanceof Fault ? e.status : e instanceof HttpException ? e.getStatus() : 500;
    const id = ctx.getStore() || correlation();
    if (status >= 500) log.error({ traceId: id, status }, 'request failed');
    r.status(status)
      .type('application/problem+json')
      .send({
        statusCode: status,
        errorCode:
          e instanceof Fault
            ? e.code
            : status === 429
              ? 'ERR_RATE_LIMIT'
              : status >= 500
                ? 'ERR_INTERNAL'
                : 'ERR_REQUEST',
        message:
          e instanceof Fault
            ? e.message
            : status === 429
              ? 'Too many requests'
              : status >= 500
                ? 'Service unavailable'
                : 'Request rejected',
        traceId: id,
        timestamp: new Date().toISOString(),
      });
  }
}
@Controller()
export class Http {
  @Get('metrics') @SkipThrottle() async prometheus(@Req() req: Request, @Res() res: Response) {
    if (!authorizeMetric(req.get('authorization')))
      throw new Fault(401, 'ERR_METRICS_AUTH', 'Authentication required');
    res.setHeader('content-type', registry.contentType);
    res.send(await renderMetrics(rt));
  }
  @SkipThrottle()
  @Get('health/live')
  live() {
    return { ok: true };
  }
  @SkipThrottle()
  @Get('health/ready')
  async ready() {
    try {
      await rt.ready();
      return { ok: true };
    } catch {
      throw new Fault(503, 'ERR_READY', 'Dependencies unavailable');
    }
  }
  @Get('.well-known/jwks.json') keys() {
    return ring.publicSet();
  }
  @Get('api/v1/admin-auth/login') panelStart(@Res() res: Response) {
    return login(res, true);
  }
  @Post('api/v1/admin-auth/exchange') @HttpCode(200) exchangePanel(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return panelExchange(req, res);
  }
  @Post('api/v1/admin-auth/logout') @HttpCode(200) async logoutPanel(
    @Req() req: Request,
    @Body('refreshToken') token: unknown,
  ) {
    if (
      req.get('origin') !== panelOrigin() ||
      typeof token !== 'string' ||
      !/^[-\w]{43}$/.test(token)
    )
      throw new Fault(400, 'ERR_LOGOUT', 'Invalid panel session');
    await rt.db.query('DELETE FROM refresh_sessions WHERE token_hash=$1', [digest(token)]);
    return { ok: true };
  }
  @Get('api/v1/auth/sso/login') signin(@Res() res: Response) {
    return login(res);
  }
  @Get('api/v1/auth/sso/callback') exchange(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return callback(req, res);
  }
  @Post('api/v1/auth/refresh') @HttpCode(200) renew(@Body('refreshToken') token: unknown) {
    return refresh(token);
  }
  @UseGuards(Access) @Get('api/v1/users/me') async me(@Req() req: UserReq) {
    const [u] = await rt.db.query(
      'SELECT id,email,role,telegram_chat_id IS NOT NULL AS "telegramLinked",quota_limit,quota_used FROM users WHERE id=$1',
      [req.actor!.id],
    );
    return u;
  }
  @UseGuards(Access) @Post('api/v1/users/me/telegram-link') @HttpCode(200) async link(
    @Req() req: UserReq,
  ) {
    const token = opaque();
    await rt.redis.set('tg:' + digest(token), req.actor!.id, 'EX', 600);
    return { link_token: token, expiresIn: 600 };
  }
  @UseGuards(Access) @Post('api/v1/tasks') async create(
    @Req() req: UserReq,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { code, body } = await ingest(
      req,
      req.actor!.id,
      req.header('idempotency-key') || '',
      trace(),
    );
    if (code === 201) tasksCreated.inc({ status: 'PENDING' });
    res.status(code);
    return body;
  }
  @UseGuards(Access) @Get('api/v1/tasks') async list(
    @Req() req: UserReq,
    @Query('status') status?: string,
    @Query('offset') off = '0',
    @Query('limit') lim = '25',
  ) {
    if (
      !/^\d{1,8}$/.test(off) ||
      !/^\d{1,3}$/.test(lim) ||
      +lim < 1 ||
      +lim > 100 ||
      (status && !['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED'].includes(status))
    )
      throw new Fault(400, 'ERR_FILTER', 'Invalid page or status');
    const rows = await rt.db.query<Row[]>(
      'SELECT * FROM tasks WHERE user_id=$1 AND ($2::task_status IS NULL OR status=$2) ORDER BY created_at DESC,id LIMIT $3 OFFSET $4',
      [req.actor!.id, status ?? null, +lim, +off],
    );
    return { items: await Promise.all(rows.map((r) => rt.taskView(r))), offset: +off, limit: +lim };
  }
  @UseGuards(Access) @Get('api/v1/tasks/:id') async get(
    @Req() req: UserReq,
    @Param('id') id: string,
  ) {
    return rt.taskView(await rt.own(guid(id), req.actor!.id));
  }
  @UseGuards(Access) @Post('api/v1/tasks/:id/probe') @HttpCode(200) async probe(
    @Req() req: UserReq,
    @Param('id') id: string,
  ) {
    await rt.own(guid(id), req.actor!.id);
    const b = Buffer.from(JSON.stringify({ taskId: id })),
      time = String(Date.now()),
      token = await ring.issue(req.actor!.id, 'PROBE', 'pulseflow-worker', 30);
    const r = await fetch(env('WORKER_ORIGIN') + '/internal/v1/tasks/sync-probe', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      body: b.toString(),
      headers: {
        'content-type': 'application/json',
        'x-request-id': trace(),
        'x-timestamp': time,
        'x-signature-256': sign(env('INTERNAL_HMAC'), time, b),
        authorization: 'Bearer ' + token,
      },
    });
    if (!r.ok) throw new Fault(502, 'ERR_WORKER', 'Probe unavailable');
    return r.json();
  }
  @Roles('ADMIN')
  @UseGuards(Access)
  @Post('api/v1/admin/users/:id/reset-quota')
  @HttpCode(200)
  async reset(@Req() req: UserReq, @Param('id') id: string) {
    guid(id);
    await rt.db.transaction(async (tx) => {
      const [u] = await tx.query(
        'WITH changed AS (UPDATE users SET quota_used=0,updated_at=now() WHERE id=$1 RETURNING id) SELECT * FROM changed',
        [id],
      );
      if (!u) throw new Fault(404, 'ERR_NOT_FOUND', 'User not found');
      await tx.query(
        "INSERT INTO audit_logs(actor_id,action,resource_id) VALUES($1,'quota.reset',$2)",
        [req.actor!.id, id],
      );
    });
    return { ok: true };
  }
  @Post('api/v1/webhooks/inbound/:source') @HttpCode(202) async inbound(
    @Param('source') source: string,
    @Req() req: Request & { rawBody?: Buffer },
  ) {
    const configured = hookSources.get(source);
    if (!configured) throw new Fault(404, 'ERR_SOURCE', 'Unknown source');
    if (!req.rawBody || !req.body || typeof req.body !== 'object' || Array.isArray(req.body))
      throw new Fault(400, 'ERR_PAYLOAD', 'Expected JSON object');
    const t = req.header('x-timestamp') || '',
      id = req.header('x-request-id') || '',
      signature = req.header('x-signature-256') || '';
    await verifyMessage(
      configured.secret,
      'webhook:' + source,
      id,
      t,
      signature,
      req.rawBody,
      rt.consume,
    );
    await rt.events.collection('webhook_events').insertOne({
      source,
      headers: { 'content-type': 'application/json', 'x-request-id': id, 'x-timestamp': t },
      rawPayload: req.rawBody.toString('utf8'),
      rawBytes: req.rawBody,
      ...intent(configured, req.body),
      signatureValid: true,
      traceId: id,
      receivedAt: new Date(),
    });
    return { accepted: true, traceId: id };
  }
}
