import { Server } from 'socket.io';
import type { Server as HttpServer } from 'node:http';
import { Telegraf } from 'telegraf';
import { rt, ring, identity, panelOrigin } from './auth';
import { ctx, log } from '../../../packages/runtime';
import { digest } from '../../../packages/shared-crypto';
import { uuid4 } from '../../../packages/shared-crypto/identity';
import { env } from '../../../packages/runtime/db';
export async function realtime(server: HttpServer) {
  const io = new Server(server, {
    maxHttpBufferSize: 16384,
    transports: ['websocket'],
    cors: { origin: [env('PUBLIC_ORIGIN'), panelOrigin()] },
    allowRequest(req, cb) {
      cb(
        null,
        !req.headers.origin || [env('PUBLIC_ORIGIN'), panelOrigin()].includes(req.headers.origin),
      );
    },
  });
  io.use(async (s, next) => {
    try {
      const token =
        s.handshake.auth.token || s.handshake.headers.authorization?.replace(/^Bearer /, '');
      if (typeof token !== 'string' || token.length > 8192) throw Error();
      const actor = await identity(token);
      const claims = await ring.verify(token);
      s.data.uid = actor.id;
      s.data.expires = claims.exp!;
      next();
    } catch {
      next(Error('Unauthorized'));
    }
  });
  io.on('connection', (socket) => {
    void socket.join('user:' + socket.data.uid);
    const timer = setTimeout(
      () => socket.disconnect(true),
      Math.max(1, socket.data.expires * 1000 - Date.now()),
    );
    socket.once('disconnect', () => clearTimeout(timer));
  });
  const admin = io.of('/admin');
  admin.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth.token;
      if (typeof token !== 'string' || token.length > 8192) throw Error();
      const a = await identity(token);
      if (a.role !== 'ADMIN') throw Error();
      const claims = await ring.verify(token);
      socket.data.uid = a.id;
      socket.data.expires = claims.exp!;
      next();
    } catch {
      next(Error('Forbidden'));
    }
  });
  admin.on('connection', (socket) => {
    const timer = setTimeout(
      () => socket.disconnect(true),
      Math.max(1, socket.data.expires * 1000 - Date.now()),
    );
    socket.once('disconnect', () => clearTimeout(timer));
  });
  const bot = process.env.TELEGRAM_BOT_TOKEN
    ? new Telegraf(process.env.TELEGRAM_BOT_TOKEN)
    : undefined;
  let botRunning = false;
  if (bot) {
    bot.start(async (c) => {
      if (c.chat.type !== 'private' || !/^[-\w]{43}$/.test(c.startPayload)) return;
      const uid = await rt.redis.getdel('tg:' + digest(c.startPayload));
      if (!uid) {
        await c.reply('Ссылка недействительна или устарела.');
        return;
      }
      try {
        await rt.db.transaction(async (tx) => {
          await tx.query('UPDATE users SET telegram_chat_id=$1,updated_at=now() WHERE id=$2', [
            String(c.chat.id),
            uid,
          ]);
          await tx.query(
            "INSERT INTO audit_logs(actor_id,action,resource_id) VALUES($1,'telegram.link',$1)",
            [uid],
          );
        });
        await c.reply('Аккаунт привязан.');
      } catch {
        await c.reply('Привязка не выполнена. Создайте новый код.');
      }
    });
    bot.command('status', async (c) => {
      if (c.chat.type !== 'private') return;
      const [u] = await rt.db.query(
        'SELECT id,quota_limit,quota_used FROM users WHERE telegram_chat_id=$1',
        [String(c.chat.id)],
      );
      if (!u) {
        await c.reply('Аккаунт не привязан.');
        return;
      }
      const rows = await rt.db.query<{ id: string; status: string }[]>(
        'SELECT id,status FROM tasks WHERE user_id=$1 ORDER BY created_at DESC LIMIT 3',
        [u.id],
      );
      await c.reply(
        [
          'Квота: ' + u.quota_used + '/' + u.quota_limit,
          ...rows.map((r) => r.id + ': ' + r.status),
        ].join('\n'),
      );
    });
    bot.catch(() => log.warn('telegram update failed'));
    void bot
      .launch({}, () => {
        botRunning = true;
      })
      .catch(() => log.error('telegram polling unavailable'));
  }
  const sub = rt.redis.duplicate();
  sub.on('error', () => log.warn('event subscriber unavailable'));
  sub.on('message', (_channel, raw) => {
    void (async () => {
      const e = JSON.parse(raw) as {
        userId: string;
        taskId: string;
        traceId: string;
        status: string;
      };
      if (!uuid4.test(e.userId) || !uuid4.test(e.taskId) || !uuid4.test(e.traceId)) return;
      await ctx.run(e.traceId, async () => {
        const r = await rt.own(e.taskId, e.userId);
        if (r.status !== e.status || !['FAILED', 'COMPLETED'].includes(r.status)) return;
        const view = await rt.taskView(r);
        io.to('user:' + e.userId).emit('task.event', {
          taskId: r.id,
          status: r.status,
          resultUrl: view.resultUrl,
          metrics: r.metrics,
          traceId: r.trace_id,
        });
        if (admin.sockets.size) {
          const ids = [...new Set([...admin.sockets.values()].map((s) => s.data.uid))];
          const valid = new Set(
            (
              await rt.db.query<{ id: string }[]>(
                "SELECT id FROM users WHERE role='ADMIN' AND id=ANY($1::uuid[])",
                [ids],
              )
            ).map((x) => x.id),
          );
          for (const s of admin.sockets.values())
            if (valid.has(s.data.uid) && s.data.expires * 1000 > Date.now())
              s.emit('admin.task', {
                taskId: r.id,
                status: r.status,
                at: new Date().toISOString(),
              });
            else s.disconnect(true);
        }
        if (bot && (await rt.redis.set('tg-notify:' + r.id, '1', 'EX', 86400, 'NX'))) {
          const [u] = await rt.db.query('SELECT telegram_chat_id FROM users WHERE id=$1', [
            r.user_id,
          ]);
          if (u?.telegram_chat_id)
            await bot.telegram.sendMessage(
              String(u.telegram_chat_id),
              'Задача ' +
                r.id +
                ': ' +
                r.status +
                (r.metrics ? ' (' + r.metrics.durationMs + ' мс)' : ''),
            );
        }
      });
    })().catch(() => log.warn('event delivery failed; status remains available via API'));
  });
  await sub.subscribe('task.events');
  return async () => {
    if (bot && botRunning) bot.stop('shutdown');
    await sub.quit();
    io.disconnectSockets(true);
    await io.close();
  };
}
