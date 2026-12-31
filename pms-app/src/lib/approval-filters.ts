// 승인대기 관련 공유 필터 로직
// 대시보드 카운트와 사이드바 승인대기함 표시가 항상 일치하도록 한 곳에서 관리한다.

import type { Goal, GoalStatus, Organization, User } from '@/types';
import { isEvalUnitOrg } from './org-eval';

/**
 * Organization 정렬 비교자.
 *  - displayOrder 가 있는 항목 우선 (오름차순)
 *  - 둘 다 있으면 작은 값 먼저, 같으면 이름 가나다순
 *  - 모두 없으면 이름 가나다순
 * 부문/공장(DIVISION) 표시 순서 제어에 활용.
 */
export function compareOrgByDisplayOrder(a: Organization, b: Organization): number {
  const ao = a.displayOrder;
  const bo = b.displayOrder;
  const aHas = typeof ao === 'number' && !Number.isNaN(ao);
  const bHas = typeof bo === 'number' && !Number.isNaN(bo);
  if (aHas && bHas) {
    if (ao !== bo) return (ao as number) - (bo as number);
    return a.name.localeCompare(b.name, 'ko');
  }
  if (aHas) return -1;
  if (bHas) return 1;
  return a.name.localeCompare(b.name, 'ko');
}

/** orgId 기준으로 자신 + 모든 하위 조직 ID 반환 */
export function getDescendantOrgIds(orgId: string, orgs: Organization[]): string[] {
  const result: string[] = [orgId];
  for (const child of orgs.filter(o => o.parentId === orgId)) {
    result.push(...getDescendantOrgIds(child.id, orgs));
  }
  return result;
}

/**
 * 사용자의 스코프 조직 ID 합집합 — 다중 팀·본부·부문 leader 케이스 지원.
 *  - EXECUTIVE/CEO: 본인이 leaderId 인 조직만 → descendants 합집합 (home org 무시; CLAUDE.md §6-1 가시성 원칙)
 *  - TEAM_LEAD/MEMBER 등: home org descendants ∪ 본인이 leaderId 인 조직 descendants
 *  - HR 관리자는 별도 — 호출자가 전사 스코프를 요구하면 직접 처리할 것 (이 헬퍼는 본인 권한 스코프용)
 */
export function getMyScopeOrgIds(
  userId: string,
  userRole: string,
  userOrgId: string | undefined,
  allOrgsRaw: Organization[],
): string[] {
  // 보관(soft-archive)된 조직은 운영 스코프에서 제외 — 임원·팀장 화면에 폐조직이 새지 않도록.
  // (보관 조직은 항상 leaf 이므로 트리 체인 손상 없음)
  const allOrgs = allOrgsRaw.filter(o => !o.archivedAt);
  const led = allOrgs
    .filter(o => o.leaderId === userId)
    .flatMap(o => getDescendantOrgIds(o.id, allOrgs));
  if (userRole === 'EXECUTIVE' || userRole === 'CEO') {
    return Array.from(new Set(led));
  }
  const own = userOrgId ? getDescendantOrgIds(userOrgId, allOrgs) : [];
  return Array.from(new Set([...own, ...led]));
}

/**
 * 그 사람이 목표를 둘 수 있는 조직인지 — 주 소속 조직·책임 조직과 그 산하(보관 조직 제외).
 * 목표 등록 화면의 팀 탭 범위, 보안 규칙(firestore.rules gOrgOk)의 '내 범위'와 같은 기준이다(역할과 무관).
 */
export function isOrgInGoalScope(
  orgId: string,
  userId: string,
  userOrgId: string | undefined,
  allOrgsRaw: Organization[],
): boolean {
  const allOrgs = allOrgsRaw.filter(o => !o.archivedAt);
  if (userOrgId && getDescendantOrgIds(userOrgId, allOrgs).includes(orgId)) return true;
  return allOrgs.some(o => o.leaderId === userId && getDescendantOrgIds(o.id, allOrgs).includes(orgId));
}

/**
 * 목표를 저장할 때의 소속 조직(organizationId).
 *  - 신규: 산하 팀 탭에서 추가하면 그 팀(targetOrgId), 아니면 수행자의 주 소속.
 *  - 수정: 수행자를 바꾸지 않았으면 기존 소속을 그대로 둔다.
 *      겸직 팀장·본부장이 산하 팀에 등록한 목표가 수정·재상신만으로 주 소속으로 옮겨져
 *      결재선·팀 탭·주간보고 연동이 바뀌던 문제를 막는다.
 *      다만 기존 소속이 더는 수행자의 범위(isOrgInGoalScope)가 아니면 종전처럼 주 소속으로 되돌린다
 *      (예: 휴지통에 있던 목표는 조직 이동 때 소속이 갱신되지 않는다 → 복구 후 옛 팀 결재선을 타는 것 방지).
 *      조직 목록을 못 불러와 범위를 판단할 수 없으면 옮기지 않는다.
 *  - 수정 + 수행자 변경: 새 수행자의 주 소속(이관).
 */
export function resolveGoalOrgId(params: {
  /** 수정 대상 목표 — 신규면 생략 */
  editGoal?: Pick<Goal, 'userId' | 'organizationId'>;
  /** 신규 작성 시 선택된 산하 팀 탭 */
  targetOrgId?: string;
  ownerId: string;
  ownerHomeOrgId: string;
  allOrgs: Organization[];
}): string {
  const { editGoal, targetOrgId, ownerId, ownerHomeOrgId, allOrgs } = params;
  if (!editGoal) return targetOrgId || ownerHomeOrgId;
  if (editGoal.userId !== ownerId || !editGoal.organizationId) return ownerHomeOrgId;
  if (allOrgs.length === 0) return editGoal.organizationId;
  return isOrgInGoalScope(editGoal.organizationId, ownerId, ownerHomeOrgId, allOrgs)
    ? editGoal.organizationId
    : ownerHomeOrgId;
}

/** orgId 기준으로 상위 조직 체인 반환 (자신 포함, 아래→위 순서) */
export function getOrgChain(orgId: string, allOrgs: Organization[]): Organization[] {
  const chain: Organization[] = [];
  let current = allOrgs.find(o => o.id === orgId);
  while (current) {
    chain.push(current);
    current = current.parentId ? allOrgs.find(o => o.id === current!.parentId) : undefined;
  }
  return chain;
}

/** 본부 + 부문 모두 존재하는 결재 체인인지 (= 본부장 중간 승인 단계가 의미 있는지) */
export function hasHQInChain(goal: Goal | undefined, allOrgs: Organization[]): boolean {
  if (!goal?.organizationId) return false;
  const chain = getOrgChain(goal.organizationId, allOrgs);
  // 본부장 미지정(leaderId 없음) 본부는 결재 단계로 보지 않는다.
  return chain.some(o => o.type === 'HEADQUARTERS' && !!o.leaderId) && chain.some(o => o.type === 'DIVISION');
}

/** 목표의 팀에 명시적 팀장이 없는 경우 (leaderId 미지정) — 본부장/임원이 1차 대행 */
export function teamHasNoLead(goal: Goal, allOrgs: Organization[]): boolean {
  if (!goal.organizationId) return false;
  const chain = getOrgChain(goal.organizationId, allOrgs);
  const teamOrg = chain.find(o => o.type === 'TEAM');
  return !!teamOrg && !teamOrg.leaderId;
}

export type ApprovalRole = 'TEAM_LEAD' | 'HQ_HEAD' | 'EXEC' | 'TOP_EXEC';

/** 결재 체인 단계 정보 */
export interface ApprovalStage {
  role: ApprovalRole;
  orgId: string;
  orgName: string;
  userId?: string;  // 해당 단계 책임자 (leaderId)
  /** 팀장 미지정 팀의 1차 단계를 대행하는 본부장 — 승인대기함·알림 대상 판정용 */
  proxyUserId?: string;
}

/**
 * 결재 체인 (단계 순서대로). 오너 본인이 차지하는 단계는 자동 제외.
 *  - 팀원 목표: [팀장, (본부장), 임원]
 *  - 팀장 목표: [(본부장), 임원]  ← 팀 = 본인 책임이라 팀장 단계 스킵
 *  - 본부장(HQ 직속) 목표: [임원]   ← HQ 단계 스킵
 */
export function buildApprovalChain(
  goal: Goal,
  allOrgs: Organization[],
  ownerRole: string | undefined,
): ApprovalStage[] {
  const chain = getOrgChain(goal.organizationId, allOrgs);
  const teamOrg = chain.find(o => o.type === 'TEAM');
  const hqOrg = chain.find(o => o.type === 'HEADQUARTERS');
  const divOrg = chain.find(o => o.type === 'DIVISION');
  const stages: ApprovalStage[] = [];

  const isOwnerTL = ownerRole === 'TEAM_LEAD';
  const isOwnerExec = ownerRole === 'EXECUTIVE';
  const ownerOrg = allOrgs.find(o => o.id === goal.organizationId);
  const ownerIsHQDirect = ownerOrg?.type === 'HEADQUARTERS'; // 본부장 본인 목표

  // ① 팀장 단계 — 오너가 팀원(=일반)일 때만
  if (teamOrg && !isOwnerTL && !isOwnerExec) {
    // 팀장 미지정 팀 — 본부장이 1차를 대행(상세 화면 동작과 동일)하므로 대행자를 함께 기록
    const hqProxy = (!teamOrg.leaderId && hqOrg && divOrg && hqOrg.leaderId) ? hqOrg.leaderId : undefined;
    stages.push({
      role: 'TEAM_LEAD', orgId: teamOrg.id, orgName: teamOrg.name, userId: teamOrg.leaderId ?? undefined,
      ...(hqProxy ? { proxyUserId: hqProxy } : {}),
    });
  }
  // ② 본부장 단계 — HQ + DIV 모두 있고, 오너가 본부장 본인(HQ 직속)이 아닐 때
  //   본부장 미지정(leaderId 없음) 본부는 단계 생략 — 승인할 사람이 없어 결재가 멈추는 것 방지.
  if (hqOrg && divOrg && hqOrg.leaderId && !ownerIsHQDirect) {
    stages.push({ role: 'HQ_HEAD', orgId: hqOrg.id, orgName: hqOrg.name, userId: hqOrg.leaderId ?? undefined });
  }
  // ③ 임원 단계 — DIV 가 최종, 없으면 HQ 가 최종 (본부장 본인 목표 제외)
  if (divOrg) {
    stages.push({ role: 'EXEC', orgId: divOrg.id, orgName: divOrg.name, userId: divOrg.leaderId ?? undefined });
  } else if (hqOrg && !ownerIsHQDirect) {
    stages.push({ role: 'EXEC', orgId: hqOrg.id, orgName: hqOrg.name, userId: hqOrg.leaderId ?? undefined });
  }
  // ④ 상위임원 단계 — 부문(DIVISION) 위에 상위조직(DIVISION)이 있을 때만. 오너가 상위임원 본인이면 제외.
  const topOrg = topExecOrgOf(chain);
  if (topOrg && ownerOrg?.id !== topOrg.id) {
    stages.push({ role: 'TOP_EXEC', orgId: topOrg.id, orgName: topOrg.name, userId: topOrg.leaderId ?? undefined });
  }
  return stages;
}

/** 그 결재 단계의 책임자가 목표 수행자 본인인지 */
function stageHeldByOwner(goal: Pick<Goal, 'userId'>, stage: ApprovalStage): boolean {
  return !!goal.userId && stage.userId === goal.userId;
}

/** 현재 처리 대기 중인 stage index (없으면 -1) */
export function currentPendingStageIdx(goal: Goal, chain: ApprovalStage[]): number {
  if (chain.length === 0) return -1;
  if (goal.status === 'PENDING_APPROVAL') {
    // 첫 단계
    return 0;
  }
  if (goal.status === 'LEAD_APPROVED') {
    const hqIdx = chain.findIndex(s => s.role === 'HQ_HEAD');
    if (hqIdx >= 0 && !goal.hqApprovedBy) return hqIdx;
    const execIdx = chain.findIndex(s => s.role === 'EXEC');
    if (execIdx >= 0 && !goal.approvedBy) return execIdx;
    // 상위임원 단계 — 부문 임원 승인(approvedBy) 후
    const topIdx = chain.findIndex(s => s.role === 'TOP_EXEC');
    if (topIdx >= 0 && !goal.topApprovedBy) return topIdx;
    return -1;
  }
  if (goal.status === 'COMPLETED') {
    const tlIdx = chain.findIndex(s => s.role === 'TEAM_LEAD');
    if (tlIdx >= 0 && !goal.completionLeadApprovedBy) return tlIdx;
    // 본부장 단계의 책임자가 수행자 본인이면 건너뛴다(팀장 역할 본부장이 산하 팀에 둔 본인 목표).
    //   본인은 자기 목표를 확인할 수 없어, 이 단계에 머물면 임원 확인으로 넘어가지 못한다.
    //   본부 직속 목표처럼 임원이 바로 확인한다 — 상세 화면(GoalDetailClient hqHeadIsOwner)과 같은 기준.
    const hqIdx = chain.findIndex(s => s.role === 'HQ_HEAD');
    if (hqIdx >= 0 && !goal.completionHqApprovedBy && !stageHeldByOwner(goal, chain[hqIdx])) return hqIdx;
    const execIdx = chain.findIndex(s => s.role === 'EXEC');
    if (execIdx >= 0 && !goal.completionExecApprovedBy) return execIdx;
    const topIdx = chain.findIndex(s => s.role === 'TOP_EXEC');
    if (topIdx >= 0 && !goal.completionTopApprovedBy) return topIdx;
    return -1;
  }
  if (goal.status === 'PENDING_ABANDON') {
    // 포기는 본부장(HQ) 공식 승인 단계가 없음 — 팀장 1차 → 임원 → (상위임원) 순.
    const tlIdx = chain.findIndex(s => s.role === 'TEAM_LEAD');
    if (tlIdx >= 0 && !goal.abandonLeadApprovedBy) return tlIdx;
    const execIdx = chain.findIndex(s => s.role === 'EXEC');
    if (execIdx >= 0 && !goal.abandonExecApprovedBy) return execIdx;
    // 상위임원 포기 최종 — 부문 임원 포기 승인(abandonExecApprovedBy) 후
    const topIdx = chain.findIndex(s => s.role === 'TOP_EXEC');
    if (topIdx >= 0 && goal.abandonExecApprovedBy && !goal.abandonTopApprovedBy) return topIdx;
    return -1;
  }
  return -1;
}

/** 내가 체인에서 어느 stage 에 해당하는지 (-1: 미해당)
 *
 * 매칭 규칙:
 *  ① stage 의 leaderId === 본인 → 정식 책임자 (확정 권한)
 *  ② leaderId 미지정 + 같은 조직 소속 + role 매치 → fallback (leaderId 운영 미정 환경)
 *  ③ leaderId 명시되어 있지만 본인이 같은 조직 EXECUTIVE → 차순위 임원 (목표 승인 권한)
 *     CLAUDE.md §2 케이스 B "동일 조직 임원 복수 배치" 의 부공장장·부부문장·부본부장.
 *     주의: 목표 승인은 가능하나 평가 등급 확정은 별도 UI 로직에서 EXEC_TOP 만 허용해야 함.
 */
export function myStageIdxIn(
  chain: ApprovalStage[],
  myUserId: string,
  myRole: string,
  myOrgId: string | undefined,
): number {
  for (let i = 0; i < chain.length; i++) {
    if (stageMatchesMe(chain[i], myUserId, myRole, myOrgId)) return i;
  }
  return -1;
}

function stageMatchesMe(st: ApprovalStage, myUserId: string, myRole: string, myOrgId: string | undefined): boolean {
  // ① 정식 책임자
  if (st.userId === myUserId) return true;
  // ② leaderId 미지정 fallback
  if (!st.userId && myOrgId) {
    if (st.role === 'TEAM_LEAD' && myRole === 'TEAM_LEAD' && st.orgId === myOrgId) return true;
    if (st.role === 'HQ_HEAD' && (myRole === 'TEAM_LEAD' || myRole === 'EXECUTIVE') && st.orgId === myOrgId) return true;
    if (st.role === 'EXEC' && myRole === 'EXECUTIVE') return true;
  }
  // ③ 차순위 책임자 — 같은 조직 EXECUTIVE 면 목표 승인 인정
  //    (정식 leader 가 다른 사람이지만 같은 조직 소속 EXEC = 부공장장·부부문장·부본부장)
  if (st.userId && st.userId !== myUserId && st.orgId === myOrgId && myRole === 'EXECUTIVE') {
    if (st.role === 'EXEC' || st.role === 'HQ_HEAD') return true;
  }
  return false;
}

/**
 * 내가 담당하는 모든 단계 index — 대행(proxyUserId) 포함.
 * 팀장 미지정 팀에서는 본부장이 1차(대행)와 본부장 단계 두 곳을 맡으므로 단일 index 로는 표현이 안 된다.
 */
export function myStageIdxsIn(
  chain: ApprovalStage[],
  myUserId: string,
  myRole: string,
  myOrgId: string | undefined,
): number[] {
  const out: number[] = [];
  for (let i = 0; i < chain.length; i++) {
    if (stageMatchesMe(chain[i], myUserId, myRole, myOrgId) || chain[i].proxyUserId === myUserId) out.push(i);
  }
  return out;
}

// ── 한 사람이 같은 결재선의 자리를 둘 이상 맡은 경우 (2026-12-31 개발자 승인) ─────────────
//  팀장 겸 본부장 · 본부장 겸 부문장 · 부문장 겸 상위임원, 그리고 팀장이 비어 있는 팀의 1차를 대행하는 본부장.
//  이어진 내 단계는 한 번의 승인으로 함께 처리하고, 사이에 다른 사람의 단계가 있으면 그 뒤에 다시 내 차례가 된다.
//  종전에는 상세 화면이 한 사람에게 자리를 하나만 인정해서, 본인의 두 번째 차례에 승인 버튼이 없어 결재가 멈췄다.

/** 그 조직의 결재선에서 책임자 자리를 둘 이상 맡고 있는가 */
export function holdsSeveralSeats(orgId: string | undefined, allOrgs: Organization[], userId: string): boolean {
  const chain = orgId ? getOrgChain(orgId, allOrgs) : [];
  const team = chain.find(o => o.type === 'TEAM');
  const hq = chain.find(o => o.type === 'HEADQUARTERS');
  const div = chain.find(o => o.type === 'DIVISION');
  const seats = [team, hq, div, topExecOrgOf(chain)].filter(o => o?.leaderId === userId).length;
  const standsInForLead = !!team && !team.leaderId && !!div && hq?.leaderId === userId; // buildApprovalChain 의 proxyUserId 와 같은 조건
  return seats + (standsInForLead ? 1 : 0) >= 2;
}

/**
 * 그 단계를 내가 책임자로 맡는가(1차 대행 포함).
 * 책임자가 아닌데 승인할 수 있는 경우(차순위 임원 · 책임자 미지정 보정)는 넣지 않는다 — 부부문장이 맡은 본부의 승인을 하면서
 * 부문장의 최종 승인까지 끝내 버리지 않게 한다.
 */
export function leadsStage(stage: ApprovalStage, me: Pick<User, 'id' | 'role'>): boolean {
  if (stage.role === 'EXEC' && me.role === 'CEO') return false; // 최고관리자는 임원 단계를 결재하지 않는다(상세 화면 iAmExec 와 같은 기준)
  return stage.userId === me.id || stage.proxyUserId === me.id;
}

/** 한 단계를 승인하면 목표에 남는 값 — 자리를 하나만 맡은 승인자가 단계마다 저장하는 값과 같다 */
function approvalRecord(status: GoalStatus, role: ApprovalRole, hasTopExec: boolean, by: string, at: Date): Partial<Goal> {
  if (status === 'COMPLETED') {
    if (role === 'TEAM_LEAD') return { completionLeadApprovedBy: by, completionLeadApprovedAt: at };
    if (role === 'HQ_HEAD') return { completionHqApprovedBy: by, completionHqApprovedAt: at };
    if (role === 'EXEC') return { completionExecApprovedBy: by, completionExecApprovedAt: at };
    return { completionTopApprovedBy: by, completionTopApprovedAt: at };
  }
  if (status === 'PENDING_ABANDON') {
    if (role === 'TEAM_LEAD') return { abandonLeadApprovedBy: by, abandonLeadApprovedAt: at };
    if (role === 'EXEC' && hasTopExec) return { abandonExecApprovedBy: by, abandonExecApprovedAt: at };
    // 포기 확정 — 다른 화면이 (ABANDONED && approvedBy) 로 확정을 판별하므로 approvedBy 를 함께 남긴다
    return {
      status: 'ABANDONED', approvedBy: by, approvedAt: at,
      ...(role === 'TOP_EXEC' ? { topApprovedBy: by, topApprovedAt: at, abandonTopApprovedBy: by, abandonTopApprovedAt: at } : {}),
    };
  }
  if (role === 'TEAM_LEAD') return { status: 'LEAD_APPROVED', leadApprovedBy: by, leadApprovedAt: at };
  if (role === 'HQ_HEAD') return { status: 'LEAD_APPROVED', hqApprovedBy: by, hqApprovedAt: at };
  if (role === 'EXEC') return { status: hasTopExec ? 'LEAD_APPROVED' : 'APPROVED', approvedBy: by, approvedAt: at };
  return { status: 'APPROVED', topApprovedBy: by, topApprovedAt: at };
}

/** 자리를 둘 이상 맡은 책임자가 지금 승인하면 처리되는 내용 */
export interface CombinedApproval {
  /** 이번 승인으로 처리되는 단계(차례대로) */
  stages: ApprovalStage[];
  /** 그 단계들의 이름 — '1차·2차', '부문·최종' */
  steps: string;
  /** 하는 일 — '1차·2차 승인' · '완료 1차·2차 확인' · '포기 1차 승인' */
  label: string;
  /** 승인한 뒤의 상태 */
  status: GoalStatus;
  /** 목표에 저장할 값 */
  update: Partial<Goal>;
  /** 다음 결재 단계와 그 이름 — 마지막 결재까지 끝나면 null */
  next: { stage: ApprovalStage; step: string } | null;
}

/**
 * 자리를 둘 이상 맡은 책임자의 승인 — 지금 차례부터 이어진 내 단계를 모두 처리한다.
 * 자리를 하나만 맡았거나, 본인 목표이거나, 내 차례가 아니면 null.
 */
export function combineMyApproval(
  goal: Goal,
  allOrgs: Organization[],
  ownerRole: string | undefined,
  me: Pick<User, 'id' | 'role'>,
): CombinedApproval | null {
  if (goal.userId === me.id || !holdsSeveralSeats(goal.organizationId, allOrgs, me.id)) return null;
  const chain = buildApprovalChain(goal, allOrgs, ownerRole);
  const hasLeadStage = chain.some(s => s.role === 'TEAM_LEAD');
  const hasTopExec = chain.some(s => s.role === 'TOP_EXEC');
  // 팀장 단계가 없는 목표(팀장 본인 목표)에서는 본부장 단계가 1차다
  const stepOf = (s: ApprovalStage) => (s.role === 'HQ_HEAD' && !hasLeadStage ? '1차' : approvalStepName(s.role, hasTopExec));

  const at = new Date();
  const stages: ApprovalStage[] = [];
  let after = goal;
  let update: Partial<Goal> = {};
  let idx = currentPendingStageIdx(after, chain);
  while (idx >= 0 && leadsStage(chain[idx], me) && !stages.includes(chain[idx])) {
    const record = approvalRecord(after.status, chain[idx].role, hasTopExec, me.id, at);
    stages.push(chain[idx]);
    update = { ...update, ...record };
    after = { ...after, ...record };
    idx = currentPendingStageIdx(after, chain);
  }
  if (stages.length === 0) return null;
  if (update.status === goal.status) delete update.status; // 상태가 그대로인 단계는 결재 기록만 남긴다
  const steps = stages.map(stepOf).join('·');
  const label = goal.status === 'COMPLETED' ? `완료 ${steps} 확인` : goal.status === 'PENDING_ABANDON' ? `포기 ${steps} 승인` : `${steps} 승인`;
  return {
    stages, steps, label, status: after.status, update,
    next: idx >= 0 ? { stage: chain[idx], step: stepOf(chain[idx]) } : null,
  };
}

/**
 * 사용자의 "유효 평가 권한" — 조직 체인 기반(leaderId)으로 동적 결정.
 *
 * CLAUDE.md §2 임원 권한 케이스에 따른 핵심 원칙:
 *   - 임원 역할 구분은 계정 단위가 아닌 조직 배정 단위로 관리
 *   - 동일 인물이 조직 A에서는 최상위 임원, 조직 B에서는 차순위 임원이 될 수 있음
 *
 * 반환 값:
 *   - 'EXEC_TOP'  : 부문/공장(DIVISION) leader, 또는 상위에 DIVISION 이 없는 최상위 HQ leader
 *                   → 평가등급확정·조직평가관리·최종 확정 권한
 *   - 'HQ_HEAD'   : DIVISION 산하 본부(HEADQUARTERS) leader (= 차순위 임원/본부장)
 *                   → 2차 의견(hqGrade) 권한만, 등급 확정 불가
 *   - 'TEAM_LEAD' : 팀(TEAM) leader
 *                   → 1차 의견(leadGrade) 권한
 *   - 'MEMBER'    : 그 외 일반 팀원
 *
 * 우선순위: 본인이 leader 인 조직 중 가장 상위 type 으로 판단.
 *   (예: 동일 인물이 TEAM + HQ 모두 leader → HQ_HEAD)
 */
/**
 * 유효 평가 권한 (조직 체인 + role 기반).
 *
 *  - 'EXEC_TOP'  : 부문/공장(DIVISION) leader, 또는 상위에 DIVISION 이 없는 최상위 HQ leader.
 *                  → 평가등급 확정 권한 (CLAUDE.md §2 케이스 B 최상위 임원).
 *  - 'EXEC_SUB'  : DIVISION 소속 EXECUTIVE 인데 leader 아닌 경우 (부공장장·부부문장).
 *                  → CLAUDE.md §2 케이스 B 차순위 임원. 산하 read·의견 가능, 확정 불가.
 *  - 'HQ_HEAD'   : HQ leader (DIVISION 산하) 또는 책임자가 비어 있는 HQ 소속 EXECUTIVE (본부장 대행).
 *                  → 산하 read·의견 가능, 확정 불가.
 *  - 'TEAM_LEAD' : TEAM leader.
 *                  → 1차 의견(leadGrade) 권한.
 *  - 'MEMBER'    : 그 외 일반 팀원.
 *
 * 우선순위: 본인이 leader 인 조직 중 가장 상위 type → leader 아닌 EXECUTIVE → ...
 *
 * ⚠️ 책임자 미지정 보정(2026-12-29 개발자 승인): 책임자가 아닌데 역할(임원·팀장)만 있는 계정에게 주는 권한은
 *    '소속 팀·본부의 책임자가 비어 있을 때'만 준다. 다른 사람이 책임자인 조직에 소속만 된 임원·팀장 역할 계정은
 *    평가 권한이 없다(MEMBER). 예외는 부문(DIVISION) 소속 비책임 임원 = 차순위 임원(CLAUDE.md §2 케이스 B, 설계된 역할).
 *    보정은 '맡을 일이 생기는 경우'에만 준다 — 팀장 역할 → 1차 추천, 본부 소속 → 2차 의견, 임원 역할 + 독립 팀(평가 단위) → 확정.
 *    책임자가 비어 있는 팀에 소속된 임원 역할 계정은 그 팀이 평가 단위가 아니면 맡을 일이 없으므로 팀원과 같다.
 *    같은 기준을 읽기 범위(lib/eval-authz.ts)·쓰기 권한(lib/eval-write-authz.ts)·서버 경로·화면이 함께 쓴다
 *    — isLeaderlessHome(소속 조직) · isLeaderUnset(평가 단위).
 */
export type EffectiveEvalRole = 'EXEC_TOP' | 'EXEC_SUB' | 'HQ_HEAD' | 'TEAM_LEAD' | 'MEMBER';

/** 조직의 책임자가 지정되지 않았는가 */
export function isLeaderUnset(org: Pick<Organization, 'leaderId'> | null | undefined): boolean {
  return !!org && !org.leaderId;
}

/**
 * '책임자 미지정 보정'을 적용해도 되는 소속 조직인가 — 책임자가 비어 있는 팀·본부만.
 * 회사 최상위 조직·부문은 책임자가 비어 있어도 보정하지 않는다: 보정 범위가 그 아래 전체(전사·부문 전체)라서
 * 역할만 있는 계정에 주기에는 너무 넓다(CLAUDE.md §6-1 — 애매하면 숨긴다).
 * (부문 소속 비책임 임원은 보정이 아니라 설계된 차순위 임원이라 이 판정과 무관하다)
 */
export function isLeaderlessHome(org: Pick<Organization, 'leaderId' | 'type'> | null | undefined): boolean {
  return !!org && !org.leaderId && (org.type === 'TEAM' || org.type === 'HEADQUARTERS');
}

export function getEffectiveEvalRole(
  userId: string,
  userRole: string,
  userOrgId: string | undefined,
  allOrgs: Organization[],
): EffectiveEvalRole {
  const myLedOrgs = allOrgs.filter(o => o.leaderId === userId);

  // 부모 체인에서 DIVISION 이 있는지 확인하는 헬퍼
  function hasDivisionAncestor(org: Organization): boolean {
    let cur = org.parentId ? allOrgs.find(o => o.id === org.parentId) : null;
    while (cur) {
      if (cur.type === 'DIVISION') return true;
      cur = cur.parentId ? allOrgs.find(o => o.id === cur!.parentId) : null;
    }
    return false;
  }

  // ① DIVISION leader → 최상위 임원
  if (myLedOrgs.some(o => o.type === 'DIVISION')) return 'EXEC_TOP';

  // ② HQ leader — 상위에 DIVISION 없으면 최상위, 있으면 차순위(본부장)
  const myLedHQs = myLedOrgs.filter(o => o.type === 'HEADQUARTERS');
  if (myLedHQs.length > 0) {
    const isTopLevelHQ = myLedHQs.some(o => !hasDivisionAncestor(o));
    if (isTopLevelHQ) return 'EXEC_TOP';
    return 'HQ_HEAD';
  }

  // ③ TEAM leader → 팀장
  if (myLedOrgs.some(o => o.type === 'TEAM')) return 'TEAM_LEAD';

  // ④ leadership 없음 → 본인 소속 조직 + 선언 role 기반 보정
  //    · DIVISION 소속 EXECUTIVE — 부부문장·부공장장(차순위 임원). CLAUDE.md §2 케이스 B 의 설계된 역할이라 책임자 유무와 무관.
  //    · 그 밖의 보정(본부장·팀장·최상위 임원 대행)은 소속 팀·본부의 책임자가 비어 있을 때만(leaderId 미설정 환경).
  //      다른 사람이 책임자인 조직에 소속만 된 계정, 회사 최상위 조직·부문에 소속만 된 계정에는 역할만으로 평가 권한을 주지 않는다.
  const myOrg = userOrgId ? allOrgs.find(o => o.id === userOrgId) : undefined;
  // ①~③에 없는 유형(회사 최상위 조직)의 책임자로 지정된 사람 — 역할만 있는 계정이 아니라 '책임자로 지정된 사람'이다.
  //  그 자격은 소속 조직이 어디든 같다: 임원 역할이면 최상위 임원(아래 평가 단위의 상위 임원으로서 최종 확정), 팀장 역할이면 종전과 같은 팀장 판정.
  //  (소속 조직의 책임자일 때만 인정하면, 회사 최상위 조직의 책임자인데 소속은 다른 팀·본부인 임원이 팀원으로 판정되어
  //   그 임원이 최종 확정해야 하는 평가 단위가 확정자 없이 남는다)
  const leadsOtherType = myLedOrgs.length > 0;
  // 판정을 이어 가도 되는 경우 — 소속 팀·본부의 책임자가 비어 있거나(책임자 미지정 보정), 위의 지정된 책임자
  const homeOpen = isLeaderlessHome(myOrg) || leadsOtherType;
  if (userRole === 'EXECUTIVE') {
    if (myOrg?.type === 'DIVISION') return 'EXEC_SUB';
    if (!homeOpen) return 'MEMBER';
    // 책임자가 비어 있는 HQ 소속 EXECUTIVE — 본부장 대행 (산하 read 가능, 확정 불가).
    //   다른 사람이 책임자인 본부에는 대행이 없다 — 여기까지 온 그런 계정은 위의 지정된 책임자뿐이고, 아래에서 최상위 임원이 된다
    //   (종전에는 그 본부의 본부장 대행으로 판정했다. 소속 본부를 통한 보정은 주지 않고 지정된 책임자 자격만 남긴다).
    if (myOrg?.type === 'HEADQUARTERS' && isLeaderUnset(myOrg)) return 'HQ_HEAD';
    // 책임자가 비어 있는 TEAM 소속 — 그 팀이 곧 평가 단위(상위에 부문이 없는 독립 팀 등)일 때만 확정자 대행이다.
    //   다른 평가 단위(부문·본부) 안의 팀이면 임원 역할로 맡을 일이 없다(1차 추천은 팀장, 확정은 그 단위의 책임자).
    //   맡은 일 없이 그 팀 사람들의 평가 자료만 읽게 되므로 팀원과 같게 둔다(CLAUDE.md §6-1 — 애매하면 숨긴다).
    if (!leadsOtherType && myOrg?.type === 'TEAM' && isLeaderUnset(myOrg) && !isEvalUnitOrg(myOrg, allOrgs)) return 'MEMBER';
    // 그 외 (책임자가 비어 있는 독립 팀, 회사 최상위 조직의 책임자로 지정된 임원) — 최상위 임원
    return 'EXEC_TOP';
  }
  if (userRole === 'TEAM_LEAD') return homeOpen ? 'TEAM_LEAD' : 'MEMBER';
  return 'MEMBER';
}

/** 단계 라벨 (UI용) */
/**
 * 승인자의 표시 라벨 — 본인 직책(position) 우선, 없으면 fallback.
 *
 * 예) 사용자 position = "기획본부장" → "기획본부장 1차 승인"
 *     position 없음 + role=HQ_HEAD → "본부장 1차 승인" (fallback)
 *     position = "부공장장" → "부공장장 의견"
 */
export function approverTitle(
  userId: string | null | undefined,
  allUsers: User[] | undefined,
  fallback: string,
): string {
  if (userId && allUsers) {
    const u = allUsers.find(x => x.id === userId);
    if (u?.position) return u.position;
  }
  return fallback;
}

/** stage role 의 기본 라벨 — 직책 모르는 경우 fallback. */
export function stageLabel(role: ApprovalRole): string {
  return role === 'TEAM_LEAD' ? '팀장' : role === 'HQ_HEAD' ? '본부장' : role === 'TOP_EXEC' ? '상위임원' : '임원';
}

/**
 * 결재 단계 이름 — '1차 승인' · '부문 승인' · '최종 확인' 같은 화면 문구의 앞말. (2026-12-31)
 * 부문 위에 상위임원이 있으면 임원(부문) 단계는 중간 단계다 — '최종'은 상위임원에게만 쓴다.
 */
export function approvalStepName(role: ApprovalRole, hasTopExec: boolean): '1차' | '2차' | '부문' | '최종' {
  if (role === 'TEAM_LEAD') return '1차';
  if (role === 'HQ_HEAD') return '2차';
  return role === 'EXEC' && hasTopExec ? '부문' : '최종';
}

/**
 * 상위임원(TOP_EXEC) 결재 단계 조직 — 임원 단계 DIVISION의 부모가 또 DIVISION(상위조직)일 때 그 상위 DIVISION.
 * 현재 조직에는 DIVISION-밑-DIVISION 이 없어 항상 undefined → 기존 동작 무변경.
 * 영업부문 재배치(상위조직 DIVISION → 부문 DIVISION → …) 후에만 활성. leaderId 없는 상위조직은 결재단계로 보지 않음.
 */
export function topExecOrgOf(chain: Organization[]): Organization | undefined {
  const divIdx = chain.findIndex(o => o.type === 'DIVISION');
  if (divIdx < 0) return undefined;
  const upper = chain.slice(divIdx + 1).find(o => o.type === 'DIVISION');
  return upper && upper.leaderId ? upper : undefined;
}

/**
 * 부문 임원까지 완료를 확인했고 상위임원의 최종 확인이 남은 목표인가 — 상태 배지가 '완료'로 보이지 않게 구분한다. (2026-12-31)
 * 조직은 그 목표 연도의 구조로 넘긴다. 지금 구조밖에 없는 화면에서는 확정된 연도를 빼야 한다
 * (그 뒤 조직 개편으로 상위 부문이 생기면 이미 끝난 지난 해 목표까지 확인 전으로 보인다).
 */
export function awaitsTopCompletion(
  goal: Pick<Goal, 'status' | 'organizationId' | 'completionExecApprovedBy' | 'completionTopApprovedBy'>,
  allOrgs: Organization[],
): boolean {
  return goal.status === 'COMPLETED' && !!goal.completionExecApprovedBy && !goal.completionTopApprovedBy
    && !!topExecOrgOf(getOrgChain(goal.organizationId, allOrgs));
}

/**
 * 상신자(=변경 행위자)가 새 수행자의 결재 체인에 포함되는 경우,
 * 그 단계까지 자동 승인된 결재 필드/상태를 계산한다.
 * 셀프 승인 방지(예: 팀장 본인이 본인 팀 팀원에게 수행자 재지정 시 팀장 단계 자동 처리).
 *
 * 동작:
 *  - submitter 가 체인에 없음 → { status:'PENDING_APPROVAL', fields:{} } 반환
 *  - submitter 의 단계가 TEAM_LEAD → leadApprovedBy 채움, status='LEAD_APPROVED'
 *      (그 팀의 본부장도 submitter 이면 hqApprovedBy 까지 채운다 — 남겨 두면 본인에게 다시 승인 차례가 돌아오고,
 *       본인 목표의 수행자를 팀원으로 바꾸는 요청은 본인이 승인할 수 없어 결재가 멈춘다. 2026-12-31)
 *  - submitter 의 단계가 HQ_HEAD  → hqApprovedBy 채움, status='LEAD_APPROVED'
 *      (leadApprovedBy 는 비워둠 — LEAD_APPROVED 상태에서 hqApprovedBy 가 있으면 currentPendingStageIdx 가
 *       자동으로 EXEC 단계로 진행시키므로 정상 동작)
 *  - submitter 의 단계가 EXEC     → approvedBy 채움, status='APPROVED'
 */
export function computeSubmitterAutoApproval(params: {
  newOwnerOrgId: string;
  newOwnerRole: string | undefined;
  allOrgs: Organization[];
  submitterId: string;
  submitterRole: string;
  submitterOrgId: string | undefined;
}): {
  status: 'PENDING_APPROVAL' | 'LEAD_APPROVED' | 'APPROVED';
  fields: {
    leadApprovedBy?: string;
    leadApprovedAt?: Date;
    hqApprovedBy?: string;
    hqApprovedAt?: Date;
    approvedBy?: string;
    approvedAt?: Date;
    topApprovedBy?: string;
    topApprovedAt?: Date;
  };
  stageRole: ApprovalRole | null;
} {
  // 새 수행자 기준 결재 체인 합성용 Goal (organizationId 만 필요)
  const synthetic = { organizationId: params.newOwnerOrgId } as unknown as Goal;
  const chain = buildApprovalChain(synthetic, params.allOrgs, params.newOwnerRole);
  const idx = myStageIdxIn(chain, params.submitterId, params.submitterRole, params.submitterOrgId);

  if (idx < 0 || idx >= chain.length) {
    return { status: 'PENDING_APPROVAL', fields: {}, stageRole: null };
  }

  const st = chain[idx];
  const now = new Date();

  if (st.role === 'TEAM_LEAD') {
    const lead = { leadApprovedBy: params.submitterId, leadApprovedAt: now };
    const next = chain[idx + 1];
    if (next?.role === 'HQ_HEAD' && next.userId === params.submitterId) {
      return {
        status: 'LEAD_APPROVED',
        fields: { ...lead, hqApprovedBy: params.submitterId, hqApprovedAt: now },
        stageRole: 'HQ_HEAD',
      };
    }
    return { status: 'LEAD_APPROVED', fields: lead, stageRole: 'TEAM_LEAD' };
  }
  if (st.role === 'HQ_HEAD') {
    return {
      status: 'LEAD_APPROVED',
      fields: { hqApprovedBy: params.submitterId, hqApprovedAt: now },
      stageRole: 'HQ_HEAD',
    };
  }
  if (st.role === 'TOP_EXEC') {
    // 상위임원이 직접 상신/대리작성 — 하위 임원 단계까지 포함해 최종 승인
    return {
      status: 'APPROVED',
      fields: { approvedBy: params.submitterId, approvedAt: now, topApprovedBy: params.submitterId, topApprovedAt: now },
      stageRole: 'TOP_EXEC',
    };
  }
  // EXEC — 위에 상위임원 단계가 있으면 부문 임원 승인까지만(상위임원 대기), 없으면 최종
  const hasTop = chain.some(s => s.role === 'TOP_EXEC');
  if (hasTop) {
    return {
      status: 'LEAD_APPROVED',
      fields: { approvedBy: params.submitterId, approvedAt: now },
      stageRole: 'EXEC',
    };
  }
  return {
    status: 'APPROVED',
    fields: { approvedBy: params.submitterId, approvedAt: now },
    stageRole: 'EXEC',
  };
}

/**
 * 폼을 거치지 않는 상신(상세 화면 '상신', 목록 '재상신')의 결재 시작 상태.
 *
 * 폼 상신과 같은 계산(computeSubmitterAutoApproval)으로, 상신자가 그 목표의 결재자인 단계를 자동 승인한다.
 *   예) 팀장 역할 본부장이 산하 팀에 등록한 본인 목표 — 결재선 첫 단계(본부장)가 본인이다.
 *       '승인요청'으로만 올리면 본인은 자기 목표를 승인할 수 없고 임원은 본부장 확인 전이라 승인할 수 없어 결재가 멈춘다.
 *
 * 다만 보안 규칙(firestore.rules gSelfStage)이 소유자 본인 상신에 허용하는 범위까지만 적용한다:
 * 팀장 역할의 본부장 단계. 그 밖의 결과(임원 단계 자동 승인 등)는 규칙이 저장을 거절하거나
 * 종전 동작이 달라지므로, 종전처럼 '승인요청'으로 올린다.
 */
export function computeDirectSubmitApproval(params: {
  goal: Pick<Goal, 'organizationId'>;
  ownerRole: string | undefined;
  allOrgs: Organization[];
  submitterId: string;
  submitterRole: string;
  submitterOrgId: string | undefined;
}): ReturnType<typeof computeSubmitterAutoApproval> {
  const auto = computeSubmitterAutoApproval({
    newOwnerOrgId: params.goal.organizationId,
    newOwnerRole: params.ownerRole,
    allOrgs: params.allOrgs,
    submitterId: params.submitterId,
    submitterRole: params.submitterRole,
    submitterOrgId: params.submitterOrgId,
  });
  // (팀장 단계 기록은 다른 사람을 수행자로 지정할 때만 규칙이 받으므로, 본인 목표를 올리는 이 경로에서는 쓰지 않는다)
  if (params.submitterRole === 'TEAM_LEAD' && auto.stageRole === 'HQ_HEAD' && !auto.fields.leadApprovedBy) return auto;
  return { status: 'PENDING_APPROVAL', fields: {}, stageRole: null };
}

/** 현재 사용자가 특정 목표의 결재 체인에서 담당하는 역할을 결정 */
export function getMyApprovalRole(
  goal: Goal,
  allOrgs: Organization[],
  userId: string,
  userRole: string,
  myOrg?: Organization | null,
): ApprovalRole | null {
  if (!goal?.organizationId) return null;
  const chain = getOrgChain(goal.organizationId, allOrgs);
  const teamOrg = chain.find(o => o.type === 'TEAM');
  const hqOrg   = chain.find(o => o.type === 'HEADQUARTERS');
  const divOrg  = chain.find(o => o.type === 'DIVISION');
  const topOrg  = topExecOrgOf(chain);

  // 상위임원 — 부문 위 상위조직 리더 (부문 임원 본인과 다를 때만)
  if (topOrg?.leaderId === userId && divOrg?.leaderId !== userId) return 'TOP_EXEC';
  if (teamOrg?.leaderId === userId) return 'TEAM_LEAD';
  if (divOrg?.leaderId === userId) return 'EXEC';
  if (hqOrg?.leaderId === userId) return divOrg ? 'HQ_HEAD' : 'EXEC';

  // leaderId 미설정 환경 fallback — CEO 는 인사평가 결재 라인에 참여하지 않음
  if (userRole === 'EXECUTIVE') {
    // 본부장(EXECUTIVE) 인데 상위에 DIVISION 있으면 → HQ_HEAD (2차 의견만, 최종 X)
    if (myOrg?.type === 'HEADQUARTERS' && divOrg && hqOrg?.id === myOrg.id) {
      return 'HQ_HEAD';
    }
    return 'EXEC';
  }
  if (myOrg && userRole === 'TEAM_LEAD') {
    if (myOrg.type === 'DIVISION') return 'EXEC';
    if (myOrg.type === 'HEADQUARTERS' && hqOrg?.id === myOrg.id) {
      return divOrg ? 'HQ_HEAD' : 'EXEC';
    }
    if (myOrg.type === 'TEAM' && teamOrg?.id === myOrg.id) return 'TEAM_LEAD';
  }
  return null;
}

/**
 * 사용자가 처리해야 할 목표(또는 상위 단계 모니터링용) 목록.
 * 본인 단계가 현재 처리 stage 이상이면 모두 포함 — 상위 단계자는 "검토 중" 표시로 활용.
 * 본인이 owner 인 목표는 제외.
 */
export function filterMyActionableGoals(
  goals: Goal[],
  allOrgs: Organization[],
  usersMap: Record<string, User>,
  currentUserId: string,
  currentUserRole: string,
): Goal[] {
  const myOrgId = usersMap[currentUserId]?.organizationId;
  return goals.filter(g => {
    if (g.userId === currentUserId) return false;
    const ownerRole = usersMap[g.userId]?.role;
    const chain = buildApprovalChain(g, allOrgs, ownerRole);
    const currentIdx = currentPendingStageIdx(g, chain);
    if (currentIdx < 0) return false;  // 처리할 단계 없음
    const myIdxs = myStageIdxsIn(chain, currentUserId, currentUserRole, myOrgId);
    return myIdxs.some(i => i >= currentIdx);  // 현재 단계자 + 상위 단계자(모니터링) 포함
  });
}

/**
 * 특정 목표에 대해 사용자가 "이번 단계 처리자(active)" 인지, "상위 단계자(검토 중 표시용)" 인지 판정.
 */
export function getApprovalRowState(
  goal: Goal,
  allOrgs: Organization[],
  usersMap: Record<string, User>,
  currentUserId: string,
  currentUserRole: string,
): {
  state: 'NEXT' | 'UPSTREAM' | 'NONE';
  myStage?: ApprovalStage;
  pendingStage?: ApprovalStage;
} {
  if (goal.userId === currentUserId) return { state: 'NONE' };
  const ownerRole = usersMap[goal.userId]?.role;
  const chain = buildApprovalChain(goal, allOrgs, ownerRole);
  const currentIdx = currentPendingStageIdx(goal, chain);
  if (currentIdx < 0) return { state: 'NONE' };
  const myOrgId = usersMap[currentUserId]?.organizationId;
  const myIdxs = myStageIdxsIn(chain, currentUserId, currentUserRole, myOrgId);
  if (myIdxs.includes(currentIdx)) return { state: 'NEXT', myStage: chain[currentIdx], pendingStage: chain[currentIdx] };
  const upIdx = myIdxs.find(i => i > currentIdx);
  if (upIdx !== undefined) return { state: 'UPSTREAM', myStage: chain[upIdx], pendingStage: chain[currentIdx] };
  return { state: 'NONE' };
}
