import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

export interface TokenClaims { sub: string; exp: number; jti: string }

const b64 = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

export class TokenService {
  private revoked = new Map<string, number>();
  constructor(private readonly secret: string, private readonly ttlSeconds: number, private readonly nowMs: () => number = Date.now) {}

  private sign(body: string): string {
    return createHmac('sha256', this.secret).update(body).digest('base64url');
  }

  issue(userId: string): { token: string; expires_at: string } {
    const claims: TokenClaims = { sub: userId, exp: Math.floor(this.nowMs() / 1000) + this.ttlSeconds, jti: randomUUID() };
    const body = b64(JSON.stringify(claims));
    return { token: `${body}.${this.sign(body)}`, expires_at: new Date(claims.exp * 1000).toISOString() };
  }

  verify(token: string): TokenClaims | null {
    const [body, sig] = token.split('.');
    if (!body || !sig) return null;
    const expected = Buffer.from(this.sign(body));
    const given = Buffer.from(sig);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    try {
      const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TokenClaims;
      const nowS = Math.floor(this.nowMs() / 1000);
      if (typeof c.sub !== 'string' || typeof c.exp !== 'number' || c.exp <= nowS) return null;
      if (this.revoked.has(c.jti)) return null;
      return c;
    } catch {
      return null;
    }
  }

  revoke(c: TokenClaims): void {
    this.revoked.set(c.jti, c.exp);
    const nowS = Math.floor(this.nowMs() / 1000);
    for (const [k, exp] of this.revoked) if (exp <= nowS) this.revoked.delete(k);
  }
}
