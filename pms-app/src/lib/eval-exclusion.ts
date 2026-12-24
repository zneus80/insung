/**
 * 평가 제외 대상 판정 — 화면과 서버(/api/evaluation/grade)가 같은 기준을 쓰도록 한곳에 둔다.
 *
 *  · 휴직자: 사용자 관리에서 '휴직 처리'된 사람(users.isOnLeave). 표시가 켜져 있는 동안 평가에서 빠지고,
 *    '복직 처리'하면 다시 평가 대상이 된다. (2026-12-24)
 *  · 하반기 입사자: 평가연도 말 기준 입사 6개월 미만 (lib/tenure.ts)
 *
 * 제외 대상은 자기평가 제출·팀장/본부장 등급 추천·임원 등급 배정·평가 단위 확정 인원·조직별 평가 인원(배분표 기준)에서 빠진다.
 * 계정·목표·주간업무·육성면담서는 건드리지 않는다.
 */
import { isUnder6mAtYearEnd } from './tenure';

export type EvalExclusionReason = 'LEAVE' | 'TENURE';

export interface EvalExclusionInput {
  hireDate?: string | null;
  isOnLeave?: boolean | null;
}

/** 제외 사유. 평가 대상이면 null. 휴직이 입사 기간보다 먼저다(휴직 표시가 더 분명한 사유). */
export function evalExclusionReason(u: EvalExclusionInput | null | undefined, year: number): EvalExclusionReason | null {
  if (!u) return null;
  if (u.isOnLeave === true) return 'LEAVE';
  if (isUnder6mAtYearEnd(u.hireDate, year)) return 'TENURE';
  return null;
}

/** 평가 제외 대상인가 */
export function isEvalExcluded(u: EvalExclusionInput | null | undefined, year: number): boolean {
  return evalExclusionReason(u, year) !== null;
}

/** 화면·서버 안내 문구에 넣을 사유 설명 */
export function evalExclusionText(reason: EvalExclusionReason, year: number): string {
  return reason === 'LEAVE' ? '휴직 처리됨' : `${year}년 말 기준 입사 6개월 미만`;
}
