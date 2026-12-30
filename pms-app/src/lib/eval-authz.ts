import type { Organization } from '@/types';
import { getEffectiveEvalRole, getDescendantOrgIds, isLeaderlessHome } from './approval-filters';

/**
 * 평가 데이터 read 스코프 — 요청자가 읽을 수 있는 조직 ID 집합.
 * 서버 프록시(/api/evaluation/*)에서 권한 판정에 사용.
 * 클라이언트 화면(evaluation/team·result)의 scopeOrgIds 계산과 동일하게 맞춘다.
 *
 *  - 팀장(TEAM_LEAD)        → 본인 leader 조직 산하 (∪ 책임자가 비어 있는 home 조직 산하)
 *  - 본부장(HQ_HEAD)        → 본인 HQ 산하 (비-leader 면 책임자가 비어 있는 home HQ 산하)
 *  - 차순위임원(EXEC_SUB)    → home부문 산하 ∪ led 산하
 *  - 최상위임원(EXEC_TOP)    → 본인 leader 조직 산하만 (home 제외, §6-1)
 *  - 그 외(MEMBER)          → [] (본인 데이터만 — 호출 측에서 owner 별도 허용)
 *
 * home(소속 조직)을 범위에 넣는 것은 '책임자 미지정 보정'이다 — 소속 팀·본부의 책임자가 비어 있을 때만 넣는다
 * (본인이 책임자이면 led 에 이미 들어 있다). 다른 사람이 책임자인 조직에 소속만 된 팀장·임원 역할 계정이
 * 그 조직의 평가 자료를 읽지 못하게 한다(2026-12-29). 차순위 임원의 소속 부문은 설계된 범위라 그대로다.
 *
 * HR·CEO 는 전체 접근이므로 이 함수를 호출하지 않고 상위에서 처리한다.
 */
export function computeEvalReadScopeOrgIds(
  uid: string,
  role: string,
  orgId: string | undefined,
  allOrgs: Organization[],
): string[] {
  const led = allOrgs
    .filter(o => o.leaderId === uid)
    .flatMap(o => getDescendantOrgIds(o.id, allOrgs));
  const home = orgId ? getDescendantOrgIds(orgId, allOrgs) : [];
  // 책임자 미지정 보정으로 넣는 소속 조직 — 책임자가 비어 있는 팀·본부일 때만
  const homeOrg = orgId ? allOrgs.find(o => o.id === orgId) : undefined;
  const homeIfUnset = isLeaderlessHome(homeOrg) ? home : [];
  const eff = getEffectiveEvalRole(uid, role, orgId, allOrgs);

  if (eff === 'MEMBER') return [];
  if (eff === 'EXEC_TOP') {
    return Array.from(new Set(led.length ? led : homeIfUnset));
  }
  if (eff === 'EXEC_SUB') {
    return Array.from(new Set([...home, ...led]));
  }
  if (eff === 'HQ_HEAD') {
    const ledHq = allOrgs
      .filter(o => o.leaderId === uid && o.type === 'HEADQUARTERS')
      .flatMap(o => getDescendantOrgIds(o.id, allOrgs));
    const base = ledHq.length ? ledHq : homeIfUnset;
    return Array.from(new Set([...base, ...led]));
  }
  // TEAM_LEAD
  return Array.from(new Set([...homeIfUnset, ...led]));
}

/**
 * 평가 자료 주인의 '지금 소속' — 다른 사람의 평가 자료(개인평가·자기평가·육성면담서·연말평가·근태)를 내려줄지는
 * 이 값이 요청자의 평가 범위(computeEvalReadScopeOrgIds) 안에 있는지로 정한다.
 *
 * 2026-12-30 개발자 원칙: **열람은 사람의 현재 소속 기준이고, 개인의 기록은 사람을 따라간다.**
 *  · 조직을 떠난 사람의 기록(지난 연도 포함)은 그 사람이 지금 소속된 조직의 책임자가 보고, 옛 조직의 책임자는 더는 보지 못한다
 *    — 자기가 썼던 추천·의견·등급이라도.
 *  · 문서에 적힌 소속(organizationId)은 작성·이전 시점의 표시일 뿐이라 열람 판정에 쓰지 않는다.
 *  · 계정이 없거나 비활성(퇴사)이거나 소속이 없으면 null — 그 자료는 책임자 라인 누구에게도 내려주지 않는다(본인·전체 열람자만).
 * 비활성은 다른 서버 경로와 같이 정확히 `isActive === false` 일 때만이다(활성 표시 칸이 없는 계정은 활성).
 */
export function evalOwnerOrgId(
  owner: { isActive?: unknown; organizationId?: unknown } | null | undefined,
): string | null {
  if (!owner || owner.isActive === false) return null;
  return typeof owner.organizationId === 'string' && owner.organizationId ? owner.organizationId : null;
}

/**
 * 평가 문서가 '지금' 어느 조직의 것인가 — 주인의 지금 소속. HR 화면이 평가 문서를 조직별로 묶을 때 쓴다
 * (조직평가 관리에서 등급·배분표를 바꿀 때 무효화할 확정 평가 고르기 — 서버의 평가 단위 인원 판정과 같은 기준).
 * 주인이 목록에 없거나(삭제된 계정·표시범위 잠금으로 빠진 계정) 소속이 비어 있으면 문서에 적힌 소속으로 본다.
 * ※ 열람 판정에는 쓰지 않는다 — 열람은 evalOwnerOrgId(주인을 모르면 내려주지 않는다).
 */
export function evalRecordOrgId(
  record: { userId?: unknown; organizationId?: unknown },
  users: readonly { id: string; organizationId?: unknown }[],
): string | null {
  const owner = users.find(u => u.id === record.userId);
  const current = owner && typeof owner.organizationId === 'string' && owner.organizationId ? owner.organizationId : null;
  if (current) return current;
  return typeof record.organizationId === 'string' && record.organizationId ? record.organizationId : null;
}

/**
 * 사용자 문서 id 로 쓸 수 있는 값인가 — 요청·문서에서 온 값을 그대로 문서 경로에 넣지 않게 한다.
 * Firestore 가 문서 id 로 받지 않는 값('.' · '..' · '__이름__' 꼴)도 거른다(그런 값으로 문서를 읽으면 조회가 오류로 끝난다).
 */
export function isPlainDocId(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= 128 && !v.includes('/')
    && v !== '.' && v !== '..' && !/^__.*__$/.test(v);
}
