'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { format } from 'date-fns';
import { ko } from 'date-fns/locale';
import { CheckSquare, User, Users, Calendar, ChevronDown, ChevronUp, Lock, UserX } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { getPendingGoalsByOrganizations, getGoalsByOrganizations, getAllUsers, getOrganizations, updateGoal, addGoalHistory, getPendingWeightChangeRequestsForApprover, approveWeightChangeRequest, rejectWeightChangeRequest } from '@/lib/firestore';
import Header from '@/components/layout/Header';
import GoalStatusBadge from '@/components/goals/GoalStatusBadge';
import AuthGuard from '@/components/layout/AuthGuard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import type { Goal, User as AppUser, Organization, WeightChangeRequest } from '@/types';
import {
  getDescendantOrgIds as sharedGetDescendantOrgIds,
  getOrgChain as sharedGetOrgChain,
  getMyApprovalRole as sharedGetMyApprovalRole,
  getApprovalRowState,
  combineMyApproval,
  awaitsTopCompletion,
  topExecOrgOf,
  approvalStepName,
  stageLabel,
  approverTitle,
  type ApprovalRole,
} from '@/lib/approval-filters';
import {
  myApprovalOrgIds, buildApprovalTeams, approvalGuide, severalSeatsGuide, goalParticipants, participantsAfterApproval,
  type ApprovalTeam, type GoalParticipant,
} from '@/lib/approval-groups';

export default function ApprovalsPage() {
  return (
    <AuthGuard allowedRoles={['TEAM_LEAD', 'EXECUTIVE']}>
      <ApprovalsContent />
    </AuthGuard>
  );
}

// ── 유틸 ──────────────────────────────────────────────
// 공유 유틸(src/lib/approval-filters.ts) 사용 — 대시보드 카운트와 항상 일치하도록
const getDescendantOrgIds = sharedGetDescendantOrgIds;
const getOrgChain = sharedGetOrgChain;
const getMyApprovalRole = sharedGetMyApprovalRole;

// ── 뱃지 ─────────────────────────────────────────────────────

const GOAL_TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  TASK:          { label: '과제업무',     cls: 'bg-blue-50 text-blue-700' },
  GENERAL_MAJOR: { label: '주요업무',     cls: 'bg-green-50 text-green-700' },
  COLLAB:        { label: '공동과제업무', cls: 'bg-purple-50 text-purple-700' },
  TRANSFERRED:   { label: '이관업무',     cls: 'bg-amber-50 text-amber-700' },
};

// ── 메인 컴포넌트 ─────────────────────────────────────────────

function ApprovalsContent() {
  const { userProfile } = useAuth();
  const { activeYear, isYearLocked } = useActiveYear();
  const [goals,   setGoals]   = useState<Goal[]>([]);
  const [users,   setUsers]   = useState<Record<string, AppUser>>({});
  const [allOrgs, setAllOrgs] = useState<Organization[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [weightReqs, setWeightReqs] = useState<WeightChangeRequest[]>([]); // 가중치 변경 약식 승인 대기
  // 팀별 구분 — 맡은 팀이 둘 이상인 책임자용 (판정은 lib/approval-groups)
  const [myOrgIds, setMyOrgIds] = useState<string[]>([]);               // 내가 목표를 승인하는 조직
  const [yearGoals, setYearGoals] = useState<Goal[] | null>(null);      // 그 조직들의 활성 연도 목표 전체(불러오기 전·실패 시 null)
  // 고른 팀은 주소에 남긴다 — 목표를 열어 처리하고 뒤로 오면 보던 팀이 그대로이고, 메뉴로 새로 들어오면 전체부터 보인다
  const teamParam = useSearchParams()?.get('team') ?? '';

  async function load() {
    if (!userProfile) return;
    try {
      const [orgsData, allUsers] = await Promise.all([getOrganizations(), getAllUsers()]);
      setAllOrgs(orgsData);
      setUsers(Object.fromEntries(allUsers.map(u => [u.id, u])));
      getPendingWeightChangeRequestsForApprover(userProfile.id).then(setWeightReqs).catch(() => {});

      // 내가 leaderId로 등록된 조직 목록
      const myLedOrgs = orgsData.filter(o => o.leaderId === userProfile.id);

      // 조회 범위 루트 조직 결정
      const rootIdSet = new Set<string>([userProfile.organizationId]);
      myLedOrgs.forEach(o => rootIdSet.add(o.id));

      // EXECUTIVE/CEO이고 leaderId 미설정인 경우:
      // 소속 조직 체인을 위로 올라가 DIVISION 또는 COMPANY를 찾아 범위 확장
      if (userProfile.role === 'EXECUTIVE' || userProfile.role === 'CEO') {
        const chain = getOrgChain(userProfile.organizationId, orgsData);
        const divOrg = chain.find(o => o.type === 'DIVISION');
        const companyOrg = chain.find(o => o.type === 'COMPANY');
        const rootOrg = divOrg ?? companyOrg;
        if (rootOrg) rootIdSet.add(rootOrg.id);
      }

      const scopeOrgIds = [...new Set(
        [...rootIdSet].flatMap(id => getDescendantOrgIds(id, orgsData))
      )];

      const pendingGoals = await getPendingGoalsByOrganizations(scopeOrgIds);
      setGoals(pendingGoals);

      // 팀별 현황(그 팀의 올해 목표 전체)은 맡은 조직이 둘 이상일 때만 — 대기 목록이 먼저 뜨도록 기다리지 않는다
      const mine = myApprovalOrgIds(scopeOrgIds, orgsData, userProfile);
      setMyOrgIds(mine);
      if (mine.length >= 2) {
        getGoalsByOrganizations(mine, activeYear).then(setYearGoals).catch(e => {
          console.error('팀별 목표 현황 로드 실패:', e);
          setYearGoals(null);
          toast.error('팀별 목표 현황을 불러오지 못했습니다. 대기 건은 그대로 처리할 수 있습니다.');
        });
      }
    } catch (e) {
      console.error('승인 대기함 로드 실패:', e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!userProfile) return;
    load();
  }, [userProfile]);

  async function handleWeightApprove(req: WeightChangeRequest) {
    if (!userProfile) return;
    setActionLoading(`w_${req.id}`);
    try {
      await approveWeightChangeRequest(req.userId, req.cycleYear);
      toast.success(`${req.userName ?? ''}님 가중치 배분을 승인했습니다.`);
      setWeightReqs(prev => prev.filter(r => r.id !== req.id));
    } catch (e: any) { toast.error(e?.message ?? '승인 실패'); }
    finally { setActionLoading(null); }
  }
  // 가중치 반려 — 인앱 다이얼로그로 사유 입력(브라우저 prompt 사용 금지)
  const [weightRejectTarget, setWeightRejectTarget] = useState<WeightChangeRequest | null>(null);
  const [weightRejectComment, setWeightRejectComment] = useState('');
  async function handleWeightReject() {
    const req = weightRejectTarget;
    if (!userProfile || !req) return;
    setActionLoading(`w_${req.id}`);
    try {
      await rejectWeightChangeRequest(req.userId, req.cycleYear, weightRejectComment.trim() || undefined);
      toast.success(`${req.userName ?? ''}님 가중치 배분을 반려했습니다.`);
      setWeightReqs(prev => prev.filter(r => r.id !== req.id));
      setWeightRejectTarget(null);
      setWeightRejectComment('');
    } catch (e: any) { toast.error(e?.message ?? '반려 실패'); }
    finally { setActionLoading(null); }
  }

  // ── 목록 필터링 ─────────────────────────────────────────────

  function myRole(g: Goal) {
    if (!userProfile) return null;
    const myOrg = allOrgs.find(o => o.id === userProfile.organizationId);
    const chainRole = getMyApprovalRole(g, allOrgs, userProfile.id, userProfile.role, myOrg);
    if (chainRole) return chainRole;
    // 최후 fallback: userProfile.role 기준 (소속 조직도 못 찾는 극단 케이스)
    // CEO 는 인사평가 결재 라인에 참여하지 않음
    if (userProfile.role === 'TEAM_LEAD') return 'TEAM_LEAD' as const;
    if (userProfile.role === 'EXECUTIVE') return 'EXEC' as const;
    return null;
  }

  function hasHQ(g: Goal | undefined) {
    if (!g?.organizationId) return false;
    const chain = getOrgChain(g.organizationId, allOrgs);
    // 실질적인 HQ 중간 승인 단계는 HEADQUARTERS와 DIVISION이 모두 있을 때만 존재
    // HQ만 있고 DIVISION이 없으면 (e.g. COMPANY→HQ→TEAM) HQ head가 최종 승인자
    return chain.some(o => o.type === 'HEADQUARTERS' && !!o.leaderId) && chain.some(o => o.type === 'DIVISION');
  }

  /** 부문 위에 상위임원 단계가 있는지 — 있으면 최종 승인자는 임원이 아니라 상위임원이다 */
  function hasTopExec(g: Goal | undefined) {
    return !!g?.organizationId && !!topExecOrgOf(getOrgChain(g.organizationId, allOrgs));
  }

  // 목표의 팀에 명시적 팀장이 없는 경우(leaderId 미지정) — 본부장/임원이 1차 대행
  function teamHasNoLead(g: Goal): boolean {
    if (!g.organizationId) return false;
    const chain = getOrgChain(g.organizationId, allOrgs);
    const teamOrg = chain.find(o => o.type === 'TEAM');
    return !!teamOrg && !teamOrg.leaderId;
  }

  /** 목표 승인 요청 (PENDING_APPROVAL / LEAD_APPROVED) — 본인 단계 이상 모두 포함 */
  const approvalGoals = goals.filter(g => {
    if (g.status !== 'PENDING_APPROVAL' && g.status !== 'LEAD_APPROVED') return false;
    if (!userProfile) return false;
    const rs = getApprovalRowState(g, allOrgs, users, userProfile.id, userProfile.role);
    return rs.state === 'NEXT' || rs.state === 'UPSTREAM';
  });

  /** 완료 확인 요청 — 완료 승인 전용 필드(completion*) 기준으로 판별 */
  const completionGoals = goals.filter(g => {
    if (g.status !== 'COMPLETED') return false;
    if (!userProfile) return false;
    const rs = getApprovalRowState(g, allOrgs, users, userProfile.id, userProfile.role);
    return rs.state === 'NEXT' || rs.state === 'UPSTREAM';
  });

  /** 포기 요청 */
  const abandonGoals = goals.filter(g => {
    if (g.status !== 'PENDING_ABANDON') return false;
    if (!userProfile) return false;
    const rs = getApprovalRowState(g, allOrgs, users, userProfile.id, userProfile.role);
    return rs.state === 'NEXT' || rs.state === 'UPSTREAM';
  });

  const isEmpty = approvalGoals.length === 0 && completionGoals.length === 0 && abandonGoals.length === 0 && weightReqs.length === 0;

  // ── 과제업무 전환 처리 ────────────────────────────────────────

  async function handlePromotionApprove(goal: Goal, promoteToTask: boolean) {
    if (!userProfile) return;
    if (isYearLocked(goal.cycleYear)) { toast.error(`${goal.cycleYear}년은 확정된 연도입니다. 승인 처리가 불가합니다.`); return; }
    setActionLoading(goal.id);
    const nextStep = `${hasTopExec(goal) ? '상위임원' : '임원'}의 최종 승인을 기다립니다.`;
    try {
      if (promoteToTask) {
        await updateGoal(goal.id, {
          promotionStatus: 'APPROVED',
          goalType: 'TASK',
          generalType: undefined,
          status: 'LEAD_APPROVED',
          leadApprovedBy: userProfile.id,
          leadApprovedAt: new Date(),
        });
        await addGoalHistory({
          goalId: goal.id, changedBy: userProfile.id,
          changeType: 'APPROVED',
          previousStatus: goal.status, newStatus: 'LEAD_APPROVED',
          comment: `과제업무로 전환 승인. ${nextStep}`,
        });
        toast.success(`과제업무로 전환했습니다. ${nextStep}`);
      } else {
        await updateGoal(goal.id, {
          promotionStatus: 'REJECTED',
          status: 'LEAD_APPROVED',
          leadApprovedBy: userProfile.id,
          leadApprovedAt: new Date(),
        });
        await addGoalHistory({
          goalId: goal.id, changedBy: userProfile.id,
          changeType: 'APPROVED',
          previousStatus: goal.status, newStatus: 'LEAD_APPROVED',
          comment: `주요업무 1차 승인 완료. ${nextStep}`,
        });
        toast.success(`주요업무 1차 승인. ${nextStep}`);
      }
      await load();
    } catch {
      toast.error('처리 중 오류가 발생했습니다.');
    } finally {
      setActionLoading(null);
    }
  }

  // ── 렌더 ─────────────────────────────────────────────────────

  // 팀별 구분 — 맡은 팀이 둘 이상인 책임자(겸직 팀장·본부장·임원)에게만. 하나면 종전처럼 요청 종류별 목록만 보여 준다.
  const teams = userProfile && !loading
    ? buildApprovalTeams({
        me: userProfile, allOrgs, users: Object.values(users), myOrgIds,
        goals: [...approvalGoals, ...completionGoals, ...abandonGoals], weightReqs, yearGoals,
      })
    : [];
  const byTeam = teams.length >= 2;
  const selectedTeam = byTeam ? teams.find(t => t.orgId === teamParam) : undefined;
  const waitingCount = (t: ApprovalTeam) => t.goals.length + t.weightReqs.length;
  // 전체 보기에서는 처리할 건이 있는 팀을 위에(그 안에서는 조직도 순서)
  const shownTeams = selectedTeam ? [selectedTeam]
    : [...teams].sort((a, b) => Number(waitingCount(b) > 0) - Number(waitingCount(a) > 0));

  function selectTeam(orgId: string) {
    window.history.replaceState(null, '', `${window.location.pathname}${orgId ? `?team=${encodeURIComponent(orgId)}` : ''}`);
  }

  function rowStateOf(goal: Goal) {
    return userProfile
      ? getApprovalRowState(goal, allOrgs, users, userProfile.id, userProfile.role)
      : { state: 'NONE' as const };
  }

  /** 부문 확인까지 끝나고 상위임원의 최종 확인이 남은 목표 — 확정된 연도는 지금 조직으로 판정하지 않는다 */
  const awaitingTop = (goal: Goal) => !isYearLocked(goal.cycleYear) && awaitsTopCompletion(goal, allOrgs);

  function renderRows(list: Goal[]) {
    return (
      <div className="space-y-2">
        {list.map(goal => {
          const rs = rowStateOf(goal);
          const role = myRole(goal) ?? 'TEAM_LEAD';
          // 결재선의 자리를 둘 이상 맡은 책임자는 이번 승인으로 처리될 단계를 적는다
          const mine = userProfile ? combineMyApproval(goal, allOrgs, users[goal.userId]?.role, userProfile) : null;
          return (
            <ApprovalRow
              key={goal.id}
              goal={goal}
              requester={users[goal.userId]}
              requesterOrgName={allOrgs.find(o => o.id === users[goal.userId]?.organizationId)?.name}
              participants={goalParticipants(goal, users, allOrgs)}
              participantsAfter={participantsAfterApproval(goal, users, allOrgs)}
              approvalRole={role}
              stepLabel={mine ? `${mine.label} 대기` : role === 'HQ_HEAD' ? '2차 승인 대기' : undefined}
              awaitingTop={awaitingTop(goal)}
              actionLoading={actionLoading === goal.id}
              onPromotionApprove={handlePromotionApprove}
              isUpstream={rs.state === 'UPSTREAM'}
              pendingStageLabel={rs.pendingStage ? approverTitle(rs.pendingStage.userId, Object.values(users), stageLabel(rs.pendingStage.role)) : undefined}
            />
          );
        })}
      </div>
    );
  }

  /** 요청 종류별 목록 — 맡은 팀이 하나면 화면 전체가, 둘 이상이면 팀마다 이 목록이 된다 */
  function renderSections(
    list: { approval: Goal[]; completion: Goal[]; abandon: Goal[]; weights: WeightChangeRequest[] },
  ) {
    // 한 팀의 목록이라 결재선이 모두 같다 — 첫 건으로 내 단계를 정한다. 불러오는 동안에는 건이 없으므로 단계를 적지 않는다.
    const first = [...list.approval, ...list.completion, ...list.abandon][0];
    const role = first ? myRole(first) : null;
    const several = first && userProfile ? severalSeatsGuide(first.organizationId, allOrgs, userProfile) : null;   // 자리를 둘 이상 맡은 책임자
    const step = several?.steps ?? (role && approvalStepName(role, hasTopExec(first)));
    const suffix = role === 'HQ_HEAD' && !several ? ' (본부)' : '';
    const guide = several?.guide ?? approvalGuide(role, hasHQ(first), hasTopExec(first));
    return (
      <>
        {/* 가중치 배분 변경 요청 (약식 승인) */}
        {list.weights.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-700">가중치 배분 변경 요청 ({list.weights.length})</h3>
            <p className="text-xs text-gray-400">팀원이 제출한 핵심목표 가중치 배분(합 100%)입니다. 변경 전·후를 확인하고 승인하세요.</p>
            {list.weights.map(req => (
              <WeightRequestCard
                key={req.id}
                req={req}
                busy={actionLoading === `w_${req.id}`}
                onApprove={() => handleWeightApprove(req)}
                onReject={() => { setWeightRejectComment(''); setWeightRejectTarget(req); }}
              />
            ))}
          </section>
        )}

        {/* 목표 승인 요청 */}
        {(loading || list.approval.length > 0) && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-700">
              목표 승인 요청{step && ` — ${step} 승인${suffix}`} ({list.approval.length})
            </h3>
            {guide && <p className="text-xs text-gray-400">{guide}</p>}
            {loading ? <SkeletonList /> : renderRows(list.approval)}
          </section>
        )}

        {/* 완료 확인 요청 */}
        {(loading || list.completion.length > 0) && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-700">
              완료 확인 요청{step && ` — ${step} 확인${suffix}`} ({list.completion.length})
            </h3>
            {loading ? <SkeletonList /> : renderRows(list.completion)}
          </section>
        )}

        {/* 포기 요청 */}
        {(loading || list.abandon.length > 0) && (
          <section className="space-y-3">
            <h3 className="text-sm font-semibold text-gray-700">포기 요청 ({list.abandon.length})</h3>
            {loading ? <SkeletonList /> : renderRows(list.abandon)}
          </section>
        )}
      </>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header title="승인 대기함" />
      <div className="flex-1 p-6 space-y-6">

        {/* 팀 탭 — 맡은 팀이 둘 이상일 때만. 숫자는 그 팀의 대기 건수 */}
        {byTeam && (
          <div className="flex flex-wrap gap-1 border-b">
            {[{ orgId: '', name: '전체', count: teams.reduce((n, t) => n + waitingCount(t), 0) },
              ...teams.map(t => ({ orgId: t.orgId, name: t.name, count: waitingCount(t) }))].map(tab => {
              const isActive = tab.orgId === (selectedTeam?.orgId ?? '');
              return (
                <button
                  key={tab.orgId || 'all'}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => selectTeam(tab.orgId)}
                  className={cn('inline-flex items-center gap-1.5 px-3 md:px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors',
                    isActive ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300')}
                >
                  {tab.name}
                  <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none',
                    tab.count === 0 ? 'bg-gray-100 text-gray-400' : isActive ? 'bg-blue-600 text-white' : 'bg-blue-50 text-blue-700')}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {isEmpty && !loading && (
          <div className={cn('flex flex-col items-center justify-center text-gray-400', byTeam ? 'py-8' : 'py-20')}>
            <CheckSquare className="mb-3 h-10 w-10" />
            <p className="text-sm">처리할 항목이 없습니다.</p>
          </div>
        )}

        {byTeam ? shownTeams.map(team => (
          <TeamBlock
            key={team.orgId}
            team={team}
            year={activeYear}
            nextCount={team.goals.filter(g => rowStateOf(g).state === 'NEXT').length + team.weightReqs.length}
            users={users}
            allOrgs={allOrgs}
            showAllGoals={!!selectedTeam}
            awaitingTop={awaitingTop}
          >
            {waitingCount(team) > 0 && renderSections({
              approval: approvalGoals.filter(g => team.goals.includes(g)),
              completion: completionGoals.filter(g => team.goals.includes(g)),
              abandon: abandonGoals.filter(g => team.goals.includes(g)),
              weights: team.weightReqs,
            })}
          </TeamBlock>
        )) : renderSections({
          approval: approvalGoals, completion: completionGoals, abandon: abandonGoals, weights: weightReqs,
        })}
      </div>

      {/* 가중치 배분 반려 — 사유 입력 다이얼로그 */}
      <Dialog open={!!weightRejectTarget} onOpenChange={v => { if (!v) setWeightRejectTarget(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>가중치 배분 반려</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-gray-600">
            <b>{weightRejectTarget?.userName ?? ''}</b>님의 {weightRejectTarget?.cycleYear}년 가중치 배분 요청을 반려합니다.
          </p>
          <Textarea
            rows={3}
            value={weightRejectComment}
            onChange={e => setWeightRejectComment(e.target.value)}
            placeholder="반려 사유 (선택)"
          />
          <DialogFooter className="gap-2">
            <Button variant="ghost" onClick={() => setWeightRejectTarget(null)}>취소</Button>
            <Button variant="destructive" disabled={actionLoading === `w_${weightRejectTarget?.id}`} onClick={handleWeightReject}>
              {actionLoading === `w_${weightRejectTarget?.id}` ? '처리 중…' : '반려'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── 팀 묶음 ───────────────────────────────────────────────────

interface TeamBlockProps {
  team: ApprovalTeam;
  year: number;
  nextCount: number;             // 내 차례인 건수
  users: Record<string, AppUser>;
  allOrgs: Organization[];
  showAllGoals: boolean;         // 팀 하나를 골라 볼 때 — 그 밖의 목표도 펼쳐 둔다
  awaitingTop: (goal: Goal) => boolean;   // 상위임원의 최종 확인이 남았는지(상태 배지용)
  children: React.ReactNode;     // 대기 건 목록
}

/** 한 팀의 대기 건 + 그 팀의 올해 목표 현황(전체 건수 · 목표가 없는 사람 · 대기함에 없는 목표) */
function TeamBlock({ team, year, nextCount, users, allOrgs, showAllGoals, awaitingTop, children }: TeamBlockProps) {
  const [open, setOpen] = useState(false);
  const status = team.year;
  const total = team.goals.length + team.weightReqs.length;
  const expanded = showAllGoals || open;
  const others = status?.others ?? [];
  const othersLabel = total > 0 ? '그 밖의 목표' : '팀 목표';   // 대기 건이 없으면 이 목록이 팀 목표의 전부다
  return (
    <section className="rounded-2xl border bg-white shadow-sm overflow-hidden">
      <div className="px-5 py-3.5 bg-gradient-to-r from-blue-50 to-white">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-gray-900">
              {team.name}
              {team.path && <span className="ml-2 text-xs font-normal text-gray-400">{team.path}</span>}
            </h2>
            {status && (
              <p className="mt-0.5 text-xs text-gray-500">
                {year}년 목표 <b className="text-gray-700">{status.total}건</b>
                {status.total > 0 && <> · 승인 대기 {status.waiting} · 진행 중 {status.active} · 완료 {status.completed}</>}
                {status.joined > 0 && <> · 다른 팀 목표에 참여 {status.joined}건</>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs font-medium">
            {nextCount > 0 && <span className="rounded-full bg-blue-600 px-2.5 py-1 text-white">내 차례 {nextCount}건</span>}
            {total > nextCount && <span className="rounded-full bg-gray-100 px-2.5 py-1 text-gray-500">앞 단계 검토 중 {total - nextCount}건</span>}
            {total === 0 && <span className="py-1 text-gray-400">처리할 항목 없음</span>}
          </div>
        </div>
        {status && status.without.length > 0 && (
          <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            <UserX className="mr-1 -mt-0.5 inline h-3.5 w-3.5" />
            <b>올라온 목표가 없는 사람 {status.without.length}명</b> — {status.without.map(u => u.name).join(', ')}
          </p>
        )}
      </div>

      {(total > 0 || others.length > 0) && (
        <div className="border-t p-4 space-y-5">
          {children}
          {others.length > 0 && (
            <div className="space-y-2">
              {showAllGoals ? (
                <h3 className="text-sm font-semibold text-gray-700">
                  {othersLabel} ({others.length})
                  <span className="ml-1.5 text-xs font-normal text-gray-400">이미 승인됐거나 다른 단계에서 검토 중인 목표</span>
                </h3>
              ) : (
                <button
                  type="button"
                  aria-expanded={open}
                  onClick={() => setOpen(v => !v)}
                  className="flex w-full items-center justify-between rounded-lg border bg-gray-50 px-3 py-2 text-sm text-gray-600 hover:bg-gray-100 transition-colors"
                >
                  <span>{othersLabel} {others.length}건 {open ? '접기' : '보기'}</span>
                  {open ? <ChevronUp className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                </button>
              )}
              {expanded && others.map(goal => (
                <TeamGoalRow
                  key={goal.id}
                  goal={goal}
                  participants={goalParticipants(goal, users, allOrgs)}
                  awaitingTop={awaitingTop(goal)}
                  fromOrgName={goal.organizationId !== team.orgId ? allOrgs.find(o => o.id === goal.organizationId)?.name : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** 대기함에 없는 팀 목표 한 줄 — 상태 · 제목 · 참여 인원 */
function TeamGoalRow({ goal, participants, awaitingTop, fromOrgName }: { goal: Goal; participants: GoalParticipant[]; awaitingTop: boolean; fromOrgName?: string }) {
  return (
    <Link href={`/goals/${goal.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-white px-3 py-2 hover:shadow-sm transition-shadow">
      <GoalStatusBadge goal={goal} unifyActive awaitingTop={awaitingTop} />
      <span className="flex min-w-[10rem] flex-1 items-center gap-1.5 text-sm text-gray-800">
        {goal.isConfidential && <span title="대내외비"><Lock className="h-3 w-3 text-red-500" /></span>}
        <span className="line-clamp-1">{goal.title}</span>
      </span>
      <span className="flex items-center gap-1 text-xs text-gray-500">
        {fromOrgName && <span className="mr-1 rounded bg-gray-100 px-1.5 py-0.5 text-[11px] text-gray-500">{fromOrgName} 목표에 참여</span>}
        {participants.length > 1 ? <Users className="h-3.5 w-3.5 shrink-0 text-purple-500" /> : <User className="h-3.5 w-3.5 shrink-0" />}
        {participantNames(participants)}
      </span>
    </Link>
  );
}

// ── 가중치 배분 변경 요청 카드 ────────────────────────────────

function WeightRequestCard({ req, busy, onApprove, onReject }: { req: WeightChangeRequest; busy: boolean; onApprove: () => void; onReject: () => void }) {
  const keys = Array.from(new Set([...Object.keys(req.after ?? {}), ...Object.keys(req.before ?? {})]));
  return (
    <div className="rounded-xl border bg-white p-4 shadow-sm space-y-3">
      <div className="text-sm font-semibold text-gray-900">
        {req.userName ?? req.userId} <span className="text-xs font-normal text-gray-400">· {req.cycleYear}년 핵심목표 가중치</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-gray-400 border-b">
              <th className="py-1.5 text-left font-medium">목표</th>
              <th className="py-1.5 w-20 text-right font-medium">변경 전</th>
              <th className="py-1.5 w-20 text-right font-medium">변경 후</th>
            </tr>
          </thead>
          <tbody>
            {keys.map(k => {
              const b = req.before?.[k] ?? 0;
              const a = req.after?.[k] ?? 0;
              const changed = b !== a;
              return (
                <tr key={k} className="border-b last:border-0">
                  <td className="py-1.5 text-gray-700">{req.titles?.[k] ?? k}</td>
                  <td className="py-1.5 text-right text-gray-400">{b}%</td>
                  <td className={cn('py-1.5 text-right font-medium', changed ? 'text-indigo-600' : 'text-gray-500')}>{a}%</td>
                </tr>
              );
            })}
            <tr className="font-semibold">
              <td className="py-1.5 text-gray-500 text-xs">합계</td>
              <td className="py-1.5 text-right text-gray-400">{keys.reduce((s, k) => s + (req.before?.[k] ?? 0), 0)}%</td>
              <td className="py-1.5 text-right text-indigo-600">{keys.reduce((s, k) => s + (req.after?.[k] ?? 0), 0)}%</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={onReject}>반려</Button>
        <Button size="sm" disabled={busy} onClick={onApprove}>{busy ? '처리 중…' : '승인'}</Button>
      </div>
    </div>
  );
}

// ── ApprovalRow ───────────────────────────────────────────────

interface ApprovalRowProps {
  goal: Goal;
  requester?: AppUser;
  requesterOrgName?: string;
  participants: GoalParticipant[];                // 참여 인원(수행자 먼저)
  participantsAfter: GoalParticipant[] | null;    // 수행자 변경 요청이면 승인 뒤의 참여 인원
  approvalRole: ApprovalRole;
  stepLabel?: string;            // 내가 처리할 단계 (예: '2차 승인 대기')
  awaitingTop: boolean;          // 상위임원의 최종 확인이 남았는지(상태 배지용)
  actionLoading: boolean;
  onPromotionApprove: (goal: Goal, promoteToTask: boolean) => void;
  isUpstream?: boolean;          // 차하위 승인권자가 처리하기 전 단계 — 비활성 표시
  pendingStageLabel?: string;    // 다음 처리 대기 단계 라벨 (예: '팀장', '본부장')
}

function ApprovalRow({ goal, requester, requesterOrgName, participants, participantsAfter, approvalRole, stepLabel, awaitingTop, actionLoading, onPromotionApprove, isUpstream, pendingStageLabel }: ApprovalRowProps) {
  // v0.76: 이관·공동 분류 우선
  let typeBadge: { label: string; cls: string } | null = null;
  if (goal.previousOwnerId) typeBadge = GOAL_TYPE_BADGE['TRANSFERRED'];
  else if ((goal.collaboratorIds?.length ?? 0) > 0) typeBadge = GOAL_TYPE_BADGE['COLLAB'];
  else if (goal.goalType === 'TASK') typeBadge = GOAL_TYPE_BADGE['TASK'];
  else if (goal.goalType === 'GENERAL' && goal.generalType === 'MAJOR') typeBadge = GOAL_TYPE_BADGE['GENERAL_MAJOR'];

  const isLead = approvalRole === 'TEAM_LEAD';

  // 팀장이 과제반영 요청된 주요업무를 볼 때 두 버튼 표시
  const showPromotionButtons =
    isLead &&
    goal.goalType === 'GENERAL' &&
    goal.generalType === 'MAJOR' &&
    goal.status === 'PENDING_APPROVAL' &&
    goal.requestPromotion === true;

  return (
    <div className="rounded-xl border bg-white p-4 hover:shadow-sm transition-shadow">
      <div className="flex items-center justify-between gap-3">
        <Link href={`/goals/${goal.id}?from=approvals`} className="flex-1 min-w-0">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              {typeBadge && (
                <span className={`shrink-0 text-xs font-medium rounded-full px-2 py-0.5 ${typeBadge.cls}`}>
                  {typeBadge.label}
                </span>
              )}
              <GoalStatusBadge goal={goal} awaitingTop={awaitingTop} />
              {stepLabel && (
                <span className="shrink-0 text-xs font-medium rounded-full px-2 py-0.5 bg-purple-50 text-purple-700">
                  {stepLabel}
                </span>
              )}
              <span className="font-medium text-gray-900 truncate">{goal.title}</span>
              {goal.requestPromotion && (
                <span className="shrink-0 text-xs font-medium rounded-full px-2 py-0.5 bg-amber-50 text-amber-700">
                  과제 반영 요청 중
                </span>
              )}
            </div>
            <div className="flex items-center gap-4 text-xs text-gray-400">
              <span className="flex items-center gap-1">
                <User className="h-3.5 w-3.5" />
                {requester?.name ?? '알 수 없음'}
                {requesterOrgName ? ` · ${requesterOrgName}` : ''}
                {requester?.position ? ` · ${requester.position}` : ''}
              </span>
              <span className="flex items-center gap-1">
                <Calendar className="h-3.5 w-3.5" />
                {format(goal.dueDate, 'MM/dd', { locale: ko })}까지
              </span>
              {goal.goalType === 'TASK' && <span>가중치 {goal.weight}%</span>}
            </div>
            {/* 참여 인원 — 누가 함께 맡는 업무인지 승인 전에 보이게 (2026-12-31) */}
            {(goal.collaboratorIds?.length ?? 0) === 0 ? (
              <p className="text-xs text-gray-400"><User className="mr-1 -mt-0.5 inline h-3.5 w-3.5" />단독 수행</p>
            ) : participants.length > 0 && (
              <p className="text-xs text-gray-700">
                <Users className="mr-1 -mt-0.5 inline h-3.5 w-3.5 text-purple-500" />
                <b className="font-semibold">참여 인원 {participants.length}명</b> {participantNames(participants)}
              </p>
            )}
            {participantsAfter && participantsAfter.length > 0 && (
              <p className="text-xs text-amber-700">
                <Users className="mr-1 -mt-0.5 inline h-3.5 w-3.5" />
                <b className="font-semibold">수행자 변경 요청 — 승인되면 {participantsAfter.length}명</b> {participantNames(participantsAfter, goal.pendingOwnerId)}
              </p>
            )}
          </div>
        </Link>
        <div className="shrink-0 flex items-center gap-2">
          {isUpstream ? (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-500"
              title="차하위 승인권자가 먼저 처리해야 합니다"
            >
              {pendingStageLabel ?? '하위 단계'} 검토 중
            </span>
          ) : showPromotionButtons ? (
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={actionLoading}
                onClick={() => onPromotionApprove(goal, false)}
                className="text-green-700 border-green-300 hover:bg-green-50">
                주요업무로 승인
              </Button>
              <Button size="sm" disabled={actionLoading}
                onClick={() => onPromotionApprove(goal, true)}
                className="bg-blue-600 hover:bg-blue-700">
                과제업무로 전환
              </Button>
            </div>
          ) : (
            <Link href={`/goals/${goal.id}?from=approvals`}>
              <span className="text-xs text-blue-600 font-medium">검토하기 →</span>
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}

/** 참여 인원 이름 — 목표의 팀이 아닌 사람은 조직 이름을, 새로 맡을 사람은 '새 수행자'를 붙인다 */
function participantNames(people: GoalParticipant[], newOwnerId?: string) {
  return people.map(p =>
    p.id === newOwnerId ? `${p.name}(새 수행자)` : p.orgName ? `${p.name}(${p.orgName})` : p.name).join(', ');
}

function SkeletonList() {
  return (
    <div className="space-y-2">
      {[1, 2].map(i => <div key={i} className="h-16 animate-pulse rounded-xl bg-gray-100" />)}
    </div>
  );
}
