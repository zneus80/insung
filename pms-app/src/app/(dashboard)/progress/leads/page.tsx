'use client';

/**
 * 임원 핵심목표 진행현황 — 팀별 그룹 뷰 (v0.9.1).
 *
 * 구조:
 *   [팀1]  평균 진척도 N% (포기 제외)
 *     팀장: A (n건 — 완료/추진중/포기)
 *       완료 (k): 목표 리스트
 *       추진중 (k): 목표 리스트
 *       포기 (k): 목표 리스트
 *     팀원: B / C / ...
 *
 *   - 모든 카드는 펼친 채로 표시 (접지 않음)
 *   - 포기 목표는 팀 평균 진척도 산정에서 제외
 */
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { getAllUsers, getOrganizationsForYear, getAllGoalsByYear } from '@/lib/firestore';
import { compareByHireThenName } from '@/lib/user-sort';
import { awaitsTopCompletion } from '@/lib/approval-filters';
import Header from '@/components/layout/Header';
import YearTabBar from '@/components/layout/YearTabBar';
import AuthGuard from '@/components/layout/AuthGuard';
import { Progress } from '@/components/ui/progress';
import GoalStatusBadge from '@/components/goals/GoalStatusBadge';
import { findDescendantIds } from '@/components/goals/OrgGoalTree';
import { Users, Target, Crown, ChevronUp, ChevronDown } from 'lucide-react';
import MemberInfoModal from '@/components/members/MemberInfoModal';
import type { Goal, User, Organization } from '@/types';

/** 임원 확정된 목표만 — 임시저장·반려·승인대기·승인진행중 등 미확정 상태 제외 */
const CONFIRMED_STATUSES = new Set<Goal['status']>(['APPROVED', 'IN_PROGRESS', 'COMPLETED']);

/** '포기 확정' = 포기요청이 임원 승인된 ABANDONED 만. (회수→휴지통 등 미승인 ABANDONED·조직변경 자동이관은 포기 아님) */
function isConfirmedAbandon(g: Goal): boolean {
  return g.status === 'ABANDONED' && !!g.approvedBy && !g.autoAbandonedByOrgChange;
}

function filterConfirmed(goals: Goal[]): Goal[] {
  // 포기 확정은 본인이 화면에서 제거(softDeletedAt)해도 평가 기록으로 계속 표시
  return goals.filter(g => !g.trashedAt
    && (CONFIRMED_STATUSES.has(g.status) || isConfirmedAbandon(g))
    && (!g.softDeletedAt || isConfirmedAbandon(g)));
}

/** 포기 제외 + 평균 진척도 */
function avgProgressExcludingAbandoned(goals: Goal[]): number {
  const active = goals.filter(g => g.status !== 'ABANDONED');
  if (!active.length) return 0;
  return Math.round(active.reduce((s, g) => s + g.progress, 0) / active.length);
}

/** 상태별 분류 — 완료/추진중/포기 (확정 목표 한정) */
function bucketize(goals: Goal[]): { completed: Goal[]; inProgress: Goal[]; abandoned: Goal[] } {
  const completed: Goal[] = [];
  const inProgress: Goal[] = [];
  const abandoned: Goal[] = [];
  for (const g of goals) {
    if (g.status === 'COMPLETED') completed.push(g);
    else if (g.status === 'ABANDONED') abandoned.push(g);
    else if (g.status === 'APPROVED' || g.status === 'IN_PROGRESS') inProgress.push(g);
  }
  return { completed, inProgress, abandoned };
}

export default function ProgressLeadsPage() {
  return (
    <AuthGuard allowedRoles={['EXECUTIVE']}>
      <ProgressContent />
    </AuthGuard>
  );
}

function ProgressContent() {
  const { userProfile } = useAuth();
  const { activeYear } = useActiveYear();
  // 조회 연도 — 당해 포함 직전 3개년
  const YEAR_TABS = [activeYear, activeYear - 1, activeYear - 2] as const;
  const [viewYear, setViewYear] = useState(activeYear);
  useEffect(() => { setViewYear(activeYear); }, [activeYear]);
  const year = viewYear;
  const [loading, setLoading] = useState(true);
  const [scopedUsers, setScopedUsers] = useState<User[]>([]);
  const [scopedGoals, setScopedGoals] = useState<Goal[]>([]); // 스코프 내 확정 목표 (조직 체인 기준)
  const [nameById, setNameById] = useState<Record<string, string>>({}); // 수행자/공동수행자 이름 (전 사용자)
  const [teamOrgs, setTeamOrgs] = useState<Organization[]>([]);
  const [yearOrgs, setYearOrgs] = useState<Organization[]>([]); // 그 연도의 조직 전체 (결재선 판정용)
  // 활성 팀 탭 — 뒤로가기 복원 위해 sessionStorage 에 보존
  const ACTIVE_TEAM_KEY = 'progressLeads.activeTeamId';
  const [activeTeamId, setActiveTeamIdRaw] = useState<string>('');
  const setActiveTeamId = (id: string) => {
    setActiveTeamIdRaw(id);
    try { sessionStorage.setItem(ACTIVE_TEAM_KEY, id); } catch { /* 무시 */ }
  };

  useEffect(() => {
    if (!userProfile) return;
    async function load() {
      try {
        const [allUsers, allOrgs, allGoals] = await Promise.all([
          getAllUsers(), getOrganizationsForYear(year), getAllGoalsByYear(year),
        ]);
        setYearOrgs(allOrgs);
        // 내가 leaderId 인 모든 조직 → 산하 ID 집합 (fallback: home 조직)
        const myLeadOrgs = allOrgs.filter(o => o.leaderId === userProfile!.id);
        const rootIds = myLeadOrgs.length > 0
          ? myLeadOrgs.map(o => o.id)
          : [userProfile!.organizationId];
        const descIds = [...new Set(rootIds.flatMap(id => findDescendantIds(id, allOrgs)))];

        // 산하 사용자
        const usersInScope = allUsers.filter(u => u.isActive && descIds.includes(u.organizationId));
        setScopedUsers(usersInScope);
        setNameById(Object.fromEntries(allUsers.map(u => [u.id, u.name])));

        // 조직 체인 기준 — 목표의 소속 조직(organizationId) 또는 연관 조직(relatedOrgIds)이 스코프와 교차하는 확정 목표만.
        const scoped = filterConfirmed(allGoals.filter(g =>
          (descIds.includes(g.organizationId) || (g.relatedOrgIds ?? []).some(o => descIds.includes(o)))
        ));
        setScopedGoals(scoped);

        // 산하 조직 탭 — TEAM 전체 + '확정 목표가 소속된 본부(HEADQUARTERS)'.
        // 팀장 역할 본부 책임자는 보통 산하 팀에 목표를 등록하지만, 본부 자체에 등록된 목표(예: 남부사업소)가
        // 있으면 그 본부도 탭으로 노출해 임원 진행현황에서 누락되지 않게 한다.
        const goalOrgIds = new Set(scoped.flatMap(g => [g.organizationId, ...(g.relatedOrgIds ?? [])]));
        const teams = allOrgs
          .filter(o => descIds.includes(o.id)
            && (o.type === 'TEAM' || (o.type === 'HEADQUARTERS' && goalOrgIds.has(o.id))))
          .sort((a, b) => a.name.localeCompare(b.name, 'ko'));
        setTeamOrgs(teams);
        if (teams.length > 0) {
          // 뒤로가기 복원 — 저장된 탭이 유효하면 그 탭, 아니면 첫 팀
          let restored = '';
          try { restored = sessionStorage.getItem(ACTIVE_TEAM_KEY) ?? ''; } catch { /* 무시 */ }
          const valid = restored && teams.some(t => t.id === restored) ? restored : teams[0].id;
          setActiveTeamIdRaw(valid);
        }
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [userProfile, year]);

  const activeTeam = teamOrgs.find(t => t.id === activeTeamId);
  const teamMembers = activeTeam ? scopedUsers.filter(u => u.organizationId === activeTeam.id) : [];
  const teamLeads = teamMembers.filter(u => u.role === 'TEAM_LEAD').sort(compareByHireThenName);
  const teamMembersOnly = teamMembers.filter(u => u.role === 'MEMBER').sort(compareByHireThenName);
  // 팀 목표 = 조직 체인 기준 (목표 소속 조직 또는 연관 조직이 이 팀) — 겸직자 타 팀 목표 누수 없음
  const teamGoals = activeTeam
    ? scopedGoals.filter(g => g.organizationId === activeTeam.id || (g.relatedOrgIds ?? []).includes(activeTeam.id))
    : [];
  const teamAvg = avgProgressExcludingAbandoned(teamGoals);
  const teamCounts = bucketize(teamGoals);
  // 목표별 참여 인원 + 사람별 가중치(기여도). 임원이 한눈에 누가 얼마나 기여하는지 파악.
  function participantsDetailOf(g: Goal): { id: string; name: string; weight: number | null }[] {
    const ids = [g.userId, ...(g.collaboratorIds ?? [])];
    const seen = new Set<string>();
    return ids
      .filter(id => id && !seen.has(id) && (seen.add(id), true))
      .map(id => ({
        id,
        name: nameById[id] ?? '',
        weight: g.weights?.[id] ?? (id === g.userId ? (g.weight ?? null) : null),
      }))
      .filter(p => p.name);
  }

  // 부문 확인까지 끝났고 상위임원의 최종 확인이 남은 목표 — 배지가 '완료'로 보이지 않게
  const awaitsTop = (g: Goal) => awaitsTopCompletion(g, yearOrgs);

  // 보기 모드 — 기본 '팀 목표별'(현재), '개인별'(병렬 카드)
  const [viewMode, setViewMode] = useState<'team' | 'person'>('team');
  // 개인별: 활성 팀의 각 구성원 목표(owner 또는 공동수행자)
  function goalsOfUser(uid: string): Goal[] {
    return scopedGoals.filter(g => g.userId === uid || (g.collaboratorIds ?? []).includes(uid));
  }

  return (
    <div className="flex flex-col h-full">
      <Header title="핵심목표 진행현황" />
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-5xl mx-auto space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm text-gray-500">{year}년 소관 조직 팀별 업무 진행현황 (임원 확정 목표만)</p>
            <YearTabBar selectedYear={year} yearTabs={YEAR_TABS} onChange={setViewYear} />
          </div>

          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map(i => <div key={i} className="h-48 animate-pulse rounded-2xl bg-gray-100" />)}
            </div>
          ) : teamOrgs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-gray-400">
              <Target className="mb-3 h-10 w-10" />
              <p className="text-sm">소관 조직에 팀이 없습니다.</p>
            </div>
          ) : (
            <>
              {/* 팀 탭 */}
              <div className="flex flex-wrap gap-1 border-b">
                {teamOrgs.map(team => {
                  const isActive = team.id === activeTeamId;
                  return (
                    <button
                      key={team.id}
                      onClick={() => setActiveTeamId(team.id)}
                      className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${
                        isActive
                          ? 'border-blue-600 text-blue-700'
                          : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300'
                      }`}
                    >
                      {team.name}
                    </button>
                  );
                })}
                {/* 보기 모드 토글 — 팀 목표별 / 개인별 */}
                <div className="ml-auto flex items-center gap-1 self-center pb-1">
                  <button onClick={() => setViewMode('team')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${viewMode === 'team' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                    팀 목표별
                  </button>
                  <button onClick={() => setViewMode('person')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${viewMode === 'person' ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-500 hover:bg-gray-200'}`}>
                    개인별
                  </button>
                </div>
              </div>

              {activeTeam && (
                <div className="rounded-2xl border bg-white shadow-sm overflow-hidden">
                  {/* 팀 헤더 — 평균 진척도 */}
                  <div className="px-5 py-4 border-b bg-gradient-to-r from-blue-50 to-white">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex-1">
                        <p className="text-base font-bold text-gray-900">{activeTeam.name}</p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          <Users className="inline h-3.5 w-3.5 mr-1" />
                          팀장 {teamLeads.length}명 · 팀원 {teamMembersOnly.length}명
                          {' '}· 완료 <span className="font-medium text-green-700">{teamCounts.completed.length}</span>
                          {' '}/ 추진중 <span className="font-medium text-blue-700">{teamCounts.inProgress.length}</span>
                          {teamCounts.abandoned.length > 0 && (
                            <> / 포기 <span className="font-medium text-gray-600">{teamCounts.abandoned.length}</span> (평균 제외)</>
                          )}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="text-xs text-gray-400">팀 평균 진척도</p>
                        <p className="text-2xl font-bold text-gray-800">{teamAvg}%</p>
                      </div>
                    </div>
                    <Progress value={teamAvg} className="h-2 mt-3" />
                  </div>

                  {viewMode === 'person' ? (
                    /* 개인별 — 팀장→팀원 병렬 카드 */
                    teamMembers.length > 0 ? (
                      <div className="p-4 grid gap-3 grid-cols-1 sm:grid-cols-2 xl:grid-cols-3">
                        {[...teamLeads, ...teamMembersOnly].map(user => (
                          <UserCard key={user.id} user={user} goals={goalsOfUser(user.id)} isLead={teamLeads.some(l => l.id === user.id)} awaitsTop={awaitsTop} />
                        ))}
                      </div>
                    ) : (
                      <p className="px-5 py-6 text-xs text-gray-400 text-center">소속 인원이 없습니다.</p>
                    )
                  ) : (
                    /* 팀 목표별 나열 — 완료/추진중(+포기 토글), 각 목표에 진행률·수행자 표시 */
                    teamGoals.length > 0 ? (
                      <div className="p-4 space-y-4">
                        {teamCounts.inProgress.length > 0 && (
                          <GoalGroup label="추진중" color="blue" goals={teamCounts.inProgress} partsOf={participantsDetailOf} />
                        )}
                        {teamCounts.completed.length > 0 && (
                          <GoalGroup label="완료" color="green" goals={teamCounts.completed} partsOf={participantsDetailOf} awaitsTop={awaitsTop} />
                        )}
                        {teamCounts.abandoned.length > 0 && (
                          <AbandonedGroup goals={teamCounts.abandoned} partsOf={participantsDetailOf} />
                        )}
                      </div>
                    ) : (
                      <p className="px-5 py-6 text-xs text-gray-400 text-center">등록된 팀 목표가 없습니다.</p>
                    )
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** 개인별 보기 — 사용자 1명 카드. 완료/추진중 펼침, 포기는 접힘 토글. 팀장 강조. */
function UserCard({ user, goals, isLead, awaitsTop }: { user: User; goals: Goal[]; isLead?: boolean; awaitsTop: (g: Goal) => boolean }) {
  const { completed, inProgress, abandoned } = bucketize(goals);
  const userAvg = avgProgressExcludingAbandoned(goals);
  const [showAbandoned, setShowAbandoned] = useState(false);
  return (
    <div className={`rounded-xl border bg-white p-3 flex flex-col ${isLead ? 'border-amber-300 ring-1 ring-amber-100' : ''}`}>
      <div className="flex items-center gap-1.5 mb-1">
        {isLead && <Crown className="h-3.5 w-3.5 text-amber-500 shrink-0" />}
        <MemberInfoModal userId={user.id} userName={user.name} targetRole={user.role} />
        {user.position && <span className="text-xs text-gray-400">{user.position}</span>}
      </div>
      <div className="flex items-center gap-2 mb-2">
        <Progress value={userAvg} className="h-1.5 flex-1" />
        <span className="text-xs font-semibold text-gray-600 w-8 text-right">{userAvg}%</span>
      </div>
      <p className="text-[11px] text-gray-500 mb-2">
        전체 {goals.length}건 · 완료 <span className="font-medium text-green-600">{completed.length}</span>
        {' '}/ 추진중 <span className="font-medium text-blue-600">{inProgress.length}</span>
        {' '}/ 포기 <span className="font-medium text-gray-500">{abandoned.length}</span>
      </p>
      {goals.length === 0 ? (
        <p className="text-xs text-gray-400">등록된 목표가 없습니다.</p>
      ) : (
        <div className="space-y-2 flex-1">
          {inProgress.length > 0 && <GoalGroup label="추진중" color="blue" goals={inProgress} />}
          {completed.length > 0 && <GoalGroup label="완료" color="green" goals={completed} awaitsTop={awaitsTop} />}
          {abandoned.length > 0 && (
            <div>
              <button type="button" onClick={() => setShowAbandoned(v => !v)}
                className="text-[11px] font-semibold inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-50 border border-gray-200 text-gray-500 hover:bg-gray-100">
                포기 {abandoned.length}
                {showAbandoned ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
              {showAbandoned && <div className="mt-1"><GoalGroup label="" color="gray" goals={abandoned} muted hideLabel /></div>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** 포기 목표 접힘 토글 그룹 */
function AbandonedGroup({ goals, partsOf }: { goals: Goal[]; partsOf?: (g: Goal) => { id: string; name: string; weight: number | null }[] }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <button
        type="button"
        onClick={() => setShow(v => !v)}
        className="text-[11px] font-semibold inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-gray-50 border border-gray-200 text-gray-500 hover:bg-gray-100"
      >
        포기 {goals.length}
        {show ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
      </button>
      {show && (
        <div className="mt-1">
          <GoalGroup label="" color="gray" goals={goals} muted hideLabel partsOf={partsOf} />
        </div>
      )}
    </div>
  );
}

function GoalGroup({ label, color, goals, muted, hideLabel, partsOf, awaitsTop }: { label: string; color: 'green' | 'blue' | 'gray'; goals: Goal[]; muted?: boolean; hideLabel?: boolean; partsOf?: (g: Goal) => { id: string; name: string; weight: number | null }[]; awaitsTop?: (g: Goal) => boolean }) {
  const colorMap = {
    green: 'bg-green-50 border-green-200 text-green-700',
    blue:  'bg-blue-50 border-blue-200 text-blue-700',
    gray:  'bg-gray-50 border-gray-200 text-gray-500',
  };
  return (
    <div>
      {!hideLabel && (
        <p className={`text-[11px] font-semibold inline-block px-1.5 py-0.5 rounded ${colorMap[color]} mb-1`}>
          {label} {goals.length}
        </p>
      )}
      <div className="space-y-1">
        {goals.map(goal => {
          const parts = partsOf ? partsOf(goal) : [];
          return (
          <Link key={goal.id} href={`/goals/${goal.id}`}>
            <div className={`flex items-center gap-3 rounded-lg border px-3 py-2 hover:shadow-sm hover:border-blue-200 transition-all cursor-pointer ${muted ? 'bg-gray-50' : 'bg-white'}`}>
              <GoalStatusBadge goal={goal} unifyActive awaitingTop={awaitsTop?.(goal)} />
              <div className="flex-1 min-w-0">
                <p className={`text-sm truncate ${muted ? 'text-gray-500 line-through' : 'text-gray-800'}`}>{goal.title}</p>
                {parts.length > 1 && <p className="text-[11px] text-purple-500 mt-0.5">공동 {parts.length}명</p>}
              </div>
              {!muted && (
                <div className="flex items-center gap-2 min-w-[80px] shrink-0">
                  <Progress value={goal.progress} className="h-1.5 flex-1" />
                  <span className="text-xs text-gray-500 w-8 text-right">{goal.progress}%</span>
                </div>
              )}
              {/* 우측 고정 열: 참여 인원 · 가중치(기여도) */}
              {parts.length > 0 && (
                <div className="shrink-0 w-32 border-l border-gray-100 pl-3 space-y-0.5">
                  {parts.map(p => (
                    <div key={p.id} className="flex items-center justify-between gap-1.5 text-[11px]">
                      <span className="text-gray-700 truncate">{p.name}</span>
                      {p.weight != null
                        ? <span className="shrink-0 font-semibold text-indigo-600">{p.weight}%</span>
                        : <span className="shrink-0 text-gray-300">–</span>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Link>
          );
        })}
      </div>
    </div>
  );
}
