// 임시 비밀번호 생성 — 계정 등록·비밀번호 초기화 때마다 새로 만든다.
// (기존: 전 직원 공통 고정 문자열 → 초기화 직후 누구나 그 계정으로 로그인 가능했음)
// 서버(Node)·브라우저 공용: Web Crypto 의 getRandomValues 사용.

const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';   // 혼동 문자(I, O) 제외
const LOWER = 'abcdefghijkmnpqrstuvwxyz';   // l, o 제외
const DIGIT = '23456789';                   // 0, 1 제외
const SYMBOL = '!@#$%';

function pick(chars: string, n: number): string[] {
  const out: string[] = [];
  // 편향 없는 추출 — 범위를 벗어난 난수는 버린다
  const limit = 256 - (256 % chars.length);
  while (out.length < n) {
    const buf = new Uint8Array(n * 2);
    globalThis.crypto.getRandomValues(buf);
    for (const b of buf) {
      if (b < limit && out.length < n) out.push(chars[b % chars.length]);
    }
  }
  return out;
}

/** 12자 임시 비밀번호 — 대문자·소문자·숫자·기호를 각각 1자 이상 포함 */
export function generateTempPassword(): string {
  const chars = [
    ...pick(UPPER, 3), ...pick(LOWER, 5), ...pick(DIGIT, 3), ...pick(SYMBOL, 1),
  ];
  // Fisher–Yates 셔플
  for (let i = chars.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    globalThis.crypto.getRandomValues(buf);
    const j = buf[0] % (i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
