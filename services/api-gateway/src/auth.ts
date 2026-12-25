import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { SetMetadata, CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { EntityManager } from 'typeorm';
import { env } from '../../../packages/runtime/db';
import { Runtime } from '../../../packages/runtime';
import { Fault, opaque, digest, KeyRing } from '../../../packages/shared-crypto';
import { uuid4 } from '../../../packages/shared-crypto/identity';
export const rt = new Runtime(),
  ring = new KeyRing(env('KEY_DIR'), env('TOKEN_ISSUER'));
const issuer = env('OIDC_ISSUER'),
  back = env('OIDC_BACKCHANNEL'),
  origin = env('PUBLIC_ORIGIN'),
  redirect = origin + '/api/v1/auth/sso/callback',
  client = 'pulseflow-api';
const oidcKeys = createRemoteJWKSet(new URL(back + '/protocol/openid-connect/certs'), {
  timeoutDuration: 4000,
});
type Profile = { id: string; role: 'ADMIN' | 'USER' };
export type UserReq = Request & { actor?: Profile };
export const invalid = () => new Fault(401, 'ERR_AUTH', 'Authentication failed');
export async function identity(token: string) {
  try {
    const p = await ring.verify(token);
    if (!p.sub || !uuid4.test(p.sub)) throw invalid();
    const [actor] = await rt.db.query<Profile[]>('SELECT id,role FROM users WHERE id=$1', [p.sub]);
    if (!actor) throw invalid();
    return actor;
  } catch {
    throw invalid();
  }
}
export const Roles = (...roles: string[]) => SetMetadata('roles', roles);
@Injectable()
export class Access implements CanActivate {
  constructor(private reflector: Reflector) {}
  async canActivate(c: ExecutionContext) {
    const req = c.switchToHttp().getRequest<UserReq>(),
      header = req.header('authorization') || '';
    if (!header.startsWith('Bearer ')) throw invalid();
    req.actor = await identity(header.slice(7));
    const roles = this.reflector.getAllAndOverride<string[]>('roles', [
      c.getHandler(),
      c.getClass(),
    ]);
    if (roles?.length && !roles.includes(req.actor.role))
      throw new Fault(403, 'ERR_ROLE', 'Forbidden');
    return true;
  }
}
export function panelOrigin() {
  const u = new URL(process.env.ADMIN_UI_ORIGIN || 'http://localhost:3002');
  if (
    u.origin !== u.href.replace(/\/$/, '') ||
    (u.protocol !== 'https:' &&
      !(u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname)))
  )
    throw Error('Invalid panel origin');
  return u.origin;
}
export async function login(res: Response, panel = false) {
  const verifier = opaque(),
    state = opaque(),
    nonce = opaque(),
    bind = opaque();
  await rt.redis.set(
    'oidc:' + digest(state),
    JSON.stringify({ verifier, nonce, bind: digest(bind), panel }),
    'EX',
    300,
  );
  res.cookie('pf_sso', bind, {
    httpOnly: true,
    sameSite: 'lax',
    secure: origin.startsWith('https:'),
    maxAge: 300000,
    path: '/api/v1/auth/sso/callback',
  });
  const u = new URL(issuer + '/protocol/openid-connect/auth');
  u.search = new URLSearchParams({
    client_id: client,
    redirect_uri: redirect,
    response_type: 'code',
    scope: 'openid email profile',
    nonce,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  res.redirect(302, u.href);
}
const stateLua =
  "local v=redis.call('GET',KEYS[1]);if v and cjson.decode(v).bind==ARGV[1] then redis.call('DEL',KEYS[1]);return v;end return nil";
async function pair(tx: EntityManager, p: Profile) {
  const refreshToken = opaque(),
    accessToken = await ring.issue(p.id, p.role);
  await tx.query("INSERT INTO refresh_sessions VALUES ($1,$2,now()+interval '7 days')", [
    digest(refreshToken),
    p.id,
  ]);
  return { accessToken, refreshToken, expiresIn: 600 };
}
export async function callback(req: Request, res: Response) {
  const { state, code } = req.query;
  const bind = /\bpf_sso=([\w-]{43})(?:;|$)/.exec(req.header('cookie') || '')?.[1];
  if (
    !bind ||
    typeof state !== 'string' ||
    !/^[-\w]{43}$/.test(state) ||
    typeof code !== 'string' ||
    code.length > 2048
  )
    throw invalid();
  const v = await rt.redis.eval(stateLua, 1, 'oidc:' + digest(state), digest(bind));
  if (typeof v !== 'string') throw invalid();
  res.clearCookie('pf_sso', { path: '/api/v1/auth/sso/callback' });
  const a = JSON.parse(v) as { verifier: string; nonce: string; panel?: boolean };
  const resp = await fetch(back + '/protocol/openid-connect/token', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: a.verifier,
      client_id: client,
      redirect_uri: redirect,
    }),
  });
  if (!resp.ok) throw invalid();
  let p;
  try {
    const r = (await resp.json()) as { id_token: string };
    p = (
      await jwtVerify(r.id_token, oidcKeys, {
        issuer,
        audience: client,
        algorithms: ['RS256'],
        requiredClaims: ['sub', 'exp', 'iat', 'email', 'nonce'],
      })
    ).payload;
  } catch {
    throw invalid();
  }
  if (
    p.nonce !== a.nonce ||
    typeof p.email !== 'string' ||
    p.email_verified !== true ||
    !p.sub ||
    (((Array.isArray(p.aud) && p.aud.length > 1) || p.azp !== undefined) && p.azp !== client)
  )
    throw invalid();
  const role = Array.isArray(p.roles) && p.roles.includes('ADMIN') ? 'ADMIN' : 'USER';
  const tokens = await rt.db.transaction(async (tx) => {
    const [u] = await tx.query<Profile[]>(
      'INSERT INTO users(sso_subject,email,role) VALUES($1,$2,$3) ON CONFLICT(sso_subject) DO UPDATE SET email=excluded.email,role=excluded.role,updated_at=now() RETURNING id,role',
      [p.sub, p.email, role],
    );
    return pair(tx, u);
  });
  if (!a.panel) return tokens;
  const handoff = opaque();
  await rt.redis.set('panel:' + digest(handoff), JSON.stringify(tokens), 'EX', 45);
  res.cookie('pf_panel', handoff, {
    httpOnly: true,
    secure: origin.startsWith('https:'),
    sameSite: 'strict',
    maxAge: 45000,
    path: '/api/v1/admin-auth/exchange',
  });
  res.redirect(303, panelOrigin() + '/admin/');
}
export async function panelExchange(req: Request, res: Response) {
  if (req.get('origin') !== panelOrigin()) throw invalid();
  const handoff = /(?:^|;\s*)pf_panel=([\w-]{43})(?:;|$)/.exec(req.get('cookie') || '')?.[1];
  res.clearCookie('pf_panel', { path: '/api/v1/admin-auth/exchange' });
  if (!handoff) return { authenticated: false };
  const result = await rt.redis.getdel('panel:' + digest(handoff));
  if (!result) return { authenticated: false };
  return { authenticated: true, ...JSON.parse(result) };
}
export async function refresh(raw: unknown) {
  if (typeof raw !== 'string' || !/^[-\w]{43}$/.test(raw)) throw invalid();
  return rt.db.transaction(async (tx) => {
    const [s] = await tx.query<{ user_id: string }[]>(
      'WITH used AS (DELETE FROM refresh_sessions WHERE token_hash=$1 AND expires_at>now() RETURNING user_id) SELECT * FROM used',
      [digest(raw)],
    );
    if (!s) throw invalid();
    const [u] = await tx.query<Profile[]>('SELECT id,role FROM users WHERE id=$1', [s.user_id]);
    return pair(tx, u);
  });
}
