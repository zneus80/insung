/**
 * Cloud Scheduler OIDC 토큰 검증 (서버 전용).
 *
 * 기존 구현은 JWT 의 payload 만 base64 디코드해 iss/email/aud 를 비교했다 — 서명을 확인하지 않아
 * 누구나 같은 claim 을 넣은 토큰을 만들어 백업·스캔·리포트 생성을 실행시킬 수 있었다.
 * 여기서는 Google 공개키(JWKS)로 RS256 서명을 검증한 뒤 claim 을 확인한다.
 */
import { createPublicKey, verify as cryptoVerify } from 'crypto';

const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);

let jwksCache: { keys: any[]; fetchedAt: number } | null = null;

async function getJwks(force = false): Promise<any[]> {
  if (!force && jwksCache && Date.now() - jwksCache.fetchedAt < 60 * 60 * 1000) return jwksCache.keys;
  const res = await fetch(JWKS_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`JWKS fetch ${res.status}`);
  const keys = ((await res.json()) as { keys?: any[] }).keys ?? [];
  jwksCache = { keys, fetchedAt: Date.now() };
  return keys;
}

function b64urlJson(part: string): any {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/** 유효한 Cloud Scheduler 호출이면 true. 환경변수 미설정·서명 불일치·claim 불일치·만료는 모두 false. */
export async function verifySchedulerOidc(token: string): Promise<boolean> {
  try {
    const expectedAud = process.env.SCHEDULER_OIDC_AUDIENCE;
    const expectedEmail = process.env.SCHEDULER_SA_EMAIL;
    if (!expectedAud || !expectedEmail || !token) return false;

    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const header = b64urlJson(parts[0]);
    if (header.alg !== 'RS256' || !header.kid) return false;

    let jwk = (await getJwks()).find(k => k.kid === header.kid);
    if (!jwk) jwk = (await getJwks(true)).find(k => k.kid === header.kid); // 키 교체 직후 대비
    if (!jwk) return false;

    const signatureOk = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      createPublicKey({ key: jwk, format: 'jwk' }),
      Buffer.from(parts[2], 'base64url'),
    );
    if (!signatureOk) return false;

    const p = b64urlJson(parts[1]);
    const now = Math.floor(Date.now() / 1000);
    if (!ISSUERS.has(p.iss)) return false;
    if (p.aud !== expectedAud) return false;
    if (p.email !== expectedEmail || p.email_verified !== true) return false;
    if (typeof p.exp !== 'number' || p.exp < now) return false; // exp 없는 토큰도 거부
    return true;
  } catch (err) {
    console.error('[scheduler-auth] 검증 실패:', err);
    return false;
  }
}
