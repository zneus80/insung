'use client';

import { isMajorGeneralFor, listMajorGeneral, toggleStarredBy } from '@/lib/major-general';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import {
  getGoalsByUser, getWeeklyTasksByMembersAndYear, listInnovationActivitiesByUser,
  getSelfEvaluation, upsertSelfEvaluation, markSelfEvalSubmitted,
  getOrganizations, getAllUsers, setWeeklyItemImportant, setWeeklyItemLeadStar, getScopeTeamWeeklyTasksByYear,
  requestSelfEvalEdit, withdrawSelfEvalEditRequest, getHrAdmins, createNotification,
} from '@/lib/firestore';
import { notifyEvalReviewer } from '@/lib/eval-notifications';
import { getPerformerIds } from '@/lib/innovation';
import { normalizeWeights } from '@/lib/goal-weight';
import { isUnder6mAtYearEnd } from '@/lib/tenure';
import { shiftEnterSubmit, cn } from '@/lib/utils';
import { useEscToClose } from '@/hooks/useEscToClose';
import Header from '@/components/layout/Header';
import SimpleEvalGate from '@/components/simple-eval/SimpleEvalGate';
import { useEvalPeriod, EvalPeriodNotice } from '@/components/evaluation/EvalPeriodGate';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { toast } from 'sonner';
import { Target, Star, Lightbulb, CheckCircle2, Lock, Pencil, XCircle, AlertCircle, Search, X } from 'lucide-react';
import type { Goal, InnovationActivityType, WeeklyTask } from '@/types';

type Starred = { id: string; title: string };
type Innov = { id: string; name: string; type: InnovationActivityType; instructed?: boolean };
const MAX_STARS = 5; // 주요 일반업무 별표 — 1인당 연간 5개

// 본인의 주요 일반업무 목록 — 본인 작성분 별표 + (팀장) 다른 사람 업무를 본인 주요 업무로 지정한 것
function computeStarred(mineDocs: WeeklyTask[], scopeDocs: WeeklyTask[], uid: string): Starred[] {
  return listMajorGeneral([...mineDocs, ...scopeDocs], uid);
}
// 팝업 표시용 — 주차별 팀 전체 일반업무(별표 대상 후보) 묶음, 최근 주차부터 역순
// important: '내 주요 일반업무'로 지정돼 있는가 — 본인 작성분은 별표, 다른 사람 작성분은 내가(팀장) 지정했는지
type FindItem = { id: string; title: string; important: boolean; authorId: string; authorName: string; isMine: boolean };
type FindRow = { orgId: string; week: number; weekStart: Date; weekEnd: Date; items: FindItem[] };
// docs: 본인 소속 팀 + (책임자인 경우) 책임 조직·산하 팀 문서. 그 팀들의 일반업무 전체를 보여준다.
function buildGeneralByWeek(docs: WeeklyTask[], uid: string, nameById: Record<string, string>): FindRow[] {
  return docs
    .map(d => ({
      orgId: d.organizationId,
      week: d.weekNumber,
      weekStart: d.weekStart,
      weekEnd: d.weekEnd,
      items: (d.hasDoneItems ?? [])
        .filter(i => !i.goalId)
        .map(i => {
          const authorId = i.authorId ?? d.userId ?? '';
          return {
            id: i.id,
            title: (i.title || i.content || '').trim(),
            important: isMajorGeneralFor(i, d.userId, uid),
            authorId,
            authorName: nameById[authorId] ?? i.authorName ?? '팀원',
            isMine: authorId === uid,
          };
        })
        .filter(i => i.title)
        // 본인 작성분 먼저, 그 다음 작성자명 순
        .sort((a, b) => (Number(b.isMine) - Number(a.isMine)) || a.authorName.localeCompare(b.authorName, 'ko')),
    }))
    .filter(r => r.items.length > 0)
    .sort((a, b) => b.week - a.week);
}
export default function SelfEvalPage() {
  // 간편평가 대상자는 자기평가 대신 업무목표계획서의 '내 실적'(세부 실적 내역)을 쓴다 — 주소로 직접 들어와도 안내만 보여 준다
  return <SimpleEvalGate title="자기평가"><SelfEvalContent /></SimpleEvalGate>;
}

function SelfEvalContent() {
  const { userProfile } = useAuth();
  const { beforePeriod, startDate } = useEvalPeriod(); // 평가기간 전 — 제출만 차단(작성·임시저장 허용)
  const { activeYear: year, isYearLocked } = useActiveYear();
  const locked = isYearLocked(year);
  // 하반기 입사자(평가연도 말 기준 입사 6개월 미만) — 해당 연도 자기평가 대상 아님
  const ineligible = !!userProfile && isUnder6mAtYearEnd(userProfile.hireDate, year);
  // 휴직 처리된 사람(사용자 관리 '휴직 처리') — 평가 제외. 이미 작성한 내용은 그대로 보이되 저장·제출은 할 수 없다.
  //  복직 처리되면 다시 작성할 수 있다. (판정 기준: lib/eval-exclusion.ts)
  const onLeave = !!userProfile?.isOnLeave;

  const [goals, setGoals] = useState<Goal[]>([]);       // 완료 핵심목표
  const [abandoned, setAbandoned] = useState<Goal[]>([]); // 포기 확정 핵심목표 (배지·제목만)
  const [starred, setStarred] = useState<Starred[]>([]); // 별표 일반업무
  const [wtDocs, setWtDocs] = useState<WeeklyTask[]>([]);   // 본인 분해 문서 — 자기평가 별표 목록 계산용
  const [orgNameById, setOrgNameById] = useState<Record<string, string>>({}); // 업무 찾기 — 여러 팀 문서가 섞일 때 팀 이름 표시
  const [teamDocs, setTeamDocs] = useState<WeeklyTask[]>([]); // 팀 전체 원본 — 업무 찾기 팝업용
  const [nameById, setNameById] = useState<Record<string, string>>({});
  const [findOpen, setFindOpen] = useState(false);       // 업무 찾기 팝업
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [innov, setInnov] = useState<Innov[]>([]);       // 참여 혁신활동
  const [goalMap, setGoalMap] = useState<Record<string, { comment: string; score: string }>>({});
  const [genMap, setGenMap] = useState<Record<string, { comment: string; score: string }>>({});
  const [innovMap, setInnovMap] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<'DRAFT' | 'SUBMITTED'>('DRAFT');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // 제출 후 수정 요청 (육성면담서와 동일: 개인 → HR, 확정 전까지)
  const [editRequestPending, setEditRequestPending] = useState(false);
  const [editRequestReason, setEditRequestReason] = useState('');
  const [showEditRequestInput, setShowEditRequestInput] = useState(false);
  const [editRequestInputValue, setEditRequestInputValue] = useState('');

  const readOnly = locked || status === 'SUBMITTED' || ineligible || onLeave;

  const load = useCallback(async () => {
    if (!userProfile) return;
    setLoading(true);
    try {
      const [goalsList, wtDocsRaw, teamDocsRaw, allUsers, innovAll, se, orgList] = await Promise.all([
        getGoalsByUser(userProfile.id, year),
        getWeeklyTasksByMembersAndYear([{ id: userProfile.id, organizationId: userProfile.organizationId }], year),
        getScopeTeamWeeklyTasksByYear(userProfile.id, userProfile.organizationId, year),
        getAllUsers(),
        listInnovationActivitiesByUser(userProfile.id),
        getSelfEvaluation(userProfile.id, year),
        getOrganizations().catch(() => []),
      ]);
      setOrgNameById(Object.fromEntries(orgList.map(o => [o.id, o.name])));
      const completed = goalsList.filter(g => g.status === 'COMPLETED');
      setGoals(completed);
      // 포기 확정 핵심목표 (임원 승인 + 조직변경 자동포기 제외) — 배지·제목만 표기
      setAbandoned(goalsList.filter(g => g.status === 'ABANDONED' && !!g.approvedBy && !g.autoAbandonedByOrgChange));
      // 주간보고 원본 보관(팝업=팀 전체, 별표 목록=본인) + 작성자명 맵
      setWtDocs(wtDocsRaw);
      setTeamDocs(teamDocsRaw);
      setNameById(Object.fromEntries(allUsers.map(u => [u.id, u.name])));
      setStarred(computeStarred(wtDocsRaw, teamDocsRaw, userProfile.id));
      // TDS 지시자(수행자 아님)는 서술 없이 '(지시)' 표시만 — 상위 평가자 확인용
      setInnov(innovAll.filter(a => a.year === year).map(a => ({
        id: a.id,
        name: a.name,
        type: a.type,
        instructed: a.type === 'TDS' && a.instructorId === userProfile.id && !getPerformerIds(a).includes(userProfile.id),
      })));

      // 기존 자기평가 프리필
      if (se) {
        setStatus(se.status === 'SUBMITTED' ? 'SUBMITTED' : 'DRAFT');
        setGoalMap(Object.fromEntries((se.goalEvals ?? []).map(e => [e.goalId, { comment: e.comment ?? '', score: e.score != null ? String(e.score) : '' }])));
        setGenMap(Object.fromEntries((se.generalEvals ?? []).map(e => [e.id, { comment: e.comment ?? '', score: e.score != null ? String(e.score) : '' }])));
        setInnovMap(Object.fromEntries((se.innovationEvals ?? []).map(e => [e.activityId, e.comment ?? ''])));
        setEditRequestPending(!!se.editRequestPending);
        setEditRequestReason(se.editRequestReason ?? '');
      } else {
        setEditRequestPending(false);
        setEditRequestReason('');
      }
    } finally {
      setLoading(false);
    }
  }, [userProfile, year]);

  useEffect(() => { load(); }, [load]);

  // 가중치 — 핵심목표: 완료 목표 가중치 정규화 → ×0.8 (핵심 총 80%).
  // 일반업무: 5개 기준 항목당 4% 고정(5개 만점 20%). 5개 미만이면 채우지 않은 만큼 총점에서 미실현(차감 효과).
  // 공동 목표는 사람마다 가중치가 다르므로 본인(weights[uid]) 슬롯을 우선 사용.
  const corePct = useMemo(() => {
    const uid = userProfile?.id ?? '';
    return normalizeWeights(goals.map(g => ({ ...g, weight: g.weights?.[uid] ?? g.weight })));
  }, [goals, userProfile?.id]);
  const coreEff = (id: string) => Math.round((corePct[id] ?? 0) * 0.8 * 10) / 10; // 80% 비율
  const GEN_SLOTS = 5;          // 일반업무 기준 개수
  const genEff = 20 / GEN_SLOTS; // 항목당 4% 고정

  const num = (s: string) => Math.max(0, Math.min(100, Number(s) || 0));
  const totalScore = useMemo(() => {
    let t = 0;
    goals.forEach(g => { t += num(goalMap[g.id]?.score ?? '') * (coreEff(g.id) / 100); });
    starred.forEach(s => { t += num(genMap[s.id]?.score ?? '') * (genEff / 100); });
    return Math.round(t * 10) / 10;
  }, [goals, starred, goalMap, genMap, corePct]);

  // ── 업무 찾기 팝업 ──────────────────────────────────────────
  useEscToClose(findOpen, () => setFindOpen(false));
  const generalByWeek = useMemo(
    () => buildGeneralByWeek(teamDocs, userProfile?.id ?? '', nameById),
    [teamDocs, userProfile?.id, nameById],
  );
  // 책임 조직이 여럿(겸임·산하 팀)이라 여러 팀 문서가 함께 나올 때만 팀 이름을 붙인다
  const multiOrgFind = useMemo(() => new Set(teamDocs.map(d => d.organizationId)).size > 1, [teamDocs]);
  // 팀장(팀장 역할 본부장·사업소장 포함)은 다른 사람이 쓴 일반업무도 본인의 주요 일반업무로 지정할 수 있다
  // (2026-12) 팀장만 → 누구나: 본인이 직접 적지 않은(다른 사람이 대신 적은) 업무도 본인의 주요 일반업무로 지정 가능
  const canStarOthers = !!userProfile;

  // 팝업에서 '내 주요 일반업무' 지정/해제 — 팀 주간보고 문서에 즉시 반영. 1인당 연 5개.
  //  · 본인 작성분: 별표(important) — 주간보고 화면의 별표와 같은 것
  //  · 다른 사람 작성분(팀장만): 본인 지정(starredBy) — 작성자의 별표·한도와는 무관
  async function toggleStarFromFind(row: FindRow, item: FindItem) {
    if (!userProfile || readOnly) return;
    if (!item.isMine && !canStarOthers) return; // 팀원은 본인 작성분만
    const uid = userProfile.id;
    const turningOn = !item.important;
    if (turningOn && starred.length >= MAX_STARS) {
      toast.error(`주요 일반업무 별표는 1인당 연간 ${MAX_STARS}개까지만 지정할 수 있습니다.`);
      return;
    }
    setTogglingId(item.id);
    try {
      const ok = item.isMine
        ? await setWeeklyItemImportant({ kind: 'team', orgId: row.orgId }, year, row.week, item.id, turningOn)
        : await setWeeklyItemLeadStar(row.orgId, year, row.week, item.id, uid, turningOn);
      if (!ok) { toast.error('주간보고 항목을 찾지 못했습니다. 새로고침 후 다시 시도해주세요.'); return; }
      // 로컬 반영 → 팝업 체크·내 별표 수·자기평가 '주요 일반업무' 목록 갱신 (항목 id 는 전체에서 유일)
      const flip = (docs: WeeklyTask[]) => docs.map(d =>
        d.weekNumber === row.week
          ? { ...d, hasDoneItems: (d.hasDoneItems ?? []).map(i => {
              if (i.id !== item.id) return i;
              if (item.isMine) return { ...i, important: turningOn };
              const { starredBy, ...rest } = i;
              const list = toggleStarredBy(starredBy, uid, turningOn);
              return list ? { ...rest, starredBy: list } : rest;
            }) }
          : d);
      const nextTeam = flip(teamDocs);
      const nextMine = flip(wtDocs);
      setTeamDocs(nextTeam);
      setWtDocs(nextMine);
      setStarred(computeStarred(nextMine, nextTeam, uid));
      toast.success(turningOn
        ? (item.isMine ? '주요 일반업무로 지정했습니다.' : `${item.authorName}님이 작성한 업무를 내 주요 일반업무로 지정했습니다.`)
        : '지정을 해제했습니다.');
    } catch (e) {
      console.error('[업무 찾기 별표] 실패:', e);
      toast.error('별표 변경에 실패했습니다.');
    } finally { setTogglingId(null); }
  }

  async function handleSave(submit: boolean) {
    if (!userProfile) return;
    if (ineligible) { toast.error('하반기 입사자(입사 6개월 미만)는 자기평가 대상이 아닙니다.'); return; }
    if (onLeave) { toast.error('휴직 처리되어 인사평가 대상에서 제외된 상태입니다. 자기평가를 저장·제출할 수 없습니다.'); return; }
    if (locked) { toast.error(`${year}년은 확정된 연도입니다.`); return; }
    setSaving(true);
    try {
      await upsertSelfEvaluation(userProfile.id, year, {
        organizationId: userProfile.organizationId,
        goalEvals: goals.map(g => ({ goalId: g.id, goalTitle: g.title, comment: goalMap[g.id]?.comment ?? '', score: num(goalMap[g.id]?.score ?? ''), weight: coreEff(g.id) })),
        generalEvals: starred.map(s => ({ id: s.id, title: s.title, comment: genMap[s.id]?.comment ?? '', score: num(genMap[s.id]?.score ?? ''), weight: genEff })),
        innovationEvals: innov.map(a => ({
          activityId: a.id, name: a.name, type: a.type,
          comment: a.instructed ? '' : (innovMap[a.id] ?? ''),
          ...(a.instructed ? { instructed: true } : {}),
        })),
        abandonedGoals: abandoned.map(g => ({ goalId: g.id, goalTitle: g.title })),
        status: submit ? 'SUBMITTED' : 'DRAFT',
        ...(submit ? { submittedAt: new Date() } : {}),
      });
      if (submit) {
        setStatus('SUBMITTED');
        try {
          // 개인평가 상태를 '자기평가 제출'로 — 평가 문서는 서버만 쓴다(/api/evaluation/grade)
          await markSelfEvalSubmitted(year);
        } catch (err) { console.error('[평가 체인 시작] 실패:', err); }
        try {
          const [allOrgs, allUsers] = await Promise.all([getOrganizations(), getAllUsers()]);
          const stage = userProfile.role === 'MEMBER' ? 'LEAD' : userProfile.role === 'TEAM_LEAD' ? 'HQ' : 'EXEC';
          const subject = allUsers.find(u => u.id === userProfile.id) ?? userProfile;
          const res = await notifyEvalReviewer({
            subject, fromUserId: userProfile.id, fromUserName: userProfile.name,
            stage, type: 'SELF_EVAL_SUBMITTED', category: 'EVALUATION',
            title: `${userProfile.name}님 자기평가 제출`,
            message: `${userProfile.name}님이 ${year}년 자기평가를 제출했습니다.`,
            link: '/evaluation/team', allOrgs, allUsers,
          });
          if (!res?.notified && stage === 'HQ') {
            await notifyEvalReviewer({
              subject, fromUserId: userProfile.id, fromUserName: userProfile.name,
              stage: 'EXEC', type: 'SELF_EVAL_SUBMITTED', category: 'EVALUATION',
              title: `${userProfile.name}님 자기평가 제출`,
              message: `${userProfile.name}님이 ${year}년 자기평가를 제출했습니다.`,
              link: '/evaluation/team', allOrgs, allUsers,
            });
          }
        } catch (err) { console.error('[자기평가 알림] 실패:', err); }
      }
      toast.success(submit ? '자기평가가 제출되었습니다.' : '임시저장 되었습니다.');
    } catch (e) {
      console.error('[자기평가 저장] 실패:', e);
      toast.error('저장에 실패했습니다.');
    } finally { setSaving(false); }
  }

  // ── 수정 요청 (육성면담서와 동일: 개인 → HR, 평가 확정 전까지) ──
  async function submitEditRequest() {
    if (!userProfile) return;
    if (!editRequestInputValue.trim()) { toast.error('수정 요청 사유를 입력해주세요.'); return; }
    setSaving(true);
    try {
      await requestSelfEvalEdit(userProfile.id, year, editRequestInputValue.trim());
      try {
        const hrAdmins = await getHrAdmins();
        await Promise.all(hrAdmins.map(hr => createNotification({
          userId: hr.id,
          type: 'SELF_EVAL_EDIT_REQUESTED',
          category: 'EVALUATION',
          title: `${userProfile.name}님 자기평가 수정 요청`,
          message: `사유: ${editRequestInputValue.trim().slice(0, 80)}${editRequestInputValue.trim().length > 80 ? '…' : ''}`,
          link: `/self-eval?user=${userProfile.id}&year=${year}`,
          read: false,
        })));
      } catch (err) { console.error('[알림] HR 알림 발송 실패:', err); }
      setEditRequestPending(true);
      setEditRequestReason(editRequestInputValue.trim());
      setEditRequestInputValue('');
      setShowEditRequestInput(false);
      toast.success('HR 관리자에게 수정 요청을 보냈습니다.');
    } catch {
      toast.error('수정 요청 발송에 실패했습니다.');
    } finally { setSaving(false); }
  }
  async function withdrawEditRequest() {
    if (!userProfile) return;
    if (!confirm('수정 요청을 회수하시겠습니까?')) return;
    setSaving(true);
    try {
      await withdrawSelfEvalEditRequest(userProfile.id, year);
      setEditRequestPending(false);
      setEditRequestReason('');
      toast.success('수정 요청을 회수했습니다.');
    } catch {
      toast.error('회수에 실패했습니다.');
    } finally { setSaving(false); }
  }

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <Header title="자기평가" showBack />
        <div className="flex-1 overflow-y-auto p-6 space-y-3">
          {[1, 2, 3].map(i => <div key={i} className="h-28 animate-pulse rounded-xl bg-gray-100" />)}
        </div>
      </div>
    );
  }

  if (ineligible) {
    return (
      <div className="flex flex-col h-full">
        <Header title="자기평가" showBack />
        <div className="flex-1 overflow-y-auto p-6">
          <div className="max-w-3xl mx-auto">
            <div className="rounded-xl border bg-white p-8 flex flex-col items-center gap-3 text-center">
              <AlertCircle className="h-10 w-10 text-gray-300" />
              <p className="font-semibold text-gray-600">자기평가 대상이 아닙니다</p>
              <p className="text-sm text-gray-400">{year}년 말 기준 입사 6개월 미만(하반기 입사자)은 해당 연도 자기평가 대상에서 제외됩니다.</p>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header title="자기평가" showBack />
      <div className="flex-1 overflow-y-auto p-6">
        <div className="max-w-3xl mx-auto space-y-5">
          {locked && (
            <div className="flex items-center gap-2 rounded-lg border border-gray-300 bg-gray-100 px-4 py-2.5 text-sm text-gray-600">
              <Lock className="h-4 w-4 shrink-0 text-gray-500" /><span><b>{year}년</b>은 확정된 연도입니다. 조회만 가능합니다.</span>
            </div>
          )}
          {onLeave && !locked && (
            <div className="flex items-start gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-2.5 text-sm text-sky-800">
              <AlertCircle className="h-4 w-4 shrink-0 text-sky-600 mt-0.5" />
              <span><b>휴직 처리</b>되어 {year}년 인사평가 대상에서 제외된 상태입니다. 작성한 내용은 조회만 가능하며, 복직 처리되면 다시 작성·제출할 수 있습니다. (문의: HR 담당자)</span>
            </div>
          )}

          {/* 총점 헤더 */}
          <div className="rounded-xl border bg-white px-5 py-4 flex items-center justify-between">
            <div>
              <p className="text-sm font-semibold text-gray-700">{year}년 자기평가</p>
              <p className="text-xs text-gray-400 mt-0.5">핵심목표 80% · 일반업무 항목당 4%(5개 만점 20%) · 혁신활동(서술) · 각 항목 0~100점</p>
            </div>
            <div className="text-right">
              <p className="text-xs text-gray-400">가중 환산 총점</p>
              <p className="text-2xl font-bold text-indigo-700">{totalScore}<span className="text-sm font-normal text-gray-400"> / 100</span></p>
            </div>
          </div>

          {/* 1) 핵심목표 (완료) — 80% */}
          <section className="rounded-xl border bg-white overflow-hidden">
            <div className="flex items-center gap-2 border-b bg-gray-50/70 px-4 py-2.5">
              <Target className="h-4 w-4 text-blue-600" />
              <h3 className="text-sm font-bold text-blue-700">핵심목표 <span className="text-xs font-normal text-gray-400">(완료 · 총 80%)</span></h3>
            </div>
            <div className="p-4 space-y-3">
              {goals.length === 0 ? <p className="text-xs text-gray-400">완료된 핵심목표가 없습니다.</p> : goals.map(g => (
                <ItemRow key={g.id} title={g.title} weight={coreEff(g.id)}
                  comment={goalMap[g.id]?.comment ?? ''} score={goalMap[g.id]?.score ?? ''}
                  readOnly={readOnly}
                  onComment={v => setGoalMap(m => ({ ...m, [g.id]: { ...m[g.id], comment: v, score: m[g.id]?.score ?? '' } }))}
                  onScore={v => setGoalMap(m => ({ ...m, [g.id]: { ...m[g.id], score: v, comment: m[g.id]?.comment ?? '' } }))}
                  onShiftEnter={() => handleSave(false)} />
              ))}
              {/* 포기 확정 핵심목표 — 배지·제목만 (점수/가중치 없음) */}
              {abandoned.length > 0 && (
                <div className="pt-1 space-y-1.5">
                  <p className="text-[11px] font-medium text-gray-400">포기된 핵심목표</p>
                  {abandoned.map(g => (
                    <div key={g.id} className="flex items-center gap-2 rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2">
                      <span className="shrink-0 rounded-full bg-gray-200 text-gray-500 px-2 py-0.5 text-[11px] font-medium">포기</span>
                      <span className="text-sm text-gray-500 line-through truncate">{g.title}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* 2) 일반업무 (별표) — 20% */}
          <section className="rounded-xl border bg-white overflow-hidden">
            <div className="flex items-center gap-2 border-b bg-gray-50/70 px-4 py-2.5">
              <Star className="h-4 w-4 text-amber-500" />
              <h3 className="text-sm font-bold text-amber-700 flex-1 min-w-0">주요 일반업무 <span className="text-xs font-normal text-gray-400">(주간보고 별표 · 항목당 4%, 5개 만점 20%)</span></h3>
              {!readOnly && (
                <button onClick={() => setFindOpen(true)}
                  className="shrink-0 inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-700 hover:bg-amber-50 transition-colors">
                  <Search className="h-3.5 w-3.5" /> 업무 찾기
                </button>
              )}
            </div>
            <div className="p-4 space-y-3">
              {starred.length === 0 ? <p className="text-xs text-gray-400">주간보고에서 별표(★)한 일반업무가 없습니다.</p> : starred.map(s => (
                <ItemRow key={s.id} title={s.title} weight={genEff}
                  comment={genMap[s.id]?.comment ?? ''} score={genMap[s.id]?.score ?? ''}
                  readOnly={readOnly}
                  onComment={v => setGenMap(m => ({ ...m, [s.id]: { ...m[s.id], comment: v, score: m[s.id]?.score ?? '' } }))}
                  onScore={v => setGenMap(m => ({ ...m, [s.id]: { ...m[s.id], score: v, comment: m[s.id]?.comment ?? '' } }))}
                  onShiftEnter={() => handleSave(false)} />
              ))}
            </div>
          </section>

          {/* 3) 참여 혁신활동 — 서술만 */}
          <section className="rounded-xl border bg-white overflow-hidden">
            <div className="flex items-center gap-2 border-b bg-gray-50/70 px-4 py-2.5">
              <Lightbulb className="h-4 w-4 text-emerald-600" />
              <h3 className="text-sm font-bold text-emerald-700">참여 혁신활동 <span className="text-xs font-normal text-gray-400">(서술)</span></h3>
            </div>
            <div className="p-4 space-y-3">
              {innov.length === 0 ? <p className="text-xs text-gray-400">참여한 혁신활동이 없습니다.</p> : innov.map(a => (
                <div key={a.id} className="rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2">
                  <p className="text-sm font-medium text-gray-800 flex items-center gap-1.5">
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${a.type === 'SMART_PROJECT' ? 'bg-purple-100 text-purple-700' : 'bg-cyan-100 text-cyan-700'}`}>
                      {a.type === 'SMART_PROJECT' ? '스마트프로젝트' : 'TDS'}
                    </span>
                    {a.name}
                    {a.instructed && <span className="shrink-0 rounded-full bg-emerald-100 text-emerald-700 px-2 py-0.5 text-[11px] font-medium">지시</span>}
                  </p>
                  {/* TDS 지시자는 서술 없이 표시만 */}
                  {!a.instructed && (
                    <Textarea rows={2} disabled={readOnly} value={innovMap[a.id] ?? ''}
                      onChange={e => setInnovMap(m => ({ ...m, [a.id]: e.target.value }))}
                      onKeyDown={shiftEnterSubmit(() => handleSave(false), !readOnly && !saving)}
                      placeholder="역할·기여도·주요 실적을 작성하세요 (Shift+Enter 임시저장)" className="resize-none mt-1.5" />
                  )}
                </div>
              ))}
            </div>
          </section>

          {/* 수정 요청 진행 중 배너 (HR 승인 대기) */}
          {editRequestPending && (
            <div className="flex items-start gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm">
              <AlertCircle className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
              <div className="flex-1 text-blue-800">
                <p className="font-medium">HR 수정 승인 대기 중</p>
                {editRequestReason && <p className="text-xs text-blue-700/80 mt-0.5 whitespace-pre-wrap">사유: {editRequestReason}</p>}
                <p className="text-xs text-blue-700/70 mt-1">HR 관리자가 승인하면 다시 작성 가능 상태로 전환됩니다.</p>
              </div>
            </div>
          )}

          {/* 수정 요청 입력 박스 */}
          {showEditRequestInput && !editRequestPending && status === 'SUBMITTED' && !locked && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-blue-700"><Pencil className="h-4 w-4" /> HR 수정 요청</div>
              <p className="text-xs text-gray-600">제출된 자기평가를 수정하려면 HR 관리자에게 사유와 함께 요청하세요. 평가 확정 전까지 HR 승인 후 다시 작성 가능 상태로 전환됩니다.</p>
              <Textarea rows={3} value={editRequestInputValue} onChange={e => setEditRequestInputValue(e.target.value)}
                onKeyDown={shiftEnterSubmit(submitEditRequest, !saving && !!editRequestInputValue.trim())}
                placeholder="수정이 필요한 사유를 구체적으로 입력하세요 (Shift+Enter 요청)" className="resize-none" />
              <div className="flex gap-2 justify-end">
                <Button size="sm" variant="ghost" disabled={saving} onClick={() => { setShowEditRequestInput(false); setEditRequestInputValue(''); }}>취소</Button>
                <Button size="sm" disabled={saving || !editRequestInputValue.trim()} onClick={submitEditRequest}>{saving ? '요청 중...' : 'HR에 요청 보내기'}</Button>
              </div>
            </div>
          )}

          {/* 액션 */}
          {status === 'SUBMITTED' ? (
            <div className="flex items-center justify-between gap-2 py-2">
              <span className="flex items-center gap-1.5 text-sm text-green-600 font-medium"><CheckCircle2 className="h-4 w-4" /> 제출 완료</span>
              {!locked && (
                editRequestPending ? (
                  <Button size="sm" variant="outline" disabled={saving} onClick={withdrawEditRequest} className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50">
                    <XCircle className="h-3.5 w-3.5" /> 수정 요청 회수
                  </Button>
                ) : !showEditRequestInput && (
                  <Button size="sm" variant="outline" disabled={saving} onClick={() => setShowEditRequestInput(true)} className="gap-1.5 text-blue-600 border-blue-300 hover:bg-blue-50">
                    <Pencil className="h-3.5 w-3.5" /> HR 수정 요청
                  </Button>
                )
              )}
            </div>
          ) : !locked && !onLeave && (
            <div className="space-y-2">
              {beforePeriod && <EvalPeriodNotice startDate={startDate} />}
              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={saving} onClick={() => handleSave(false)}>임시저장</Button>
                <Button disabled={saving || beforePeriod} onClick={() => handleSave(true)}
                  title={beforePeriod ? '평가기간에만 제출할 수 있습니다.' : undefined}>제출</Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 업무 찾기 팝업 — 주차별 일반업무 별표 지정(주간보고 동시 연동) */}
      {findOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setFindOpen(false)}>
          <div className="w-full max-w-lg rounded-2xl bg-white shadow-xl flex flex-col max-h-[85vh]" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4">
              <div>
                <h3 className="text-base font-semibold text-gray-900 flex items-center gap-1.5"><Search className="h-4 w-4 text-amber-500" /> 업무 찾기</h3>
                <p className="text-xs text-gray-400 mt-0.5">
                  {canStarOthers
                    ? <>팀 전체 일반업무입니다. 본인 작성분은 별표(노랑), <b>다른 사람이 작성한 업무는 내 별표(남색)</b>로 지정합니다. 주간보고의 별표와 같은 값이며, 작성자 본인의 별표·개수에는 영향이 없습니다. (연 {MAX_STARS}개)</>
                    : <>팀 전체 일반업무입니다. 별표(★)는 <b>본인 작성분만</b> 지정할 수 있으며, 주간보고와 자기평가에 함께 반영됩니다. (연 {MAX_STARS}개)</>}
                </p>
              </div>
              <button onClick={() => setFindOpen(false)} className="shrink-0 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex items-center justify-between px-5 py-2.5 border-b border-gray-100 bg-amber-50/40">
              <span className="text-xs text-gray-500">최근 주차부터 · 본인 작성분 먼저</span>
              <span className={cn('text-xs font-semibold', starred.length >= MAX_STARS ? 'text-red-500' : 'text-amber-700')}>
                내 별표 {starred.length} / {MAX_STARS}
              </span>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {generalByWeek.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-8">팀 주간보고에 작성된 일반업무가 없습니다.</p>
              ) : generalByWeek.map(row => (
                <div key={`${row.orgId}_${row.week}`} className="space-y-1.5">
                  <p className="text-xs font-semibold text-gray-500">
                    {year}년 {row.week}주차 <span className="font-normal text-gray-400">({fmtShort(row.weekStart)} ~ {fmtShort(row.weekEnd)})</span>
                    {multiOrgFind && orgNameById[row.orgId] && (
                      <span className="ml-1.5 rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-500">{orgNameById[row.orgId]}</span>
                    )}
                  </p>
                  <div className="rounded-lg border border-gray-100 divide-y divide-gray-50 overflow-hidden">
                    {row.items.map(item => {
                      const selectable = item.isMine || canStarOthers;
                      const atLimit = !item.important && starred.length >= MAX_STARS;
                      const disabled = !selectable || togglingId === item.id || atLimit;
                      return (
                        <button key={item.id} type="button"
                          disabled={disabled}
                          onClick={() => toggleStarFromFind(row, item)}
                          className={cn('w-full flex items-start gap-2.5 px-3 py-2.5 text-left transition-colors',
                            item.important ? 'bg-amber-50/70' : '',
                            !selectable ? 'cursor-default' : (item.important ? 'hover:bg-amber-50' : 'hover:bg-gray-50'),
                            atLimit && selectable && 'opacity-50 cursor-not-allowed')}
                          title={!selectable ? '다른 작성자의 업무는 지정할 수 없습니다.'
                            : atLimit ? `별표가 이미 ${MAX_STARS}개입니다.`
                            : (item.important ? '별표 해제' : (item.isMine ? '주요 일반업무로 지정' : '내 별표 — 내 주요 일반업무로 지정'))}>
                          <Star className={cn('h-4 w-4 shrink-0 mt-0.5',
                            item.important ? (item.isMine ? 'fill-amber-400 text-amber-500' : 'fill-indigo-400 text-indigo-500') : (selectable ? 'text-gray-300' : 'text-gray-200'))} />
                          <span className="flex-1 min-w-0">
                            <span className={cn('text-sm', item.important ? 'text-gray-900 font-medium' : (selectable ? 'text-gray-700' : 'text-gray-500'))}>{item.title}</span>
                            <span className={cn('ml-2 shrink-0 inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium align-middle',
                              item.isMine ? 'bg-indigo-100 text-indigo-700' : 'bg-gray-100 text-gray-500')}>
                              {item.isMine ? '나' : item.authorName}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="border-t border-gray-100 px-5 py-3 flex justify-end">
              <Button size="sm" variant="outline" onClick={() => setFindOpen(false)}>닫기</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function fmtShort(d: Date) {
  return `${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}

function ItemRow({ title, weight, comment, score, readOnly, onComment, onScore, onShiftEnter }: {
  title: string; weight: number; comment: string; score: string; readOnly: boolean;
  onComment: (v: string) => void; onScore: (v: string) => void;
  /** Shift+Enter 시 실행할 액션(임시저장) */
  onShiftEnter?: () => void;
}) {
  const weighted = Math.round((Math.max(0, Math.min(100, Number(score) || 0)) * (weight / 100)) * 10) / 10;
  return (
    <div className="rounded-lg border border-gray-100 bg-gray-50/60 px-3 py-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium text-gray-800 flex-1 min-w-0">{title}</p>
        <span className="shrink-0 inline-flex items-baseline gap-0.5 rounded-md bg-indigo-50 px-2 py-0.5 text-indigo-700 font-bold text-xs">
          가중치 {weight}%
        </span>
      </div>
      <Textarea rows={2} disabled={readOnly} value={comment} onChange={e => onComment(e.target.value)}
        onKeyDown={onShiftEnter ? shiftEnterSubmit(onShiftEnter, !readOnly) : undefined}
        placeholder="역할·기여도·주요 실적을 작성하세요 (Shift+Enter 임시저장)" className="resize-none" />
      <div className="flex items-center gap-2">
        <span className="text-xs text-gray-500">자기평가 점수</span>
        <Input type="number" min="0" max="100" disabled={readOnly} value={score}
          onChange={e => onScore(e.target.value)} className="w-24 h-8" placeholder="0~100" />
        <span className="text-xs text-gray-400">점 · 가중환산 <b className="text-indigo-600">{weighted}</b></span>
      </div>
    </div>
  );
}
