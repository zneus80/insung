'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { createAuditLog } from '@/lib/firestore';
import { computeSelfEvalTotal, reconcileSelfEval } from '@/components/evaluation/SelfEvalBody';
import { computeLeaderTeamAchievement } from '@/lib/team-achievement';
import { buildAnnualGoalContext } from '@/lib/ai-eval';
import type {
  User, Goal, SelfEvaluation, IndividualEvaluation, MentoringForm, WeeklyTask, InnovationActivity, Organization, AnnualGoal,
} from '@/types';

/**
 * AI 성과 요약 · 참고 순위 패널 (Firebase AI Logic — Vertex AI 백엔드).
 *
 * 분석 범위 = 전달받은 members 전체(팀별 탭 단위가 아님).
 *  · 임원(평가등급확정): 산하 모든 조직 인원
 *  · 본부장(팀원평가): 본부 산하 전원
 *  · 팀장(팀원평가): 본인 팀원
 *
 * 결과는 '참고용' — 최종 등급/순위 결정은 평가권자(사람)가 한다. (CLAUDE.md §6-1 거버넌스)
 * 호출 측이 이미 본인 책임 스코프 멤버만 로드하므로 가시성 원칙 내.
 */

interface Props {
  /** 분석 대상 — 호출 측 스코프 전체 멤버 */
  members: User[];
  goalsByMember: Record<string, Goal[]>;
  weeklyTasksByMember: Record<string, WeeklyTask[]>;
  selfEvals: Record<string, SelfEvaluation>;
  mentoringForms: Record<string, MentoringForm>;
  indivEvals: Record<string, IndividualEvaluation>;
  /** 당해년도 혁신활동 참여(멤버별) — 보조 가점용. 없으면 미반영. */
  innovationsByMember?: Record<string, InnovationActivity[]>;
  /** 감사 로그 actor */
  actor: { id: string; name: string };
  /** 범위 안내 문구 (예: "산하 전체", "○○팀") */
  scopeLabel?: string;
  /** 팀장·본부장 가·감점(책임 팀 완료율) 계산용 — 전체 조직 + 스코프 목표 */
  allOrgs?: Organization[];
  allScopeGoals?: Goal[];
  /** 회사 경영목표·조직 연간목표(B⑤ 정렬 가·감점 근거) */
  annualGoals?: AnnualGoal[];
}

export default function AiEvalPanel({
  members, goalsByMember, weeklyTasksByMember, selfEvals, mentoringForms, indivEvals,
  innovationsByMember, actor, scopeLabel, allOrgs, allScopeGoals, annualGoals,
}: Props) {
  const [loading, setLoading] = useState(false);
  const [phase, setPhase] = useState(0); // 진행 단계(0~3)
  const [streamItems, setStreamItems] = useState<import('@/lib/ai-eval').AiMemberSummary[]>([]); // 스트리밍 수신분(1위부터)
  const [result, setResult] = useState<import('@/lib/ai-eval').AiEvalResult | null>(null);

  // 진행 단계 라벨 — 경과 초 대신 '지금 무엇을 하는 중'인지 표현
  const PHASES = ['데이터를 검색하는 중', '데이터를 요약해 비교하는 중', '데이터 분석을 더 고민하는 중', '결과를 출력하는 중'];
  // 분석 중 단계 자동 진행(0→1→2). 첫 결과가 스트리밍되면 run() 에서 3(출력 중)으로 전환.
  useEffect(() => {
    if (!loading) { setPhase(0); return; }
    setPhase(0);
    const t = setInterval(() => setPhase(p => (p < 2 ? p + 1 : p)), 3500);
    return () => clearInterval(t);
  }, [loading]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // 펼친 멤버 — 기본 모두 닫힘
  const toggleExpanded = (id: string) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    return next;
  });

  const nameOf = (id: string) => members.find(m => m.id === id)?.name ?? id;

  async function run() {
    if (members.length === 0) return;
    setLoading(true);
    setResult(null);
    setStreamItems([]);
    try {
      const { summarizeAndRankMembersStream } = await import('@/lib/ai-eval');
      const input = members.map(m => {
        const ie = indivEvals[m.id];
        const mf = mentoringForms[m.id];
        // 자기평가 정합화 — 핵심목표 점수는 현재 완료된 목표만 유효(stale goalEvals 제외)
        const se = reconcileSelfEval(selfEvals[m.id], goalsByMember[m.id]);
        // 근거 = ①핵심목표관리 각 목표 ②주간업무보고 ③자기평가(점수 포함). 육성면담서는 요약용 종합의견만 별도 전달.
        const selfEvalComments: string[] = [
          ...(se?.goalEvals ?? []).map(e => `[핵심목표] ${e.goalTitle}${e.score != null ? ` (${e.score}점)` : ''}: ${e.comment ?? ''}`),
          ...(se?.generalEvals ?? []).map(e => `[일반업무] ${e.title}${e.score != null ? ` (${e.score}점)` : ''}: ${e.comment ?? ''}`),
          ...(se?.innovationEvals ?? []).map(e => `[혁신] ${e.name}: ${e.comment ?? ''}`),
        ].filter(s => s.split(': ').slice(1).join(': ').trim());
        // 일반업무만 별도 — 요약에서 핵심목표에 묻히지 않도록
        const generalWorkComments: string[] = (se?.generalEvals ?? [])
          .map(e => `${e.title}${e.score != null ? ` (${e.score}점)` : ''}: ${e.comment ?? ''}`)
          .filter(s => s.split(': ').slice(1).join(': ').trim());
        const JR: Record<string, string> = { EXPAND: '직무 확대', REDUCE: '직무 축소', CHANGE: '직무 변경', RELOCATE: '근무지 이동', SATISFIED: '만족' };
        // 핵심목표(평가 대상) — 완료/추진중/포기(확정). 포기는 미달성으로 별도 카운트.
        const coreGoals = (goalsByMember[m.id] ?? []).filter(g =>
          g.status === 'APPROVED' || g.status === 'IN_PROGRESS' || g.status === 'COMPLETED' ||
          g.status === 'PENDING_ABANDON' || (g.status === 'ABANDONED' && !!g.approvedBy && !g.autoAbandonedByOrgChange)
        );
        const isAbandoned = (g: Goal) => g.status === 'ABANDONED' || g.status === 'PENDING_ABANDON';
        const statusLabelOf = (g: Goal) => g.status === 'COMPLETED' ? '완료' : isAbandoned(g) ? '포기' : '추진중';
        const completedCount = coreGoals.filter(g => g.status === 'COMPLETED').length;
        const abandonedCount = coreGoals.filter(isAbandoned).length;
        const inProgressCount = coreGoals.length - completedCount - abandonedCount;
        return {
          userId: m.id,
          name: m.name,
          position: m.position,
          currentGrade: ie?.execGrade ?? ie?.hqGrade ?? ie?.leadGrade ?? undefined,
          coreGoalCount: completedCount + inProgressCount, // 유효 목표 수(포기 제외)
          completedCount,
          inProgressCount,
          abandonedCount,
          selfEvalTotal: computeSelfEvalTotal(se ?? null) ?? undefined,
          // Drop(실패·중단)은 성과 집계 제외 — 기록용
          innovationCount: (innovationsByMember?.[m.id] ?? []).filter(a => a.status !== 'DROPPED').length || undefined,
          innovationNames: (innovationsByMember?.[m.id] ?? []).filter(a => a.status !== 'DROPPED').map(a => a.name).filter(Boolean).slice(0, 8),
          goals: coreGoals.map(g => ({
            title: g.title, statusLabel: statusLabelOf(g), progress: g.progress,
            weight: g.weights?.[m.id] ?? g.weight,
            description: g.description?.slice(0, 200),
            // KPI·추진기한 — 임팩트/실효성/기한 대비 진척 판단 근거
            kpis: (g.kpis ?? []).slice(0, 6),
            dueDate: g.dueDate ? new Date(g.dueDate).toISOString().slice(0, 10) : undefined,
            // 이 목표의 주간 진행사항(주간업무보고에서 goalId 연계된 항목) — 난도 추정 보조
            weeklyNotes: (weeklyTasksByMember[m.id] ?? [])
              .slice().sort((a, b) => b.weekNumber - a.weekNumber)
              .flatMap(wt => (wt.hasDoneItems ?? []).filter(i => i.goalId === g.id).map(i => { const t = (i.title || i.content || '').trim(); return t ? `${wt.weekNumber}주차: ${t}` : ''; }))
              .filter(Boolean).slice(0, 12),
          })),
          // 토큰 절약: 목표 연동(goalId) 항목은 goals[].weeklyNotes 에 이미 포함 — 일반업무 실적만 (중복 방지)
          weeklyHighlights: (weeklyTasksByMember[m.id] ?? [])
            .slice().sort((a, b) => b.weekNumber - a.weekNumber) // 최신 주차 우선
            .flatMap(wt => (wt.hasDoneItems ?? []).filter(i => !i.goalId).map(i => { const t = (i.title || i.content || '').trim(); return t ? `${wt.weekNumber}주차: ${t}` : ''; }))
            .filter(Boolean).slice(0, 12),
          selfEvalComments,                            // 자기평가(점수 포함)
          generalWorkComments,                         // 일반업무만 별도
          // 팀장·본부장 가·감점 — 책임 조직(+산하) 완료율
          teamAchievement: (allOrgs && allScopeGoals)
            ? (computeLeaderTeamAchievement(m.id, allOrgs, allScopeGoals) ?? undefined)
            : undefined,
          mentoring: mf ? {
            currentPosition: mf.currentPosition,
            mainDuties: mf.mainDuties,
            education: (mf.educationHistory ?? []).map(e => `[${e.type}] ${e.name}`).join(', ') || undefined,
            careerPlan: mf.careerPlan,
            jobRequest: mf.jobRequest ? (JR[mf.jobRequest] ?? mf.jobRequest) : undefined,
            jobChangeReason: mf.jobChangeReason,
            desiredJobs: [mf.desiredJob1, mf.desiredJob2].filter(Boolean).join(' / ') || undefined,
            desiredLocations: [mf.desiredLocation1, mf.desiredLocation2].filter(Boolean).join(' / ') || undefined,
            locationChangeReason: mf.locationChangeReason,
            selfOpinion: mf.selfOpinion,
            interviewerOpinion: mf.interviewerOpinion,
          } : undefined,
        };
      });
      const annualContext = (allOrgs && annualGoals) ? buildAnnualGoalContext(annualGoals, allOrgs) : '';
      // 스트리밍 — 1위부터 완성되는 순서대로 카드가 하나씩 나타남
      const res = await summarizeAndRankMembersStream(input, annualContext, (item) => {
        setPhase(3); // 결과 출력 중
        setStreamItems(prev => prev.some(p => p.userId === item.userId) ? prev : [...prev, item]);
      });
      setResult(res);
      setExpanded(new Set()); // 결과는 모두 닫힌 채로 시작
      // 거버넌스: AI 가 누구의 인사평가 데이터를 처리했는지 감사 기록
      createAuditLog({
        action: 'AI_EVAL_SUMMARY',
        actorId: actor.id,
        actorName: actor.name,
        details: `AI 성과 요약·순위 생성 — 대상 ${members.length}명: ${members.map(m => m.name).join(', ')}`,
      }).catch(() => { /* 무시 */ });
    } catch (e: any) {
      console.error('[AI 요약] 실패:', e);
      const msg = String(e?.message ?? '');
      if (/not.*enabled|permission|403|API|backend/i.test(msg)) {
        toast.error('Firebase AI Logic 이 아직 활성화되지 않았습니다. 콘솔에서 AI Logic(Vertex AI) 활성화가 필요합니다.');
      } else {
        toast.error('AI 요약 생성에 실패했습니다.');
      }
    } finally {
      setLoading(false);
    }
  }

  // 표시 목록 — 최종 결과가 있으면 그것(권위), 없으면 스트리밍 수신분(1위부터). 모두 순위 오름차순.
  const displayList: { s: import('@/lib/ai-eval').AiMemberSummary; rank?: number }[] = result
    ? [...result.summaries]
        .map(s => ({ s, rank: result.ranking.find(r => r.userId === s.userId)?.rank }))
        .sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999))
    : streamItems.map(s => ({ s, rank: s.rank }));

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50 p-4 space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <p className="text-sm font-semibold text-violet-700">
            AI 성과 요약 · 참고 순위
            {scopeLabel && <span className="ml-1.5 text-xs font-normal text-violet-500">({scopeLabel} {members.length}명 일괄)</span>}
          </p>
          <p className="text-xs text-violet-500">목표, 주간실적, 자기평가, 면담서를 AI가 요약합니다. AI는 실수할 수 있으며, 요약 시마다 결과가 일부 상이할 수 있습니다. 결과는 <b>참고용</b>이므로 최종등급은 평가자 본인이 직접 결정하여야 합니다.</p>
        </div>
        <Button size="sm" disabled={loading || members.length === 0}
          onClick={run}
          className="bg-violet-600 hover:bg-violet-700 shrink-0 gap-1.5">
          {loading && <Loader2 className="h-4 w-4 animate-spin" />}
          {loading ? 'AI 분석 중…' : 'AI 요약 생성'}
        </Button>
      </div>
      {loading && (
        <div className="flex items-center gap-2 rounded-lg border border-violet-200 bg-white px-3 py-2 text-xs text-violet-600">
          <Loader2 className="h-4 w-4 animate-spin shrink-0" />
          <span>AI가 {members.length}명을 분석 중입니다 — <span className="font-semibold">{PHASES[phase]}<AnimatedDots /></span>{streamItems.length > 0 && <span className="text-violet-400"> ({streamItems.length}명 완료)</span>}</span>
        </div>
      )}
      {displayList.length > 0 && (
        <div className="space-y-2">
          {displayList.some(d => d.rank != null) && (
            <p className="text-sm text-violet-700">
              <span className="font-semibold">참고 순위:</span>{' '}
              {displayList.filter(d => d.rank != null).map(d => nameOf(d.s.userId)).join(' · ')}
              {loading && <span className="text-violet-400"> …</span>}
            </p>
          )}
          {displayList.map(({ s, rank }) => {
            const isOpen = expanded.has(s.userId);
            return (
              <div key={s.userId} className="rounded-lg bg-white border border-violet-100 animate-in fade-in slide-in-from-bottom-1 duration-300">
                <button
                  type="button"
                  onClick={() => toggleExpanded(s.userId)}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-violet-50/50 transition-colors"
                >
                  <span className={`text-gray-400 transition-transform text-xs ${isOpen ? 'rotate-90' : ''}`}>▶</span>
                  {rank != null && <span className="text-[13px] font-bold text-violet-600 w-6 shrink-0">{rank}위</span>}
                  <span className="text-base font-semibold text-gray-800">{nameOf(s.userId)}</span>
                  {s.suggestedGrade && <span className="text-[13px] rounded-full bg-violet-100 text-violet-700 px-2 py-0.5">추천 {s.suggestedGrade}</span>}
                </button>
                {isOpen && (
                  <div className="px-3 pb-2.5 pt-0">
                    <p className="text-sm text-gray-600 mt-0.5 whitespace-pre-wrap">{s.summary}</p>
                    {s.strengths?.length > 0 && <p className="text-[13px] text-green-600 mt-0.5">강점: {s.strengths.join(', ')}</p>}
                    {s.issues?.length > 0 && <p className="text-[13px] text-amber-600">보완: {s.issues.join(', ')}</p>}
                    {s.mentoringSummary?.trim() && (
                      <p className="text-[13px] text-violet-600 mt-1 pt-1 border-t border-violet-50">육성면담서 요약: {s.mentoringSummary}</p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {result?.disclaimer && !loading && <p className="text-[13px] text-gray-400">{result.disclaimer}</p>}
        </div>
      )}
    </div>
  );
}

// 진행 단계 뒤에 붙는 애니메이션 점(…)
function AnimatedDots() {
  const [n, setN] = useState(1);
  useEffect(() => {
    const t = setInterval(() => setN(v => (v % 3) + 1), 450);
    return () => clearInterval(t);
  }, []);
  return <span className="inline-block w-3 text-left">{'.'.repeat(n)}</span>;
}
