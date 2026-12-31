/**
 * 승인 대기함을 팀별로 나누는 판정 — 화면(approvals)이 쓰는 순수 함수(firebase 의존 없음). (2026-12-31)
 *
 * 맡은 팀이 둘 이상인 책임자(겸직 팀장·본부장·임원)에게 대기 건을 팀별로 나눠 보여 주고,
 * 팀마다 그 해 목표 전체와 아직 목표가 없는 사람을 함께 보여 준다. 승인을 마친 목표는 대기함에서 빠지므로,
 * 대기 건만으로는 그 팀에 어떤 목표가 잡혀 있고 무엇이 빠졌는지 알 수 없기 때문이다.
 *
 *  · 맡은 팀 = 그 팀 팀원의 목표 결재선에 내 단계가 있는 조직. 화면이 불러온 범위로 정하지 않는다 —
 *    본부장 화면은 부문 전체의 대기 건을 불러온 뒤 결재선으로 거르므로, 불러온 범위로 나누면
 *    책임자가 아닌 다른 본부의 팀·팀원이 드러난다(CLAUDE.md §6-1 '본인이 책임자가 아닌 다른 조직의 구성원 정보').
 *  · 어떤 건이 대기함에 오르는지(내 차례 · 앞 단계 검토 중)는 종전대로 approval-filters 가 정한다. 여기서는 묶기만 한다.
 */
import type { Goal, GoalStatus, Organization, User, WeightChangeRequest } from '@/types';
import {
  approvalStepName, buildApprovalChain, compareOrgByDisplayOrder, getOrgChain, holdsSeveralSeats, leadsStage, myStageIdxsIn, stageLabel,
  type ApprovalRole, type ApprovalStage,
} from './approval-filters';
import { isSimpleEvalOrg } from './simple-eval';

/** 승인자(보는 사람) — 화면의 userProfile */
export type Approver = Pick<User, 'id' | 'role' | 'organizationId'>;

/** 팀에 잡혀 있는 목표로 세는 상태 — 핵심목표관리의 팀 목표와 같다(임시저장·반려·포기 제외) */
const LIVE_STATUSES: ReadonlySet<GoalStatus> = new Set<GoalStatus>([
  'PENDING_APPROVAL', 'LEAD_APPROVED', 'PENDING_MODIFY', 'APPROVED', 'IN_PROGRESS', 'PENDING_ABANDON', 'COMPLETED',
]);
const WAITING_STATUSES: ReadonlySet<GoalStatus> = new Set<GoalStatus>(['PENDING_APPROVAL', 'LEAD_APPROVED', 'PENDING_MODIFY']);

function isLiveGoal(g: Goal): boolean {
  return LIVE_STATUSES.has(g.status) && !g.trashedAt && !g.softDeletedAt;
}

/** 승인 대기(0) → 진행 중(1) → 완료(2) */
function progressRank(g: Goal): 0 | 1 | 2 {
  if (WAITING_STATUSES.has(g.status)) return 0;
  return g.status === 'COMPLETED' ? 2 : 1;
}

/** 그 조직 팀원의 목표를 내가 승인하는가 — 결재선(팀장 → 본부장 → 임원 → 상위임원)에 내 단계가 있는지 */
export function isApproverOf(orgId: string, allOrgs: Organization[], me: Approver): boolean {
  // 결재선은 목표의 소속 조직과 수행자 역할만으로 정해진다 — 팀원 목표가 거치는 단계가 가장 많으므로 그것으로 본다
  const synthetic = { organizationId: orgId } as unknown as Goal;
  const chain = buildApprovalChain(synthetic, allOrgs, 'MEMBER');
  return myStageIdxsIn(chain, me.id, me.role, me.organizationId).length > 0;
}

/** 내가 목표를 승인하는 조직(팀·본부 직속·부문 직속). 보관된 조직과 핵심목표를 쓰지 않는 간편평가 조직은 뺀다. */
export function myApprovalOrgIds(scopeOrgIds: string[], allOrgs: Organization[], me: Approver): string[] {
  const byId = new Map(allOrgs.map(o => [o.id, o]));
  return scopeOrgIds.filter(id => {
    const org = byId.get(id);
    return !!org && !org.archivedAt && org.type !== 'COMPANY'
      && !isSimpleEvalOrg(id, allOrgs) && isApproverOf(id, allOrgs, me);
  });
}

/** 그 팀의 한 해 목표 현황 */
export interface TeamYearStatus {
  /** 이 팀에 등록된 목표 수 = waiting + active + completed */
  total: number;
  /** 최종 승인 전 — 어느 결재 단계에 있든 */
  waiting: number;
  active: number;
  completed: number;
  /** 이 팀 사람이 공동수행자로 참여하는 다른 팀 목표 수(total 에 넣지 않는다 — 승인은 그 팀에서 받는다) */
  joined: number;
  /** 대기함 목록에 없는 목표 — 이 팀 목표(이미 승인됐거나 다른 단계에서 검토 중) 다음에 참여하는 다른 팀 목표 */
  others: Goal[];
  /** 수행하거나 참여하는 목표가 하나도 없는 사람 */
  without: User[];
}

export interface ApprovalTeam {
  orgId: string;
  name: string;
  /** 내가 맡은 조직과 이 팀 사이의 조직 이름(예: '생산본부'). 없으면 빈 문자열 */
  path: string;
  /** 대기함에 오른 목표 */
  goals: Goal[];
  /** 대기함에 오른 가중치 배분 변경 요청 */
  weightReqs: WeightChangeRequest[];
  /** 한 해 목표를 불러오기 전이거나 불러오지 못했으면 null — '목표 없음'으로 보이지 않게 구분한다 */
  year: TeamYearStatus | null;
}

/** 조직도 순서(위에서 아래로, 같은 층은 표시 순서·이름순) */
function orgTreeRank(allOrgs: Organization[]): Map<string, number> {
  const ids = new Set(allOrgs.map(o => o.id));
  const children = new Map<string, Organization[]>();
  for (const o of allOrgs) {
    const parent = o.parentId && ids.has(o.parentId) ? o.parentId : '';
    children.set(parent, [...(children.get(parent) ?? []), o]);
  }
  const rank = new Map<string, number>();
  const walk = (parent: string) => {
    for (const o of (children.get(parent) ?? []).sort(compareOrgByDisplayOrder)) {
      if (rank.has(o.id)) continue;
      rank.set(o.id, rank.size);
      walk(o.id);
    }
  };
  walk('');
  return rank;
}

function groupBy<T>(list: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const bucket = out.get(key);
    if (bucket) bucket.push(item); else out.set(key, [item]);
  }
  return out;
}

/** 내가 맡은 조직 아래에서 이 팀까지 거치는 조직 이름 — 여러 본부의 팀을 함께 볼 때 어느 본부인지 알려 준다 */
function pathBelowMine(orgId: string, allOrgs: Organization[], me: Approver): string {
  const above = getOrgChain(orgId, allOrgs).slice(1);
  let mine = -1;
  above.forEach((o, i) => { if (o.leaderId === me.id || o.id === me.organizationId) mine = i; });
  return mine <= 0 ? '' : above.slice(0, mine).map(o => o.name).reverse().join(' › ');
}

/**
 * 대기 건을 팀별로 묶는다(조직도 순서). 대기 건은 하나도 빠지지 않고 한 번씩만 들어간다.
 * 대기 건이 없는 팀도 넣는다 — 아무것도 올리지 않은 팀이 드러나야 빠진 부분을 알 수 있다.
 */
export function buildApprovalTeams(params: {
  me: Approver;
  allOrgs: Organization[];
  /** 화면용 사용자 목록 — 표시범위 잠금으로 가려진 사람은 들어 있지 않다 */
  users: User[];
  /** myApprovalOrgIds 의 결과 */
  myOrgIds: string[];
  /** 대기함에 오른 목표(내 차례 · 앞 단계 검토 중) */
  goals: Goal[];
  weightReqs: WeightChangeRequest[];
  /** 내가 승인하는 조직들의 그 해 목표 전체. 아직 없으면 null */
  yearGoals: Goal[] | null;
}): ApprovalTeam[] {
  const { me, allOrgs, users, myOrgIds, goals, weightReqs, yearGoals } = params;
  const orgById = new Map(allOrgs.map(o => [o.id, o]));
  const userById = new Map(users.map(u => [u.id, u]));
  const myOrgs = new Set(myOrgIds);

  const goalsByOrg = groupBy(goals, g => g.organizationId ?? '');
  // 가중치 요청은 요청한 사람의 지금 소속 팀으로
  const weightsByOrg = groupBy(weightReqs, r => userById.get(r.userId)?.organizationId ?? r.organizationId ?? '');

  // 목표를 두어야 하는 사람 — 재직 중인 팀원·팀장(휴직자와 보는 사람 본인 제외)
  const membersByOrg = groupBy(
    users.filter(u => u.isActive !== false && !u.isOnLeave && u.id !== me.id && (u.role === 'MEMBER' || u.role === 'TEAM_LEAD')),
    u => u.organizationId ?? '',
  );
  const liveGoals = yearGoals?.filter(isLiveGoal) ?? null;
  const peopleWithGoal = new Set((liveGoals ?? []).flatMap(g => [g.userId, ...(g.collaboratorIds ?? [])]));

  function yearStatusOf(orgId: string, listed: Goal[]): TeamYearStatus | null {
    if (!liveGoals || !myOrgs.has(orgId)) return null;
    // 이 팀의 목표는 목표에 적힌 팀으로 정한다 — 수행자의 소속으로 정하면 겸직자가 다른 팀에 등록한 목표가 섞인다
    //  (핵심목표관리와 같은 기준). 다른 팀 목표는 이 팀 사람이 공동수행자일 때만 '참여'로 따로 보여 준다.
    const own = liveGoals.filter(g => g.organizationId === orgId);
    const joined = liveGoals.filter(g => g.organizationId !== orgId
      && (g.collaboratorIds ?? []).some(id => userById.get(id)?.organizationId === orgId));
    const listedIds = new Set(listed.map(g => g.id));
    const ownerName = (g: Goal) => userById.get(g.userId)?.name ?? '';
    const byProgress = (a: Goal, b: Goal) => progressRank(a) - progressRank(b)
      || ownerName(a).localeCompare(ownerName(b), 'ko') || a.title.localeCompare(b.title, 'ko');
    return {
      total: own.length,
      waiting: own.filter(g => progressRank(g) === 0).length,
      active: own.filter(g => progressRank(g) === 1).length,
      completed: own.filter(g => progressRank(g) === 2).length,
      joined: joined.length,
      others: [...own.filter(g => !listedIds.has(g.id)).sort(byProgress), ...joined.sort(byProgress)],
      without: (membersByOrg.get(orgId) ?? [])
        .filter(u => !peopleWithGoal.has(u.id))
        .sort((a, b) => a.name.localeCompare(b.name, 'ko')),
    };
  }

  const teams: ApprovalTeam[] = [];
  for (const orgId of new Set([...myOrgIds, ...goalsByOrg.keys(), ...weightsByOrg.keys()])) {
    const org = orgById.get(orgId);
    const listed = goalsByOrg.get(orgId) ?? [];
    const weights = weightsByOrg.get(orgId) ?? [];
    const year = yearStatusOf(orgId, listed);
    const hasPeopleOrGoals = (year?.total ?? 0) > 0 || (org?.type === 'TEAM'
      ? (membersByOrg.get(orgId)?.length ?? 0) > 0
      : (year?.without.length ?? 0) > 0);   // 본부·부문 직속은 보통 비어 있다 — 직속 목표나 목표 없는 직속 인원이 있을 때만
    if (listed.length === 0 && weights.length === 0 && !hasPeopleOrGoals) continue;

    const hasTeamsBelow = org?.type !== 'TEAM' && allOrgs.some(o => o.parentId === orgId && !o.archivedAt);
    teams.push({
      orgId,
      name: !org ? '소속 조직을 알 수 없음' : hasTeamsBelow ? `${org.name} 직속` : org.name,
      path: org ? pathBelowMine(orgId, allOrgs, me) : '',
      goals: listed,
      weightReqs: weights,
      year,
    });
  }

  const rank = orgTreeRank(allOrgs);
  const rankOf = (t: ApprovalTeam) => rank.get(t.orgId) ?? allOrgs.length; // 조직도에 없는 묶음은 맨 뒤
  return teams.sort((a, b) => rankOf(a) - rankOf(b));
}

/** '목표 승인 요청' 목록의 안내 — 내가 승인하면 다음에 어디로 가는지 */
export function approvalGuide(role: ApprovalRole | null, hasHq: boolean, hasTopExec: boolean): string | null {
  switch (role) {
    case 'TEAM_LEAD': {
      const via = [hasHq && '본부장 2차 승인', hasTopExec && '부문 승인'].filter(Boolean).join('과 ');
      return `1차 승인 후${via && ` ${via}을 거쳐`} ${hasTopExec ? '상위임원' : '임원'}에게 최종 승인 요청이 갑니다.`;
    }
    case 'HQ_HEAD':
      return `팀장 1차 승인 완료된 목표입니다. 승인 후 ${hasTopExec ? '부문 승인을 거쳐 상위임원' : '담당 임원'}에게 최종 승인 요청이 갑니다.`;
    case 'EXEC':
      return hasTopExec
        ? '팀원 목표(1차 승인 완료) 및 팀장 목표의 부문 승인입니다. 승인 후 상위임원에게 최종 승인 요청이 갑니다.'
        : '팀원 목표(1차 승인 완료) 및 팀장 목표의 최종 승인입니다.';
    default:
      return null;
  }
}

/**
 * 결재선의 자리를 둘 이상 맡은 책임자의 목록 제목·안내(팀원 목표 기준) — 그 밖에는 null 이고 종전 문구를 쓴다. (2026-12-31)
 * 이어진 단계는 한 번의 승인으로 함께 처리된다(approval-filters combineMyApproval).
 */
export function severalSeatsGuide(orgId: string, allOrgs: Organization[], me: Approver): { steps: string; guide: string } | null {
  if (!holdsSeveralSeats(orgId, allOrgs, me.id)) return null;
  const chain = buildApprovalChain({ organizationId: orgId } as unknown as Goal, allOrgs, 'MEMBER');
  const mine = chain.flatMap((s, i) => (leadsStage(s, me) ? [i] : []));
  if (mine.length < 2) return null; // 본부 직속 목표처럼 맡은 자리는 둘이어도 실제 단계는 하나인 경우
  const hasTopExec = chain.some(s => s.role === 'TOP_EXEC');
  const stepOf = (s: ApprovalStage) => approvalStepName(s.role, hasTopExec);
  const named = (s: ApprovalStage) => `${stageLabel(s.role)} ${stepOf(s)} 승인`;
  const [first, last] = [mine[0], mine[mine.length - 1]];
  const steps = mine.map(i => stepOf(chain[i])).join('·');
  const between = chain.slice(first, last).filter(s => !leadsStage(s, me));
  const before = chain[first - 1];
  const after = chain[last + 1];
  const mineText = between.length > 0
    ? `${steps} 결재를 맡고 있습니다. 사이의 ${between.map(named).join('·')}이 끝나면 다시 내 차례가 됩니다.`
    : `${steps} 결재를 모두 맡고 있어${before ? `, ${named(before)}이 끝나면` : ''} 한 번의 승인으로 함께 처리됩니다.`;
  return { steps, guide: mineText + (after ? ` 그다음 ${stageLabel(after.role)}에게 ${stepOf(after)} 승인 요청이 갑니다.` : '') };
}

// ── 목표 카드의 참여 인원 ─────────────────────────────────────

export interface GoalParticipant {
  id: string;
  name: string;
  /** 목표가 속한 팀이 아닌 다른 조직 사람이면 그 조직 이름 */
  orgName?: string;
}

/**
 * 목표의 참여 인원 — 수행자, 공동수행자 순. 이름을 알 수 없는 계정(표시범위 잠금으로 가려졌거나 삭제됨)은 뺀다
 * (핵심목표관리·상세 화면과 같은 방식).
 */
export function goalParticipants(
  goal: Pick<Goal, 'userId' | 'collaboratorIds' | 'organizationId'>,
  usersById: Record<string, User>,
  allOrgs: Organization[],
): GoalParticipant[] {
  const ids = [goal.userId, ...(goal.collaboratorIds ?? [])].filter((id, i, all) => !!id && all.indexOf(id) === i);
  return ids.flatMap(id => {
    const user = usersById[id];
    if (!user?.name) return [];
    // 수행자의 소속은 카드에 따로 나온다 — 다른 조직 표시는 공동수행자에게만
    const orgName = id !== goal.userId && user.organizationId !== goal.organizationId
      ? allOrgs.find(o => o.id === user.organizationId)?.name
      : undefined;
    return [{ id, name: user.name, ...(orgName ? { orgName } : {}) }];
  });
}

/**
 * 수행자 변경 요청이 걸린 목표를 최종 승인하면 바뀔 참여 인원. 변경 요청이 없으면 null.
 * 수행자를 바꾸는 요청은 최종 승인 전까지 목표의 수행자·공동수행자가 그대로이고 바뀔 값은 따로 보관된다(pendingOwnerId) —
 * 지금 값만 보여 주면 승인자가 바뀌기 전 인원을 보고 승인하게 된다.
 * (수행자는 그대로 두고 공동수행자만 바꾼 요청은 바로 반영되므로 goalParticipants 가 곧 바뀐 인원이다)
 */
export function participantsAfterApproval(
  goal: Goal,
  usersById: Record<string, User>,
  allOrgs: Organization[],
): GoalParticipant[] | null {
  if (!goal.pendingOwnerId) return null;
  return goalParticipants({
    userId: goal.pendingOwnerId,
    collaboratorIds: goal.pendingCollaboratorIds ?? goal.collaboratorIds,
    organizationId: goal.pendingOwnerOrgId ?? goal.organizationId,
  }, usersById, allOrgs);
}
