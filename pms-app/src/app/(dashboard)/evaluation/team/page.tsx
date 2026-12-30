'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import {
  getGoalsByOrganization,
  getGoalsByOrganizations,
  fillSelfEvalGoalsOutsideScope,
  getSelfEvaluationsByUsers,
  getMentoringFormsByUsers,
  submitEvalOpinion,
  withdrawEvalOpinion,
  evalWriteMessage,
  getIndividualEvaluationsByOrg,
  getUsersByOrganization,
  getAllUsersWithRaw,
  getOrganizations,
  getWeeklyTasksByMembersAndYearAllOrgs,
  listInnovationActivities,
  getOrgEvaluations,
  getOrgEvalPublish,
  getAllOrgAnnualGoals,
  getAttendancesByYear,
  getAllDivisionGradeQuotas,
} from '@/lib/firestore';
import type { Organization, OrganizationEvaluation } from '@/types';
import { notifyEvalReviewer } from '@/lib/eval-notifications';
import { evalExclusionReason, evalExclusionText, isEvalExcluded } from '@/lib/eval-exclusion';
import { opinionAuthorHolds, type EvalPerson } from '@/lib/eval-write-authz';
import { approverTitle, isLeaderlessHome } from '@/lib/approval-filters';
import { compareUserByRoleHire } from '@/lib/user-sort';
import { getPmIds, getPerformerIds } from '@/lib/innovation';
import Header from '@/components/layout/Header';
import { useEvalPeriod, EvalPeriodNotice } from '@/components/evaluation/EvalPeriodGate';
import YearLockBanner from '@/components/layout/YearLockBanner';
import MentoringFormModal from '@/components/evaluation/MentoringFormModal';
import SelfEvalGoalList, { EVAL_RETURN_KEY } from '@/components/evaluation/SelfEvalGoalList';
import WeeklyTasksGrid from '@/components/evaluation/WeeklyTasksGrid';
import InnovationList from '@/components/evaluation/InnovationList';
import MemberInfoModal from '@/components/members/MemberInfoModal';
import AiEvalPanel from '@/components/evaluation/AiEvalPanel';
import MentoringPerfBody from '@/components/evaluation/MentoringPerfBody';
import AttendanceBody from '@/components/evaluation/AttendanceBody';
import SelfEvalBody, { computeSelfEvalTotal, reconcileSelfEval } from '@/components/evaluation/SelfEvalBody';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp, ChevronRight, CheckCircle2, AlertCircle } from 'lucide-react';
import { cn, shiftEnterSubmit } from '@/lib/utils';
import type {
  Goal, SelfEvaluation, IndividualEvaluation,
  EvaluationGrade, User, MentoringForm, WeeklyTask, InnovationActivity, AnnualGoal, Attendance,
  DivisionGradeQuota,
} from '@/types';

const GRADES: EvaluationGrade[] = ['A', 'B', 'C', 'D', 'E'];

/** 평가 권한 판정(lib/eval-write-authz.ts)에 넘기는 최소 사용자 정보 */
function toEvalPerson(u: User): EvalPerson {
  return { id: u.id, role: u.role, organizationId: u.organizationId ?? null, isActive: !!u.isActive };
}

const GRADE_COLOR: Record<EvaluationGrade, string> = {
  A: 'bg-blue-100 text-blue-700',
  B: 'bg-green-100 text-green-700',
  C: 'bg-gray-100 text-gray-700',
  D: 'bg-orange-100 text-orange-700',
  E: 'bg-red-100 text-red-600',
};

const GOAL_STATUS_LABEL: Record<string, { label: string; color: string }> = {
  DRAFT:            { label: '초안',       color: 'bg-gray-100 text-gray-500' },
  PENDING_APPROVAL: { label: '승인 요청',  color: 'bg-yellow-100 text-yellow-700' },
  LEAD_APPROVED:    { label: '1차 승인',   color: 'bg-blue-100 text-blue-600' },
  APPROVED:         { label: '승인됨',     color: 'bg-blue-100 text-blue-700' },
  REJECTED:         { label: '반려',       color: 'bg-red-100 text-red-600' },
  IN_PROGRESS:      { label: '진행 중',    color: 'bg-indigo-100 text-indigo-700' },
  COMPLETED:        { label: '완료',       color: 'bg-green-100 text-green-700' },
  PENDING_ABANDON:  { label: '포기 요청',  color: 'bg-orange-100 text-orange-600' },
  ABANDONED:        { label: '포기됨',     color: 'bg-gray-100 text-gray-400' },
};

function LoadingSpinner() {
  return (
    <div className="flex min-h-[200px] items-center justify-center">
      <div className="h-7 w-7 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
    </div>
  );
}

export default function EvaluationTeamPage() {
  const { userProfile, effectiveEvalRole, leadsEvalUnit } = useAuth();
  const router = useRouter();

  // 평가 단위(부문/지정 본부)의 리더(본부 임원)는 '본부 2차 의견' 단계를 생략하고
  // 평가등급확정 화면에서 직접 본부 확정한다 → 그쪽으로 이동.
  useEffect(() => {
    if (leadsEvalUnit) router.replace('/evaluation');
  }, [leadsEvalUnit, router]);

  if (!userProfile) return null;
  if (leadsEvalUnit) {
    return (
      <div className="flex flex-col h-full">
        <Header title="팀원 평가 의견 제출" />
        <div className="flex-1 flex items-center justify-center">
          <p className="text-gray-400 text-sm">평가등급확정 화면으로 이동 중…</p>
        </div>
      </div>
    );
  }

  // 팀장 또는 본부장(HQ leader) 또는 차순위 임원(EXEC_SUB) 진입 허용
  // 조직 체인 기반 effectiveEvalRole 로 판단 — role 필드는 보조 fallback.
  //  역할만 팀장이고 평가 권한이 없는 계정(유효 역할 MEMBER — 다른 사람이 책임자인 조직에 소속만 된 경우)은 들어오지 못한다
  //  (서버 lib/eval-write-authz.ts 와 같은 기준, 2026-12-29).
  const canEnter =
    effectiveEvalRole === 'TEAM_LEAD' ||
    effectiveEvalRole === 'HQ_HEAD' ||
    effectiveEvalRole === 'EXEC_SUB' ||
    (userProfile.role === 'TEAM_LEAD' && effectiveEvalRole !== 'MEMBER'); // legacy fallback
  if (!canEnter) {
    return (
      <div className="flex flex-col h-full">
        <Header title="팀원 평가 의견 제출" />
        <div className="flex-1 flex items-center justify-center">
          <p className="text-gray-400">접근 권한이 없습니다.</p>
        </div>
      </div>
    );
  }

  return <TeamLeadEvalView />;
}

function TeamLeadEvalView() {
  const { userProfile, effectiveEvalRole } = useAuth();
  const { activeYear: year, isYearLocked } = useActiveYear();
  const locked = isYearLocked(year);
  const { beforePeriod, startDate } = useEvalPeriod(); // 평가기간 전 — 의견 제출만 차단

  const [members, setMembers]             = useState<User[]>([]);
  const [goalsByMember, setGoalsByMember] = useState<Record<string, Goal[]>>({});
  const [scopeGoals, setScopeGoals] = useState<Goal[]>([]); // 스코프 전체 목표(팀장 가·감점 완료율 계산용)
  const [annualGoals, setAnnualGoals] = useState<AnnualGoal[]>([]); // 회사·조직 연간목표(B⑤ 정렬 가·감점)
  const [attByUser, setAttByUser] = useState<Record<string, Attendance>>({}); // 근태현황(당해년도)
  const [selfEvals, setSelfEvals]         = useState<Record<string, SelfEvaluation>>({});
  const [indivEvals, setIndivEvals]       = useState<Record<string, IndividualEvaluation>>({});
  const [mentoringForms, setMentoringForms] = useState<Record<string, MentoringForm>>({});
  const [weeklyTasksByMember, setWeeklyTasksByMember] = useState<Record<string, WeeklyTask[]>>({});
  const [innovationsByMember, setInnovationsByMember] = useState<Record<string, InnovationActivity[]>>({});
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [opinions, setOpinions]           = useState<Record<string, { grade: EvaluationGrade | ''; comment: string }>>({});
  const [loading, setLoading]             = useState(true);
  const [saving, setSaving]               = useState<string | null>(null);
  // 본부장 여부 (TEAM_LEAD role + HEADQUARTERS 리더 또는 소속) — load() 안에서 계산
  const [isHQHead, setIsHQHead] = useState(false);
  // 멤버별 팀장 의견 (본부장 화면에서 표시용)
  const [leadOpinionByMember, setLeadOpinionByMember] = useState<Record<string, { name: string; grade?: EvaluationGrade; comment?: string; at?: Date }>>({});
  // 알림 발송용 — 전체 조직/사용자 캐시
  const [allOrgsCache, setAllOrgsCache] = useState<Organization[]>([]);
  const [activeOrgTab, setActiveOrgTab] = useState<string>(''); // 팀별 탭 활성 orgId
  const [allUsersCache, setAllUsersCache] = useState<User[]>([]);
  // 추천 작성자의 자격 판정(서버와 같은 함수 — lib/eval-write-authz.ts)에 넘길 사용자 목록
  const evalPeople = useMemo<EvalPerson[]>(() => allUsersCache.map(toEvalPerson), [allUsersCache]);
  // 작성자 자격은 서버와 같은 자료로 본다 — 표시범위 잠금으로 가려진 계정까지 든 사용자 원본, 보관 조직까지 든 조직 전체.
  //  이 둘은 판정에만 쓰고 화면에는 내지 않는다(이름은 allUsersCache 에서만 찾는다).
  const [allUsersRawCache, setAllUsersRawCache] = useState<User[]>([]);
  const [allOrgsRawCache, setAllOrgsRawCache] = useState<Organization[]>([]);
  // 본인 소속 부문/공장의 조직평가 등급
  const [myDivision, setMyDivision] = useState<Organization | null>(null);
  const [myDivisionGrade, setMyDivisionGrade] = useState<EvaluationGrade | null>(null);
  // 본인 소속 평가단위의 등급 쿼터(CONFIRMED) — 평가 작성 시 참고용 배분표(§6-1: 확정 인원이 아닌 배분표만)
  const [myQuota, setMyQuota] = useState<DivisionGradeQuota | null>(null);

  function getDescendantIds(orgId: string, allOrgs: Organization[]): string[] {
    const ids: string[] = [orgId];
    for (const c of allOrgs.filter(o => o.parentId === orgId)) {
      ids.push(...getDescendantIds(c.id, allOrgs));
    }
    return ids;
  }

  async function load() {
    if (!userProfile) return;
    setLoading(true);
    try {
      const allOrgsRaw = await getOrganizations();
      const allOrgs = allOrgsRaw.filter(o => !o.archivedAt); // 보관 조직 제외 — 옛 조직이 스코프에 섞이는 문제 차단
      setAllOrgsCache(allOrgs);
      setAllOrgsRawCache(allOrgsRaw);
      // 본부장 판별: leaderId 가 본인이고 HEADQUARTERS 인 조직 또는 본인 소속이 HQ
      // (role 이 TEAM_LEAD 든 EXECUTIVE 든 HQ leader 이면 본부장으로 간주 — CLAUDE.md 차순위 임원 케이스)
      const myLedHQ = allOrgs.filter(o => o.leaderId === userProfile.id && o.type === 'HEADQUARTERS');
      const myOrg = allOrgs.find(o => o.id === userProfile.organizationId);
      // fallback: leader 미지정 환경에서 본인 소속이 HQ + 본인이 EXECUTIVE/TEAM_LEAD 면 본부장으로 간주
      //  — 그 본부의 책임자가 비어 있을 때만(책임자 미지정 보정). 다른 사람이 책임자인 본부에 소속만 된 경우는 아니다.
      const homeUnset = isLeaderlessHome(myOrg);
      const fallbackHQ = myLedHQ.length === 0
        && myOrg?.type === 'HEADQUARTERS' && homeUnset
        && (userProfile.role === 'EXECUTIVE' || userProfile.role === 'TEAM_LEAD')
          ? [myOrg]
          : [];
      const hqOrgs = [...myLedHQ, ...fallbackHQ];
      const detectedHQHead = hqOrgs.length > 0;
      setIsHQHead(detectedHQHead);

      // 본인 소속 조직평가 단위 찾기 — 가장 가까운 평가 단위(체크된 본부 우선, 없으면 부문/공장)
      // (§6-1 가시성 규칙: 본인 소속 평가 단위의 조직등급만 볼 수 있음)
      let curForDiv: Organization | undefined = myOrg;
      while (curForDiv && !((curForDiv.type === 'DIVISION' && curForDiv.isEvalUnit !== false) || curForDiv.isEvalUnit === true)) {
        curForDiv = curForDiv.parentId ? allOrgs.find(o => o.id === curForDiv!.parentId) : undefined;
      }
      const myDiv = (curForDiv && ((curForDiv.type === 'DIVISION' && curForDiv.isEvalUnit !== false) || curForDiv.isEvalUnit === true)) ? curForDiv : null;
      setMyDivision(myDiv);
      if (myDiv) {
        try {
          // §6-1: 조직평가등급은 HR마스터/CEO 의 '조직평가결과 공개' 이후에만 일반 사용자에게 노출
          const published = await getOrgEvalPublish(year);
          if (!published) {
            setMyDivisionGrade(null);
          } else {
            const orgEvals = await getOrgEvaluations(year);
            const myDivEval = orgEvals.find(e =>
              e.organizationId === myDiv.id && (e.cycleYear === undefined || e.cycleYear === year)
            );
            setMyDivisionGrade(myDivEval?.grade && myDivEval.status === 'APPROVED' ? myDivEval.grade : null);
          }
        } catch {
          setMyDivisionGrade(null);
        }
        // 평가단위 쿼터(배분표) — 평가 작성 편의용. 정보성 표시이므로 DRAFT(미확정)도 보여주되 상태를 함께 표기한다.
        // (확정 인원이 아닌 배분표 숫자만 → §6-1 무관)
        try {
          const quotas = await getAllDivisionGradeQuotas(year);
          setMyQuota(quotas.find(q => q.organizationId === myDiv.id) ?? null);
        } catch {
          setMyQuota(null);
        }
      }

      // scope orgIds 결정
      //  - EXEC_SUB (차순위 임원 — DIVISION 소속 비-leader EXECUTIVE): home DIVISION 의 산하 모두
      //  - 본부장 (HQ leader / HQ 소속 비-leader EXECUTIVE): HQ descendants
      //  - 일반 팀장: home + 본인이 leader 인 모든 팀
      let scopeOrgIds: string[];
      if (effectiveEvalRole === 'EXEC_SUB' && userProfile.organizationId) {
        // 차순위 임원 — 본인 소속 DIVISION 의 산하 모두 read 가능 (CLAUDE.md §2 케이스 B)
        const ledOrgs = allOrgs.filter(o => o.leaderId === userProfile.id);
        const ledIds = ledOrgs.flatMap(o => getDescendantIds(o.id, allOrgs));
        const homeIds = getDescendantIds(userProfile.organizationId, allOrgs);
        scopeOrgIds = Array.from(new Set([...homeIds, ...ledIds]));
      } else if (detectedHQHead) {
        scopeOrgIds = [...new Set(hqOrgs.flatMap(o => getDescendantIds(o.id, allOrgs)))];
      } else {
        // 다중 팀 겸직 지원 — 본인이 leaderId 인 모든 team descendants (+ 책임자가 비어 있는 home team)
        const ledTeams = allOrgs.filter(o => o.leaderId === userProfile.id);
        const ledIds = ledTeams.flatMap(o => getDescendantIds(o.id, allOrgs));
        scopeOrgIds = Array.from(new Set([...(homeUnset ? [userProfile.organizationId] : []), ...ledIds]));
      }

      // 사용자·목표·평가 fetch
      const [allUsers, allGoals, evalLists] = await Promise.all([
        getAllUsersWithRaw().then(({ users: us, raw }) => { setAllUsersCache(us); setAllUsersRawCache(raw); return us; }),
        scopeOrgIds.length > 1
          ? getGoalsByOrganizations(scopeOrgIds, year)
          : getGoalsByOrganization(scopeOrgIds[0] ?? userProfile.organizationId, year),
        Promise.all(scopeOrgIds.map(id => getIndividualEvaluationsByOrg(id, year))),
      ]);
      const evalList = evalLists.flat();
      const memberList = allUsers.filter(u => scopeOrgIds.includes(u.organizationId));
      // 일반 팀장: 본인 팀의 MEMBER 만
      // 본부장 / 차순위 임원: 산하의 MEMBER + TEAM_LEAD (본인 제외) — 다른 임원은 평가 대상 X
      // (CLAUDE.md §6-1: 임원 가시 범위 = 본인 + 책임조직의 본부장(TEAM_LEAD)·팀장·팀원)
      const isExecSub = effectiveEvalRole === 'EXEC_SUB';
      const active = memberList.filter(u => {
        if (!u.isActive) return false;
        if (u.id === userProfile.id) return false; // 본인 제외
        if (isExecSub || detectedHQHead) return u.role === 'MEMBER' || u.role === 'TEAM_LEAD';
        return u.role === 'MEMBER';
      });
      active.sort(compareUserByRoleHire); // 팀장 → 팀원, 동일 역할 입사일순
      setMembers(active);

      // 팀장 의견의 작성자 이름 매핑 (본부장 화면용)
      const usersById = Object.fromEntries(allUsers.map(u => [u.id, u]));
      const opByMember: typeof leadOpinionByMember = {};
      evalList.forEach(ie => {
        if (ie.leadSubmittedBy) {
          opByMember[ie.userId] = {
            name: usersById[ie.leadSubmittedBy]?.name ?? '팀장',
            grade: ie.leadGrade,
            comment: ie.leadComment,
            at: ie.leadSubmittedAt,
          };
        }
      });
      setLeadOpinionByMember(opByMember);

      const gMap: Record<string, Goal[]> = {};
      // owner + 공동수행자 모두에게 배정 — AI 요약·카드에 공동수행 업무 반영
      active.forEach(m => { gMap[m.id] = allGoals.filter(g => g.userId === m.id || (g.collaboratorIds ?? []).includes(m.id)); });
      setGoalsByMember(gMap);
      setScopeGoals(allGoals);
      getAllOrgAnnualGoals(year).then(setAnnualGoals).catch(() => setAnnualGoals([]));
      getAttendancesByYear(year).then(list => setAttByUser(Object.fromEntries(list.map(a => [a.userId, a])))).catch(() => setAttByUser({}));

      const [seList, mfList, weeklyTasks, innovations] = await Promise.all([
        getSelfEvaluationsByUsers(active.map(m => m.id), year),
        getMentoringFormsByUsers(active.map(m => m.id), year),
        // AI 성과요약이 타 팀 공동수행 주간항목까지 포함하도록 '전사 풀' 귀속 사용(챗봇과 동일 커버리지)
        getWeeklyTasksByMembersAndYearAllOrgs(active.map(m => ({ id: m.id, organizationId: m.organizationId })), year),
        listInnovationActivities(year),
      ]);

      // 혁신활동 — 멤버별 참여 매핑
      const innovMap: Record<string, InnovationActivity[]> = {};
      active.forEach(m => { innovMap[m.id] = []; });
      innovations.forEach(a => {
        const involved = new Set<string>([
          ...getPmIds(a),
          ...(a.memberIds ?? []),
          ...getPerformerIds(a),
          ...(a.instructorId ? [a.instructorId] : []),
        ]);
        involved.forEach(uid => { if (innovMap[uid]) innovMap[uid].push(a); });
      });
      setInnovationsByMember(innovMap);

      const seMap: Record<string, SelfEvaluation> = {};
      seList.forEach(se => { seMap[se.userId] = se; });
      // 평가 대상자가 다른 부문 산하 팀 명의로 등록한 목표(겸직 팀장 등)도 자기평가 표시·총점에 포함되게 보충
      fillSelfEvalGoalsOutsideScope(gMap, seList, year).then(m => { if (m !== gMap) setGoalsByMember(m); }).catch(() => {});
      setSelfEvals(seMap);

      const mfMap: Record<string, MentoringForm> = {};
      mfList.forEach(mf => { mfMap[mf.userId] = mf; });
      setMentoringForms(mfMap);

      const wtMap: Record<string, WeeklyTask[]> = {};
      active.forEach(m => { wtMap[m.id] = []; });
      weeklyTasks.forEach(wt => {
        if (!wtMap[wt.userId]) wtMap[wt.userId] = [];
        wtMap[wt.userId].push(wt);
      });
      setWeeklyTasksByMember(wtMap);

      const ieMap: Record<string, IndividualEvaluation> = {};
      evalList.forEach(ie => { ieMap[ie.userId] = ie; });
      setIndivEvals(ieMap);

      const opMap: Record<string, { grade: EvaluationGrade | ''; comment: string }> = {};
      active.forEach(m => {
        const ie = ieMap[m.id];
        // 본부장 + 팀원(MEMBER) → 2차 의견(hqGrade) / 본부장 + 팀장(TEAM_LEAD) → 1차 의견(leadGrade)
        // 일반 팀장 → 1차 의견(leadGrade)
        const useHq = detectedHQHead && m.role === 'MEMBER';
        opMap[m.id] = useHq
          ? { grade: ie?.hqGrade ?? '', comment: ie?.hqComment ?? '' }
          : { grade: ie?.leadGrade ?? '', comment: ie?.leadComment ?? '' };
      });
      setOpinions(opMap);
    } finally { setLoading(false); }
  }

  // 연도가 바뀌면(연도 전환) 다시 조회 — 화면은 이전 연도인데 제출은 새 연도로 들어가는 어긋남 방지
  useEffect(() => { load(); }, [userProfile, year]);

  // 목표 상세 → 뒤로 가기로 돌아왔을 때 — 해당 멤버 행 자동 펼침
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const raw = sessionStorage.getItem(EVAL_RETURN_KEY);
      if (!raw) return;
      const st = JSON.parse(raw) as { memberId?: string };
      if (st.memberId) setSelectedMemberId(st.memberId);
    } catch { /* 무시 */ }
  }, []);

  // 평가 대상자가 자기평가·육성면담서를 모두 제출해야 평가(의견·확정) 가능
  function isMemberReadyForEval(memberId: string): boolean {
    return selfEvals[memberId]?.status === 'SUBMITTED' && mentoringForms[memberId]?.status === 'SUBMITTED';
  }

  async function handleSubmitOpinion(memberId: string) {
    if (!userProfile) return;
    if (locked) { toast.error(`${year}년은 확정된 연도입니다. 평가 의견 제출/수정이 불가합니다.`); return; }
    // 평가 제외 대상(휴직자·하반기 입사자)에게는 등급 추천을 내지 않는다 — 서버도 같은 기준으로 거절한다
    const exclusion = evalExclusionReason(members.find(m => m.id === memberId), year);
    if (exclusion) { toast.error(`평가 제외 대상입니다. (${evalExclusionText(exclusion, year)})`); return; }
    if (!isMemberReadyForEval(memberId)) { toast.error('평가 대상자가 자기평가와 육성면담서를 모두 제출해야 의견을 제출할 수 있습니다.'); return; }
    const op = opinions[memberId];
    if (!op?.grade) { toast.error('등급 의견을 선택해주세요.'); return; }

    setSaving(memberId);
    try {
      const member = members.find(m => m.id === memberId);
      const existing = indivEvals[memberId];
      // 본부장이 평가 대상이 팀장(TEAM_LEAD) 인 경우 → 본부장이 1차 의견자 (leadGrade)
      // 본부장이 평가 대상이 팀원(MEMBER) 인 경우 → 본부장은 2차 (hqGrade), 팀장 의견 선행 필요
      // 저장은 서버가 수행한다(/api/evaluation/grade) — 권한·단계(상위 검토·확정 여부)를 서버가 다시 확인한다.
      let nextStage: 'HQ' | 'EXEC';
      let notifType: 'EVAL_HQ_REVIEWED' | 'EVAL_LEAD_REVIEWED';
      if (isHQHead && member?.role === 'MEMBER') {
        if (!existing?.leadSubmittedBy) {
          toast.error('팀장 의견 제출이 먼저 필요합니다.');
          return;
        }
        await submitEvalOpinion(memberId, year, { kind: 'HQ', grade: op.grade as EvaluationGrade, comment: op.comment });
        toast.success(`${member?.name ?? ''} ${userProfile.position || '본부장'} 2차 의견을 제출했습니다.`);
        nextStage = 'EXEC';
        notifType = 'EVAL_HQ_REVIEWED';
      } else {
        // (1) 일반 팀장의 팀원 평가 → 1차 의견(leadGrade)
        // (2) 본부장의 팀장 평가 → 1차 의견(leadGrade)
        await submitEvalOpinion(memberId, year, { kind: 'LEAD', grade: op.grade as EvaluationGrade, comment: op.comment });
        toast.success(`${member?.name ?? ''} 평가 의견을 제출했습니다.`);
        // 본부장이 팀장을 1차 평가 — 다음은 임원
        nextStage = isHQHead && member?.role === 'TEAM_LEAD' ? 'EXEC' : 'HQ';
        notifType = 'EVAL_LEAD_REVIEWED';
      }

      // 알림 — 다음 검토자에게
      try {
        if (member) {
          const res = await notifyEvalReviewer({
            subject: member,
            fromUserId: userProfile.id,
            fromUserName: userProfile.name,
            stage: nextStage,
            type: notifType,
            category: 'EVALUATION',
            title: `${member.name}님 평가 의견 검토 요청`,
            message: `${userProfile.name}님이 ${member.name}님의 평가 의견을 제출했습니다. 다음 단계 검토가 필요합니다.`,
            link: nextStage === 'EXEC' ? '/evaluation' : '/evaluation/team',
            allOrgs: allOrgsCache,
            allUsers: allUsersCache,
          });
          // HQ 가 체인에 없거나 본부장이 없으면 EXEC 폴백
          if (!res.notified && nextStage === 'HQ') {
            await notifyEvalReviewer({
              subject: member, fromUserId: userProfile.id, fromUserName: userProfile.name,
              stage: 'EXEC',
              type: notifType,
              category: 'EVALUATION',
              title: `${member.name}님 평가 의견 검토 요청`,
              message: `${userProfile.name}님이 ${member.name}님의 평가 의견을 제출했습니다.`,
              link: '/evaluation',
              allOrgs: allOrgsCache,
              allUsers: allUsersCache,
            });
          }
        }
      } catch (err) {
        console.error('[평가 알림] 실패:', err);
      }

      await load();
    } catch (err) {
      console.error('[의견 제출] 실패:', err);
      toast.error(evalWriteMessage(err, '의견 제출에 실패했습니다.'));
      // 다른 사람이 먼저 단계를 진행해 거절된 경우 화면을 최신 상태로 맞춘다
      load().catch(() => {});
    } finally { setSaving(null); }
  }

  // opts.releaseGrade — 선택된(제출해 둔) 등급 버튼을 한 번 더 눌러 해제할 때(2026-12-24, 임원 화면의 배정 해제와 같은 동작).
  //  서버 처리는 '추천 회수'와 똑같다(등급·의견 기록이 지워지고 이전 단계로 돌아간다). 다만 방금까지 적혀 있던 의견은
  //  입력란에 남겨, 다른 등급을 골라 바로 다시 제출할 수 있게 한다(입력란에만 남는다 — 다시 제출해야 저장된다).
  async function handleWithdrawOpinion(memberId: string, opts?: { releaseGrade?: EvaluationGrade }) {
    if (!userProfile) return;
    if (locked) { toast.error(`${year}년은 확정된 연도입니다. 회수가 불가합니다.`); return; }
    const ie = indivEvals[memberId];
    if (!ie) return;
    const member = members.find(m => m.id === memberId);
    const isHQ2nd = isHQHead && member?.role === 'MEMBER';

    const myTitle = userProfile.position || '본부장';
    const releasing = opts?.releaseGrade;
    const keptComment = releasing ? (opinions[memberId]?.comment ?? '') : '';
    if (!confirm(
      releasing
        ? `${member?.name ?? ''}님의 ${releasing}등급 추천을 해제할까요?\n\n`
          + (isHQ2nd
            ? `제출한 ${myTitle} 2차 추천이 회수되며, 다시 선택해 제출할 수 있습니다.`
            : '제출한 추천이 회수되며, 평가 대상자가 자기평가를 다시 회수·수정할 수 있는 상태로 돌아갑니다.')
          + '\n작성한 의견은 입력란에 남습니다. (다시 제출해야 저장됩니다)'
        : isHQ2nd
          ? `${myTitle} 2차 의견을 회수합니다. 회수 후 다시 수정·제출이 가능합니다. 계속하시겠습니까?`
          : '평가 의견을 회수합니다. 회수 시 평가 대상자가 자기평가를 다시 회수·수정할 수 있는 상태로 돌아갑니다. 계속하시겠습니까?',
    )) return;

    setSaving(memberId);
    try {
      if (isHQ2nd) {
        await withdrawEvalOpinion(memberId, year, 'HQ');
        toast.success(releasing ? `${member?.name ?? ''} 등급 추천을 해제했습니다.` : `${myTitle} 2차 의견을 회수했습니다.`);
      } else {
        await withdrawEvalOpinion(memberId, year, 'LEAD');
        toast.success(releasing ? `${member?.name ?? ''} 등급 추천을 해제했습니다.` : '평가 의견을 회수했습니다.');
      }
      await load();
      // 등급 버튼으로 해제한 경우 — 적혀 있던 의견을 입력란에 되살린다(서버에는 없다)
      if (releasing && keptComment) {
        setOpinions(p => ({ ...p, [memberId]: { grade: '', comment: keptComment } }));
      }
    } catch (err) {
      console.error('[의견 회수] 실패:', err);
      toast.error(evalWriteMessage(err, '회수에 실패했습니다.'));
      load().catch(() => {});
    } finally { setSaving(null); }
  }

  const goalCountSummary = (goals: Goal[]) => {
    // 인사평가 대상 목표만 카운트 (반려·미확정 포기·제안 단계 제외)
    const visible = goals.filter(g => (
      g.status === 'APPROVED' ||
      g.status === 'IN_PROGRESS' ||
      g.status === 'COMPLETED' ||
      g.status === 'PENDING_ABANDON' ||
      (g.status === 'ABANDONED' && !!g.approvedBy && !g.autoAbandonedByOrgChange)
    ));
    return {
      total: visible.length,
      completed: visible.filter(g => g.status === 'COMPLETED').length,
      abandoned: visible.filter(g => g.status === 'ABANDONED').length, // 포기 확정만
      inProgress: visible.filter(g => g.status === 'IN_PROGRESS' || g.status === 'APPROVED').length,
    };
  };

  return (
    <div className="flex flex-col h-full">
      <Header title={isHQHead ? `${userProfile?.position || '본부장'} 2차 평가 의견` : '팀원 평가 의견 제출'} />
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        <YearLockBanner />
      {beforePeriod && <div className="px-6 pt-4"><EvalPeriodNotice startDate={startDate} /></div>}
        <p className="text-sm text-gray-500">
          {isHQHead
            ? `산하 팀원의 자기평가와 팀장 의견을 검토한 후 ${userProfile?.position || '본부장'} 2차 의견을 작성하세요. (팀장 의견 제출 후에만 입력 가능)`
            : '팀원의 업무 성과와 자기평가를 검토한 후 등급 의견과 이유를 작성하고 제출하세요.'}
        </p>

        {/* 본인 소속 부문/공장의 조직평가 등급 — 확정된 경우만 (§6-1 가시성 규칙) */}
        {myDivision && myDivisionGrade && (
          <div className="rounded-xl border bg-white px-5 py-3 flex items-center gap-4">
            <span className="text-sm font-semibold text-gray-700">{myDivision.name} 조직평가</span>
            <span className={cn(
              'inline-block rounded-full px-3 py-0.5 text-sm font-bold',
              GRADE_COLOR[myDivisionGrade]
            )}>
              {myDivisionGrade}
            </span>
            <span className="text-xs text-gray-400 ml-auto">{year}년 확정</span>
          </div>
        )}

        {/* 조직 등급 쿼터 배분표 — 평가 작성 시 참고용. (§6-1: 확정 인원이 아닌 배분표만 노출)
            팀장: 배분 숫자만 / 단순임원(차순위 임원·본부장): 본인 의견 기준 잔여·대상자도 표시 */}
        {myQuota && (() => {
          const showCounts = effectiveEvalRole === 'EXEC_SUB' || effectiveEvalRole === 'HQ_HEAD' || isHQHead;
          return (
            <div className="rounded-xl border bg-white px-5 py-4 space-y-2">
              <p className="text-xs font-semibold text-gray-500">
                {myDivision?.name} 등급 쿼터 (조직 {myQuota.orgGrade}등급 · 총 {myQuota.totalMembers}명)
                {myQuota.status === 'DRAFT' && (
                  <span className="ml-2 rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-700">미확정</span>
                )}
                <span className="ml-2 font-normal text-gray-400">
                  {showCounts ? '— 내 의견 기준 잔여 표시' : '— 참고용 배분표'}
                </span>
              </p>
              <div className="flex gap-3 flex-wrap">
                {GRADES.map(g => {
                  const quota = (myQuota[`quota${g}` as keyof DivisionGradeQuota] as number) ?? 0;
                  // 평가 제외 대상(휴직자 등)에게 남아 있는 추천은 잔여 계산에 넣지 않는다
                  const assignees = showCounts ? members.filter(m => opinions[m.id]?.grade === g && !isEvalExcluded(m, year)) : [];
                  const remaining = quota - assignees.length;
                  return (
                    <div key={g} className={cn(
                      'rounded-lg border px-4 py-2.5 text-center min-w-[80px]',
                      showCounts && remaining < 0 ? 'border-red-200 bg-red-50' : 'border-gray-200',
                    )}>
                      <span className={cn('inline-block rounded-full px-2 py-0.5 text-xs font-bold mb-1', GRADE_COLOR[g])}>{g}</span>
                      <p className="text-lg font-bold text-gray-900">{quota}<span className="text-xs font-normal text-gray-400">명</span></p>
                      {showCounts && (
                        <p className="text-xs text-gray-400">잔여 <span className={remaining < 0 ? 'text-red-500 font-medium' : 'text-gray-600'}>{remaining}</span></p>
                      )}
                      {showCounts && assignees.length > 0 && (
                        <div className="mt-1.5 pt-1.5 border-t border-gray-100 space-y-0.5">
                          {assignees.map(m => (
                            <p key={m.id} className="text-[11px] font-medium text-gray-600 leading-tight truncate max-w-[120px]" title={m.name}>{m.name}</p>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {loading ? <LoadingSpinner /> : members.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center text-gray-400">소속 팀원이 없습니다.</div>
        ) : (() => {
          // 팀별 탭 분류 (F1) — 멤버를 organizationId 기준으로 분할, displayOrder 정렬
          const membersByOrg: Record<string, User[]> = {};
          for (const m of members) {
            (membersByOrg[m.organizationId] ??= []).push(m);
          }
          const orgTabs = allOrgsCache
            .filter(o => membersByOrg[o.id]?.length > 0)
            .slice()
            .sort((a, b) => {
              const ao = a.displayOrder ?? 999;
              const bo = b.displayOrder ?? 999;
              if (ao !== bo) return ao - bo;
              return a.name.localeCompare(b.name, 'ko');
            });
          if (!activeOrgTab && orgTabs.length > 0) setActiveOrgTab(orgTabs[0].id);
          if (activeOrgTab && orgTabs.length > 0 && !orgTabs.some(o => o.id === activeOrgTab)) setActiveOrgTab(orgTabs[0].id);
          // 탭별 진척도
          function tabProgress(orgId: string) {
            // 평가 제외 대상(휴직자·하반기 입사자)은 의견을 낼 대상이 아니므로 진척도에서 뺀다
            const list = (membersByOrg[orgId] ?? []).filter(m => !isEvalExcluded(m, year));
            let done = 0;
            for (const m of list) {
              const ie = indivEvals[m.id];
              const useHq = isHQHead && m.role === 'MEMBER';
              const isDone = useHq
                ? ['HQ_REVIEWED', 'EXEC_CONFIRMED', 'PUBLISHED'].includes(ie?.status ?? '')
                : ['LEAD_REVIEWED', 'HQ_REVIEWED', 'EXEC_CONFIRMED', 'PUBLISHED'].includes(ie?.status ?? '');
              if (isDone) done++;
            }
            return { done, total: list.length };
          }
          const activeMembers = membersByOrg[activeOrgTab] ?? [];
          return (
          <>
            {/* AI 성과 요약 · 참고 순위 — 평가권자 스코프 전체 일괄 (팀 탭 무관) */}
            {userProfile && (
              <AiEvalPanel
                members={members}
                goalsByMember={goalsByMember}
                weeklyTasksByMember={weeklyTasksByMember}
                selfEvals={selfEvals}
                mentoringForms={mentoringForms}
                indivEvals={indivEvals}
                actor={{ id: userProfile.id, name: userProfile.name }}
                scopeLabel={isHQHead ? '본부 산하' : '팀원'}
                allOrgs={allOrgsCache}
                allScopeGoals={scopeGoals}
                annualGoals={annualGoals}
              />
            )}
            {/* 팀 탭 바 */}
            <div className="flex gap-1 border-b bg-white px-1 pt-1 shrink-0 overflow-x-auto">
              {orgTabs.map(o => {
                const { done, total } = tabProgress(o.id);
                const isActive = activeOrgTab === o.id;
                const allDone = total > 0 && done === total;
                return (
                  <button
                    key={o.id}
                    onClick={() => setActiveOrgTab(o.id)}
                    className={cn(
                      'px-4 py-2 text-sm font-medium rounded-t border-b-2 -mb-px transition-colors whitespace-nowrap',
                      isActive ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700',
                    )}
                  >
                    {o.name}
                    <span className={cn(
                      'ml-1.5 text-xs',
                      allDone ? 'text-green-600' : isActive ? 'text-blue-500' : 'text-gray-400',
                    )}>
                      {done}/{total}
                    </span>
                  </button>
                );
              })}
            </div>
            {(() => {
            const selected = activeMembers.find(m => m.id === selectedMemberId) ?? null;
            return (
            <div className="space-y-4">
              {/* 팀장·팀원 병렬 카드 (이전 의견 미표시) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {activeMembers.map(member => {
                  const se = selfEvals[member.id];
                  const goals = goalsByMember[member.id] ?? [];
                  const summary = goalCountSummary(goals);
                  const isLead = member.role === 'TEAM_LEAD';
                  const isSel = selectedMemberId === member.id;
                  const submitted = se?.status === 'SUBMITTED'; // 자기평가 '제출(SUBMITTED)'만 인정 — 임시저장·육성면담서 존재는 미제출
                  const myDone = isHQHead && member.role === 'MEMBER'
                    ? !!indivEvals[member.id]?.hqReviewedBy
                    : !!indivEvals[member.id]?.leadSubmittedBy;
                  return (
                    <button key={member.id}
                      onClick={() => setSelectedMemberId(isSel ? null : member.id)}
                      className={cn('text-left rounded-xl border bg-white p-4 transition-all hover:shadow-sm',
                        isSel ? 'border-indigo-400 ring-1 ring-indigo-200' : isLead ? 'border-amber-200' : 'border-gray-200')}>
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-gray-900 truncate">
                          {member.name}
                          <span className="ml-1 text-xs font-normal text-gray-400">{isLead ? '팀장' : '팀원'}{member.position ? ` · ${member.position}` : ''}</span>
                        </p>
                        {myDone && <span className="text-[11px] rounded-full bg-green-100 text-green-700 px-2 py-0.5 shrink-0">의견 제출</span>}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-gray-500">
                        <span>완료 <b className="text-green-600">{summary.completed}</b></span>
                        <span>진행 {summary.inProgress}</span>
                        {(() => {
                          // 평가 제외 대상(휴직자·하반기 입사자) — 미제출 대신 제외 표시
                          const ex = evalExclusionReason(member, year);
                          if (ex) return <span className="rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-500">{ex === 'LEAVE' ? '휴직 · 평가 제외' : '평가 제외'}</span>;
                          return submitted
                            ? <span className="text-blue-600">· 자기평가 제출</span>
                            : <span className="text-gray-300">· 미제출</span>;
                        })()}
                      </div>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        {(() => { const t = computeSelfEvalTotal(reconcileSelfEval(se, goalsByMember[member.id])); return t != null && (
                          <span className="text-[11px] rounded-full px-2 py-0.5 bg-indigo-50 text-indigo-700 font-semibold">자기평가 {t}점{!submitted && ' (작성중)'}</span>
                        ); })()}
                        {/* 본부장 2차 평가 시 — 팀장 1차 등급의견 표시 */}
                        {isHQHead && member.role === 'MEMBER' && indivEvals[member.id]?.leadGrade && (
                          <span className={`text-[11px] rounded-full px-2 py-0.5 ${GRADE_COLOR[indivEvals[member.id]!.leadGrade!]}`}>팀장 {indivEvals[member.id]!.leadGrade}</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* 선택 멤버 상세 — 등급 의견 제출 + 육성면담 및 업무실적 */}
              {selected && (() => {
            const member = selected;
            const ie = indivEvals[member.id];
            const se = selfEvals[member.id];
            const weeklyTasks = weeklyTasksByMember[member.id] ?? [];
            // 본부장이 팀원 평가 시 → 2차 의견(HQ_REVIEWED) / 팀장 평가 시 → 1차 의견(LEAD_REVIEWED)
            const isHQ2ndOpinion = isHQHead && member.role === 'MEMBER';   // 본부장 2차 의견 케이스
            const isHQ1stOpinion = isHQHead && member.role === 'TEAM_LEAD'; // 본부장 1차 의견 케이스 (팀장 평가)
            const isReviewed = isHQ2ndOpinion
              ? ['EXEC_CONFIRMED', 'PUBLISHED'].includes(ie?.status ?? '')
              : isHQ1stOpinion
                ? ['EXEC_CONFIRMED', 'PUBLISHED'].includes(ie?.status ?? '')
                : ['HQ_REVIEWED', 'EXEC_CONFIRMED', 'PUBLISHED'].includes(ie?.status ?? '');
            const alreadySubmittedByMe = isHQ2ndOpinion ? !!ie?.hqReviewedBy : !!ie?.leadSubmittedBy;
            // 내가 제출해 둔 추천 등급(없으면 '') — 등급 버튼을 다시 눌러 해제할 때 기준
            const mySubmittedGrade: EvaluationGrade | '' = alreadySubmittedByMe ? ((isHQ2ndOpinion ? ie?.hqGrade : ie?.leadGrade) ?? '') : '';
            // 추천은 쓴 사람의 것(2026-12-30) — 이 칸을 다른 평가자가 써 두었고 그 사람이 지금도 이 대상자의 같은 칸을 쓸 수 있으면
            //  수정·회수할 수 없다. 쓴 사람이 자리를 옮기거나 비활성화되어 더는 쓸 수 없으면 이어서 수정·회수할 수 있다.
            //  (서버 /api/evaluation/grade 가 같은 함수로 다시 확인한다 — lib/eval-write-authz.ts opinionAuthorHolds)
            const opinionAuthorId = isHQ2ndOpinion ? ie?.hqReviewedBy : ie?.leadSubmittedBy;
            const writtenByOther = !!opinionAuthorId && opinionAuthorId !== userProfile?.id;
            // 이름은 화면용 목록에서만 찾는다 — 표시범위 잠금으로 가려진 계정·삭제된 계정은 '다른 평가자'(서버의 거절 문구도 같다)
            const opinionAuthorName = (writtenByOther ? allUsersCache.find(u => u.id === opinionAuthorId)?.name : '') || '다른 평가자';
            const opinionAuthor = writtenByOther ? allUsersRawCache.find(u => u.id === opinionAuthorId) : undefined;
            const lockedByAuthor = writtenByOther && opinionAuthorHolds(
              opinionAuthor && opinionAuthor.isActive !== false ? toEvalPerson(opinionAuthor) : null,
              toEvalPerson(member), isHQ2ndOpinion ? 'HQ' : 'LEAD', allOrgsRawCache, evalPeople,
            );
            const canHQInput = isHQ2ndOpinion ? !!ie?.leadSubmittedBy : true;
            const op = opinions[member.id] ?? { grade: '', comment: '' };
            const leadOp = leadOpinionByMember[member.id];
            // 평가 대상자가 자기평가·육성면담서를 모두 제출해야 의견 제출 가능
            //  평가 제외 대상(휴직자·하반기 입사자)은 제출 여부와 무관하게 입력하지 않는다
            const exclusion = evalExclusionReason(member, year);
            const ready = !exclusion && isMemberReadyForEval(member.id);
            const notReadyTitle = exclusion
              ? `평가 제외 대상입니다. (${evalExclusionText(exclusion, year)})`
              : !ready ? '평가 대상자가 자기평가·육성면담서를 모두 제출해야 의견을 제출할 수 있습니다.' : undefined;
            return (
              <div className="rounded-xl border bg-white p-5 space-y-5">
                <div className="flex items-center gap-2 border-b pb-3">
                  <MemberInfoModal userId={member.id} userName={member.name} targetRole={member.role} />
                  <span className="text-xs text-gray-400">{member.role === 'TEAM_LEAD' ? '팀장' : '팀원'}{member.position ? ` · ${member.position}` : ''}</span>
                  {se?.status === 'SUBMITTED'
                    ? <span className="ml-auto flex items-center gap-1 text-xs text-blue-600"><CheckCircle2 className="h-3 w-3" /> 자기평가 제출</span>
                    : <span className="ml-auto text-xs text-gray-400">자기평가 미제출</span>}
                </div>

                {/* 본부장 2차 평가 시 — 팀장 1차 의견 (읽기 전용) */}
                {isHQ2ndOpinion && (
                  <div className="rounded-lg border border-gray-200 bg-gray-50 p-4 space-y-2">
                    <p className="text-sm font-bold text-gray-800">{approverTitle(ie?.leadSubmittedBy, allUsersCache, '팀장')} 의견 (1차)</p>
                    {leadOp ? (
                      <>
                        <div className="flex items-center gap-2">
                          {leadOp.grade && <span className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${GRADE_COLOR[leadOp.grade]}`}>{leadOp.grade}등급</span>}
                          <span className="text-xs text-gray-500">{leadOp.name}</span>
                          {leadOp.at && <span className="text-xs text-gray-400">{leadOp.at.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' })}</span>}
                        </div>
                        {leadOp.comment && <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{leadOp.comment}</p>}
                      </>
                    ) : <p className="text-xs text-gray-400 italic">팀장 의견이 아직 제출되지 않았습니다.</p>}
                  </div>
                )}

                {/* 등급 의견 입력 */}
                {canHQInput ? (
                  <div className={`rounded-lg border p-4 space-y-3 ${isHQHead ? 'border-indigo-100 bg-indigo-50' : 'border-blue-100 bg-blue-50'}`}>
                    <p className={`text-sm font-bold ${isHQHead ? 'text-indigo-700' : 'text-blue-700'}`}>
                      {(() => {
                        const myTitle = userProfile?.position || (isHQHead ? '본부장' : '팀장');
                        // 표기 변경(2026-12-24 요청): '등급 의견' → '등급 추천', 버튼은 '제출'·'추천 수정'·'추천 회수'
                        if (isHQ2ndOpinion) return `${myTitle} 2차 등급 추천`;
                        if (isHQ1stOpinion) return `${myTitle} 1차 등급 추천 (팀장 평가)`;
                        return `${myTitle} 등급 추천`;
                      })()}
                    </p>
                    {exclusion && (
                      <div className="rounded-lg bg-gray-50 border border-gray-200 px-3 py-2 text-xs text-gray-600">
                        <b>평가 제외 대상</b>입니다. ({evalExclusionText(exclusion, year)} — 등급 추천·배정 대상에 포함되지 않습니다.)
                      </div>
                    )}
                    {!exclusion && !ready && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-700">
                        평가 대상자가 <b>자기평가·육성면담서</b>를 모두 제출해야 의견을 제출할 수 있습니다.
                        (자기평가 {selfEvals[member.id]?.status === 'SUBMITTED' ? '제출✓' : '미제출'} · 육성면담서 {mentoringForms[member.id]?.status === 'SUBMITTED' ? '제출✓' : '미제출'})
                      </div>
                    )}
                    {writtenByOther && !isReviewed && (
                      <div className={`rounded-lg border px-3 py-2 text-xs ${lockedByAuthor ? 'bg-amber-50 border-amber-200 text-amber-700' : 'bg-gray-50 border-gray-200 text-gray-600'}`}>
                        <b>{opinionAuthorName}</b>님이 작성한 추천입니다.{' '}
                        {lockedByAuthor
                          ? '작성한 사람만 수정·회수할 수 있습니다.'
                          : '작성자가 지금은 이 추천을 쓸 자격이 없어, 이어서 수정·회수할 수 있습니다.'}
                      </div>
                    )}
                    <div>
                      <p className="text-xs text-gray-500 mb-2">
                        등급 선택
                        {!isReviewed && !locked && ready && !lockedByAuthor && <span className="ml-1.5 text-[11px] font-normal text-gray-400">— 선택한 등급을 한 번 더 누르면 해제됩니다</span>}
                      </p>
                      <div className="flex gap-2">
                        {GRADES.map(g => (
                          <button key={g} disabled={isReviewed || saving === member.id || locked || !ready || lockedByAuthor}
                            title={op.grade === g ? '한 번 더 누르면 해제' : undefined}
                            onClick={() => {
                              if (op.grade === g) {
                                // 선택된 등급을 다시 누르면 해제(2026-12-24) — 제출해 둔 추천이면 회수하고(확인 창),
                                //  아직 제출하지 않은 선택이면 제출해 둔 등급(없으면 미선택)으로 되돌린다.
                                if (mySubmittedGrade === g) { handleWithdrawOpinion(member.id, { releaseGrade: g }); return; }
                                setOpinions(p => ({ ...p, [member.id]: { ...p[member.id], grade: mySubmittedGrade } }));
                                return;
                              }
                              setOpinions(p => ({ ...p, [member.id]: { ...p[member.id], grade: g } }));
                            }}
                            className={`w-10 h-10 rounded-lg text-sm font-bold border-2 transition-all ${op.grade === g ? `${GRADE_COLOR[g]} border-current` : 'bg-white border-gray-200 text-gray-400 hover:border-gray-400'} disabled:opacity-50 disabled:cursor-not-allowed`}>
                            {g}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="text-xs text-gray-500 mb-1.5">의견 <span className="text-[11px] font-normal text-gray-400">— 육성면담서와 인사평가 등급에 대한 종합의견을 작성하십시오 (필수)</span></p>
                      <textarea value={op.comment}
                        onChange={e => setOpinions(p => ({ ...p, [member.id]: { ...p[member.id], comment: e.target.value } }))}
                        onKeyDown={shiftEnterSubmit(() => handleSubmitOpinion(member.id), !isReviewed && saving !== member.id && !!op.grade && !locked && !beforePeriod && ready && !lockedByAuthor)}
                        disabled={isReviewed || saving === member.id || locked || !ready || lockedByAuthor} rows={2} placeholder="등급 의견의 이유를 작성해주세요 (Shift+Enter 제출)"
                        className="w-full resize-none rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm placeholder:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:bg-gray-50" />
                    </div>
                    <div className="flex justify-end items-center gap-2 flex-wrap">
                      {isReviewed ? (
                        <span className="text-xs text-green-600 font-medium">제출 완료 (상위 검토 진행됨)</span>
                      ) : lockedByAuthor ? (
                        <span className="text-xs text-gray-500 font-medium">제출됨 · {opinionAuthorName}님 작성</span>
                      ) : alreadySubmittedByMe ? (
                        <>
                          <span className="text-xs text-blue-600 mr-auto">제출됨 · 상위 확정 전</span>
                          <Button variant="outline" size="sm" disabled={saving === member.id} onClick={() => handleWithdrawOpinion(member.id)}>추천 회수</Button>
                          <Button size="sm" disabled={saving === member.id || !op.grade || locked || beforePeriod || !ready} title={notReadyTitle ?? (beforePeriod ? '평가기간에만 제출할 수 있습니다.' : undefined)} onClick={() => handleSubmitOpinion(member.id)}>{saving === member.id ? '저장 중...' : '추천 수정'}</Button>
                        </>
                      ) : (
                        <Button size="sm" disabled={saving === member.id || !op.grade || locked || beforePeriod || !ready} title={notReadyTitle ?? (beforePeriod ? '평가기간에만 제출할 수 있습니다.' : undefined)} onClick={() => handleSubmitOpinion(member.id)}>{saving === member.id ? '제출 중...' : '제출'}</Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-dashed border-gray-200 bg-gray-50 p-4 text-center">
                    <p className="text-xs text-gray-400">팀장 의견 제출 후에 {userProfile?.position || '본부장'} 2차 의견을 입력할 수 있습니다.</p>
                  </div>
                )}

                {/* 자기평가 (핵심목표 가중치·점수 / 일반업무 / 혁신) */}
                <div>
                  <p className="text-sm font-bold text-gray-800 mb-2">
                    자기평가
                    {(() => { const t = computeSelfEvalTotal(reconcileSelfEval(selfEvals[member.id], goalsByMember[member.id])); return t != null && (
                      <span className="ml-1.5 text-indigo-600">(자기평가 점수 {t}점{selfEvals[member.id]?.status !== 'SUBMITTED' && ' · 작성중'})</span>
                    ); })()}
                  </p>
                  {(() => {
                    const cg = (goalsByMember[member.id] ?? []).filter(g =>
                      g.status === 'APPROVED' || g.status === 'IN_PROGRESS' || g.status === 'COMPLETED' ||
                      g.status === 'PENDING_ABANDON' || (g.status === 'ABANDONED' && !!g.approvedBy && !g.autoAbandonedByOrgChange));
                    const completed = cg.filter(g => g.status === 'COMPLETED').length;
                    // (B) 미제출(작성중) 자기평가도 검토용으로 표시. goalEvals는 현재 완료된 핵심목표만 반영(정합화).
                    return (
                      <SelfEvalBody form={reconcileSelfEval(selfEvals[member.id], goalsByMember[member.id])}
                        abandonedGoals={cg.filter(g => g.status === 'ABANDONED').map(g => ({ goalId: g.id, goalTitle: g.title }))}
                        goalSummary={{ total: cg.length, completed, notCompleted: cg.length - completed }} />
                    );
                  })()}
                </div>

                {/* 육성면담서 (직무·경력·요청·종합의견) */}
                <div>
                  <p className="text-sm font-bold text-gray-800 mb-2">육성면담서</p>
                  <MentoringPerfBody form={mentoringForms[member.id]?.status === 'SUBMITTED' ? mentoringForms[member.id] : null} />
                </div>

                {/* 근태현황 (당해년도) */}
                <AttendanceBody year={year} attendance={attByUser[member.id] ?? null} />
              </div>
            );
              })()}
            </div>
          );
          })()}
          </>
          );
        })()}
      </div>
    </div>
  );
}
