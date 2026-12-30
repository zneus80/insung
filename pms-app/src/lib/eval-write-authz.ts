import type { Organization } from '@/types';
import { getEffectiveEvalRole, getDescendantOrgIds, isLeaderUnset, isLeaderlessHome } from './approval-filters';
import { isEvalUnitOrg, nearestEvalUnitId, leadsAnyEvalUnit } from './org-eval';
import { isEvalExcluded } from './eval-exclusion';

/**
 * 개인평가 '쓰기' 권한 판정 — 서버(/api/evaluation/grade)가 사용한다.
 *
 * 등급·의견·확정 기록은 서버만 쓴다(firestore.rules 에서 평가자의 직접 쓰기를 막음).
 * 서버는 화면이 지금 허용하는 것과 '똑같은 사람·대상'만 통과시켜야 하므로, 두 화면의 판정을 그대로 옮긴다.
 *   · 팀원평가(의견) 화면   evaluation/team/page.tsx  — 누가 누구에게 1차/2차 의견을 내는가
 *   · 평가등급확정 화면     evaluation/page.tsx       — 평가 단위별로 누가 배정·확정·최종 확정하는가
 * ⚠️ 화면의 대상자·역할 규칙을 바꾸면 여기도 함께 바꿔야 한다(어긋나면 화면에서는 되는데 저장이 거부된다).
 */

/** 권한 판정에 필요한 최소 사용자 정보 */
export interface EvalPerson {
  id: string;
  role: string;
  organizationId?: string | null;
  isActive?: boolean;
  hireDate?: string | null;
  /** 휴직 처리 여부 — 켜져 있으면 평가 제외(lib/eval-exclusion.ts) */
  isOnLeave?: boolean;
  name?: string;
}

/** 의견 종류 — LEAD: 1차(팀장 의견 칸) / HQ: 2차(본부장 의견 칸) */
export type OpinionKind = 'LEAD' | 'HQ';
/** 평가 단위에서의 확정 역할 — SOLE: 단독 확정 / UNIT: 본부 확정(1차) / FINAL: 최종 확정(2차) */
export type ConfirmRole = 'SOLE' | 'UNIT' | 'FINAL';

export interface EvalWriteCtx {
  /** 팀원평가(의견) 화면을 쓰는 사람인가 */
  canWriteOpinions: boolean;
  /** 본부장 방식(팀원에게는 2차, 팀장에게는 1차 의견)인가 */
  isHqHead: boolean;
  /** 대상자에게 낼 수 있는 의견 종류. 내 대상자가 아니면 null */
  opinionKindFor(target: EvalPerson): OpinionKind | null;
  /** 평가등급확정 화면을 쓰는 사람인가 */
  canConfirm: boolean;
  /** 평가 단위에서의 내 역할. 관여하지 않는 단위면 null */
  confirmRoleOfUnit(unitId: string): ConfirmRole | null;
  /** 대상자가 속한 평가 단위 id(소속 조직에서 위로 가장 가까운 단위) */
  unitOf(target: EvalPerson): string | null;
  /** 평가 단위의 평가 대상자 — 활성 팀원·팀장(화면 명단과 동일). exempt 는 평가 제외 대상(휴직자·하반기 입사자 — 등급 배정·확정 제외) */
  membersOfUnit(unitId: string, year: number): { person: EvalPerson; exempt: boolean }[];
}

/**
 * @param actor    요청자
 * @param allOrgs  조직 전체(보관 포함) — 화면과 같이 유효 역할은 전체로, 범위·평가 단위는 보관 제외로 계산
 * @param users    화면이 보는 사용자 목록(표시범위 잠금으로 숨긴 인원은 호출 측에서 제외)
 */
export function buildEvalWriteCtx(actor: EvalPerson, allOrgs: Organization[], users: EvalPerson[]): EvalWriteCtx {
  const orgs = allOrgs.filter(o => !o.archivedAt);
  const byId = new Map(orgs.map(o => [o.id, o]));
  const roleById = new Map(users.map(u => [u.id, u.role]));
  const home = actor.organizationId ?? undefined;

  // AuthContext 와 동일(조직 전체 기준)
  const eff = getEffectiveEvalRole(actor.id, actor.role, home, allOrgs);
  const leadsUnit = leadsAnyEvalUnit(actor.id, allOrgs);

  // ── 팀원평가(의견) 화면 ──
  //  역할만 있고 평가 권한이 없는 계정(유효 역할 MEMBER — 다른 사람이 책임자인 조직에 소속만 된 팀장 역할)은 의견을 낼 수 없다.
  const canWriteOpinions = !leadsUnit
    && (eff === 'TEAM_LEAD' || eff === 'HQ_HEAD' || eff === 'EXEC_SUB' || (actor.role === 'TEAM_LEAD' && eff !== 'MEMBER'));
  const ledHq = orgs.filter(o => o.leaderId === actor.id && o.type === 'HEADQUARTERS');
  const myOrg = home ? byId.get(home) : undefined;
  // 책임자 미지정 보정 — 소속 팀·본부의 책임자가 비어 있을 때만(2026-12-29)
  const homeUnset = isLeaderlessHome(myOrg);
  const fallbackHq = ledHq.length === 0 && myOrg?.type === 'HEADQUARTERS' && homeUnset
    && (actor.role === 'EXECUTIVE' || actor.role === 'TEAM_LEAD') ? [myOrg] : [];
  const hqOrgs = [...ledHq, ...fallbackHq];
  const isHqHead = hqOrgs.length > 0;
  const isExecSub = eff === 'EXEC_SUB';
  const ledDesc = orgs.filter(o => o.leaderId === actor.id).flatMap(o => getDescendantOrgIds(o.id, orgs));
  let opinionScope: Set<string>;
  if (isExecSub && home) opinionScope = new Set([...getDescendantOrgIds(home, orgs), ...ledDesc]);
  else if (isHqHead) opinionScope = new Set(hqOrgs.flatMap(o => getDescendantOrgIds(o.id, orgs)));
  else opinionScope = new Set([...(home && homeUnset ? [home] : []), ...ledDesc]);   // 본인이 책임자인 소속 조직은 ledDesc 에 있다

  function opinionKindFor(target: EvalPerson): OpinionKind | null {
    if (!canWriteOpinions) return null;
    if (!target.isActive || target.id === actor.id) return null;
    if (!target.organizationId || !opinionScope.has(target.organizationId)) return null;
    const wide = isExecSub || isHqHead;   // 본부장·차순위 임원은 팀장도 평가 대상
    if (!(target.role === 'MEMBER' || (wide && target.role === 'TEAM_LEAD'))) return null;
    return isHqHead && target.role === 'MEMBER' ? 'HQ' : 'LEAD';
  }

  // ── 평가등급확정 화면 ──
  const canConfirm = eff === 'EXEC_TOP' || leadsUnit;
  // 단위 위쪽에서 가장 가까운 임원(EXECUTIVE) 리더 — 없으면 단위 리더가 단독 확정
  function higherExecOf(unit: Organization): string | null {
    let cur = unit.parentId ? byId.get(unit.parentId) : undefined;
    for (let guard = 0; cur && guard < 50; guard++) {
      if (cur.leaderId && roleById.get(cur.leaderId) === 'EXECUTIVE') return cur.leaderId;
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return null;
  }
  const roleByUnit = new Map<string, ConfirmRole>();
  if (canConfirm) {
    for (const u of orgs.filter(o => isEvalUnitOrg(o, orgs))) {
      const higher = higherExecOf(u);
      if (u.leaderId === actor.id) roleByUnit.set(u.id, higher ? 'UNIT' : 'SOLE');
      else if (higher === actor.id) roleByUnit.set(u.id, 'FINAL');
    }
    // 관여 단위가 없으면 본인 소속 조직이 곧 평가 단위이고 그 책임자가 비어 있을 때만 그 단위를 맡는다(책임자 미지정 보정).
    //  다른 사람이 책임자인 단위, 소속 조직 위쪽의 단위(부문 전체 등)를 소속만으로 맡지 않는다(2026-12-29).
    if (roleByUnit.size === 0 && home) {
      const fb = nearestEvalUnitId(home, orgs);
      const fbUnit = fb ? byId.get(fb) : undefined;
      if (fbUnit && fbUnit.id === home && isLeaderUnset(fbUnit)) roleByUnit.set(fbUnit.id, higherExecOf(fbUnit) ? 'FINAL' : 'SOLE');
    }
  }

  const unitByOrg = new Map<string, string | null>();
  function unitOfOrg(orgId?: string | null): string | null {
    if (!orgId) return null;
    if (!unitByOrg.has(orgId)) unitByOrg.set(orgId, nearestEvalUnitId(orgId, orgs));
    return unitByOrg.get(orgId) ?? null;
  }

  return {
    canWriteOpinions,
    isHqHead,
    opinionKindFor,
    canConfirm,
    confirmRoleOfUnit: unitId => roleByUnit.get(unitId) ?? null,
    unitOf: target => unitOfOrg(target.organizationId),
    membersOfUnit: (unitId, year) => users
      .filter(u => !!u.isActive && (u.role === 'MEMBER' || u.role === 'TEAM_LEAD') && unitOfOrg(u.organizationId) === unitId)
      .map(person => ({ person, exempt: isEvalExcluded(person, year) })),
  };
}

/**
 * 다른 사람이 써 둔 추천(의견)의 작성자가 지금도 이 대상자의 같은 칸을 쓸 수 있는가 (2026-12-30 개발자 결정).
 *
 * 추천은 쓴 사람의 것이다 — 같은 대상자의 같은 칸을 쓸 수 있는 평가자가 둘 이상일 때(차순위 임원과 팀장,
 * 본부가 아닌 상위 조직의 책임자와 그 아래 팀의 팀장 등) 한 사람이 쓴 추천을 다른 자격자가 덮어쓰거나 회수하지 못한다.
 *  · true  → 작성자가 지금도 쓸 수 있다: 다른 평가자는 수정·회수할 수 없다
 *  · false → 작성자가 자리를 옮기거나 비활성화·삭제되어 더는 쓸 수 없다: 지금의 자격자가 이어받는다
 * 서버(/api/evaluation/grade)가 판정하고, 팀원평가 화면이 같은 함수로 입력란을 잠근다.
 *
 * @param author 작성자 — 사용자 문서가 없거나 비활성화(isActive 가 정확히 false)됐으면 null 을 넘긴다
 */
export function opinionAuthorHolds(
  author: EvalPerson | null | undefined,
  target: EvalPerson,
  kind: OpinionKind,
  allOrgs: Organization[],
  users: EvalPerson[],
): boolean {
  return !!author && buildEvalWriteCtx(author, allOrgs, users).opinionKindFor(target) === kind;
}

/** 최종 확정된 평가인가 */
export function isFinalStatus(status: unknown): boolean {
  return status === 'EXEC_CONFIRMED' || status === 'PUBLISHED';
}

/**
 * '본부 확정(1차)' 된 평가인가 — status=HQ_REVIEWED 는 본부장 2차 의견 제출에도 쓰이므로
 * 본부 확정 표식(unitConfirmedBy)이 있을 때만 확정으로 본다(평가등급확정 화면과 동일).
 */
export function isUnitConfirmed(e: { status?: unknown; unitConfirmedBy?: unknown } | null | undefined): boolean {
  return !!e && e.status === 'HQ_REVIEWED' && !!e.unitConfirmedBy;
}

/**
 * 본부 확정(1차) 표식이 '그 평가 단위의 확정자'를 묶는가 — 등급 배정·해제·단위 확정의 잠금 판정(서버와 평가등급확정 화면 공용).
 *
 * 단독 확정(SOLE) 단위에는 1차 확정 단계가 없다(확정자 위에 최종 확정자가 없다). 그런 단위 사람의 문서에 본부 확정 표식이
 * 남아 있는 것은 **다른 평가 단위에서 본부 확정을 받은 뒤 옮겨 온 경우**(또는 확정 도중 조직 구조가 바뀐 경우)뿐이고,
 * 그 표식은 이 단위에서 풀어 줄 사람(수정요청)도 최종 확정할 사람도 없다. 종전에는 그 사람만 배정·해제가 거절되고
 * '평가완료'에서도 조용히 빠져, 화면은 전원 확정이라고 알리는데 그 사람은 확정되지 않은 채 남았다.
 * 기록은 사람을 따라간다(2026-12-30 개발자 원칙) — 단독 확정자에게 그 표식은 '배정된(확정 전) 등급'이다:
 * 다시 배정·해제할 수 있고, 평가완료 때 함께 최종 확정된다.
 * 2단계 단위(UNIT·FINAL)에서는 종전대로다 — 본부 확정자는 고치지 못하고, 최종 확정자가 확정하거나 수정요청으로 푼다.
 *
 * @param role 요청자(보는 사람)가 그 평가 단위에서 맡은 확정 역할. 확정자가 아니면 null — 표식은 그대로 효력이 있다
 */
export function unitConfirmBinds(
  e: { status?: unknown; unitConfirmedBy?: unknown } | null | undefined,
  role: ConfirmRole | null | undefined,
): boolean {
  return role !== 'SOLE' && isUnitConfirmed(e);
}
