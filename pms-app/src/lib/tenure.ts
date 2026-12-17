/**
 * 입사 기간(근속) 기반 평가 대상 판정 — '해당 평가연도 말(12/31)' 기준.
 *
 * 규칙:
 *  - 자기평가·조직평가 대상: 평가연도 말 기준 입사 6개월 미만(= 하반기 입사자)은 제외.
 *  - 육성면담서 작성 대상: 평가연도 말 기준 입사 3개월 미만은 제외.
 *
 * 입사일(hireDate) 미입력자는 제외하지 않는다(기존 대상 유지) — HR 이 입사일을 입력해야 정확히 적용됨.
 */

/** hireDate(YYYY-MM-DD)로부터 months 개월 시점이 평가연도 말을 넘으면 true(= 연말 기준 months 개월 미만). */
export function isUnderTenureAtYearEnd(
  hireDate: string | undefined | null,
  year: number,
  months: number,
): boolean {
  if (!hireDate) return false;
  // 'YYYY-MM-DD' 는 현지 날짜로 직접 파싱 — new Date('YYYY-MM-DD') 는 UTC 자정으로 해석돼
  // UTC 음수 시간대(예: 미국)에서 하루 앞당겨지는 문제(7/1 → 6/30) 방지.
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(hireDate);
  const d = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(hireDate);
  if (Number.isNaN(d.getTime())) return false;
  const anniversary = new Date(d);
  anniversary.setMonth(anniversary.getMonth() + months);
  const yearEnd = new Date(year, 11, 31, 23, 59, 59, 999); // 평가연도 12/31
  return anniversary.getTime() > yearEnd.getTime();
}

/** 자기평가·조직평가 대상 제외 — 평가연도 말 기준 입사 6개월 미만(하반기 입사자). */
export const isUnder6mAtYearEnd = (hireDate: string | undefined | null, year: number) =>
  isUnderTenureAtYearEnd(hireDate, year, 6);

/** 육성면담서 작성 제외 — 평가연도 말 기준 입사 3개월 미만. */
export const isUnder3mAtYearEnd = (hireDate: string | undefined | null, year: number) =>
  isUnderTenureAtYearEnd(hireDate, year, 3);
