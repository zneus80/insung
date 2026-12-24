/**
 * '최고관리자 조회 권한'(users.isCeoViewer) 판정 — 화면·서버 공용 순수 함수(firebase 의존 없음).
 *
 * 조회 권한은 최고관리자가 보는 자료를 '읽기만' 하는 권한이다(2026-12-24 개발자 결정).
 *  · 이 표시가 있는 계정은 최고관리자(role CEO) 자격으로 주어지는 쓰기를 할 수 없다
 *    — 사용자·조직 관리, HR 권한 부여, 개인평가·배분표·평가결과 공개, 마일리지·근태, 다른 사람 목표의 관리자 수정 등.
 *  · 읽기 범위는 그대로다. HR 관리자·HR 마스터 권한으로 하는 일도 이 표시와 무관하다(HR 마스터가 따로 부여한 권한).
 *  · 기준은 Firestore 규칙의 isCeoWriter() 와 같다: 표시가 '없음' 또는 정확히 false 일 때만 쓰기 자격을 인정한다
 *    (true 가 아닌 다른 값으로 검사를 비켜 가지 못하게 — 표시가 조금이라도 있으면 조회 전용으로 본다).
 */
type CeoFlags = { role?: unknown; isCeoViewer?: unknown } | null | undefined;

/** 쓰기 자격이 있는 최고관리자인가 — role 이 CEO 이면서 조회 권한 표시가 없는 계정 */
export function isCeoWriter(u: CeoFlags): boolean {
  if (!u || u.role !== 'CEO') return false;
  return u.isCeoViewer === undefined || u.isCeoViewer === false;
}
