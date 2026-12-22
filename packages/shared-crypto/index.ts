import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  SignJWT,
  importPKCS8,
  importSPKI,
  exportJWK,
  jwtVerify,
  createLocalJWKSet,
  type JSONWebKeySet,
} from 'jose';
import { uuid4 } from './identity';
export const opaque = () => randomBytes(32).toString('base64url');
export const digest = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
export class Fault extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
export function sign(secret: string, time: string, body: Buffer) {
  return (
    'sha256=' +
    createHmac('sha256', secret)
      .update(time + '.')
      .update(body)
      .digest('hex')
  );
}
type Consume = (key: string, ttl: number) => Promise<boolean>;
export async function verifyMessage(
  secret: string,
  scope: string,
  id: string,
  time: string,
  sig: string,
  body: Buffer,
  consume: Consume,
  now = Date.now(),
) {
  if (!uuid4.test(id) || !/^\d{13}$/.test(time) || !/^sha256=[a-f0-9]{64}$/.test(sig))
    throw new Fault(401, 'ERR_SIGNATURE', 'Invalid signature headers');
  if (Math.abs(now - Number(time)) > 300000)
    throw new Fault(401, 'ERR_SIGNATURE_EXPIRED', 'Signature expired');
  if (!timingSafeEqual(Buffer.from(sig), Buffer.from(sign(secret, time, body))))
    throw new Fault(401, 'ERR_SIGNATURE', 'Invalid signature');
  // The ID is not in the mandated signed bytes. A new ID must not permit reuse.
  if (
    !(await consume(
      'replay:' + scope + ':' + digest(sig),
      Math.max(1, Number(time) + 300001 - now),
    ))
  )
    throw new Fault(401, 'ERR_REPLAY', 'Signature already used');
}
export const accessPolicy = (issuer: string, audience: string) => ({
  algorithms: ['RS256'],
  issuer,
  audience,
  typ: 'JWT',
  requiredClaims: ['sub', 'iat', 'exp'],
});
export class KeyRing {
  constructor(
    private dir: string,
    private issuer: string,
  ) {}
  private async current() {
    const kid = (await readFile(join(this.dir, 'current'), 'utf8')).trim();
    if (!/^[a-f0-9]{32}$/.test(kid)) throw Error('Invalid active key');
    return kid;
  }
  async publicSet(): Promise<JSONWebKeySet> {
    const files = (await readdir(this.dir)).filter((n) => /^[a-f0-9]{32}\.pub$/.test(n));
    return {
      keys: await Promise.all(
        files.map(async (name) => ({
          ...(await exportJWK(
            await importSPKI(await readFile(join(this.dir, name), 'utf8'), 'RS256'),
          )),
          alg: 'RS256',
          use: 'sig',
          kid: name.slice(0, -4),
        })),
      ),
    };
  }
  async issue(subject: string, role: string, aud = 'pulseflow-api', lifetime = 600) {
    const kid = await this.current();
    const k = await importPKCS8(await readFile(join(this.dir, kid + '.key'), 'utf8'), 'RS256');
    return new SignJWT({ role })
      .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
      .setSubject(subject)
      .setIssuer(this.issuer)
      .setAudience(aud)
      .setIssuedAt()
      .setExpirationTime(Math.floor(Date.now() / 1000) + lifetime)
      .sign(k);
  }
  async verify(token: string, aud = 'pulseflow-api') {
    return (
      await jwtVerify(
        token,
        createLocalJWKSet(await this.publicSet()),
        accessPolicy(this.issuer, aud),
      )
    ).payload;
  }
}
