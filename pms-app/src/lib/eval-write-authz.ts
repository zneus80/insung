import type { Organization } from '@/types';
import { getEffectiveEvalRole, getDescendantOrgIds } from './approval-filters';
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
  const canWriteOpinions = !leadsUnit
    && (eff === 'TEAM_LEAD' || eff === 'HQ_HEAD' || eff === 'EXEC_SUB' || actor.role === 'TEAM_LEAD');
  const ledHq = orgs.filter(o => o.leaderId === actor.id && o.type === 'HEADQUARTERS');
  const myOrg = home ? byId.get(home) : undefined;
  const fallbackHq = ledHq.length === 0 && myOrg?.type === 'HEADQUARTERS'
    && (actor.role === 'EXECUTIVE' || actor.role === 'TEAM_LEAD') ? [myOrg] : [];
  const hqOrgs = [...ledHq, ...fallbackHq];
  const isHqHead = hqOrgs.length > 0;
  const isExecSub = eff === 'EXEC_SUB';
  const ledDesc = orgs.filter(o => o.leaderId === actor.id).flatMap(o => getDescendantOrgIds(o.id, orgs));
  let opinionScope: Set<string>;
  if (isExecSub && home) opinionScope = new Set([...getDescendantOrgIds(home, orgs), ...ledDesc]);
  else if (isHqHead) opinionScope = new Set(hqOrgs.flatMap(o => getDescendantOrgIds(o.id, orgs)));
  else opinionScope = new Set([...(home ? [home] : []), ...ledDesc]);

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
    // 관여 단위가 없으면 본인 소속 기준 평가 단위(책임자 미지정 환경)
    if (roleByUnit.size === 0 && home) {
      const fb = nearestEvalUnitId(home, orgs);
      const fbUnit = fb ? byId.get(fb) : undefined;
      if (fbUnit) roleByUnit.set(fbUnit.id, higherExecOf(fbUnit) ? 'FINAL' : 'SOLE');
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
