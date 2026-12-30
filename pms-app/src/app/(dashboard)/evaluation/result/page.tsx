'use client';

import { useEffect, useState } from 'react';
import { db } from '@/lib/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import Header from '@/components/layout/Header';
import AuthGuard from '@/components/layout/AuthGuard';
import {
  getIndividualEvaluation,
  getOrgEvaluations,
  getOrgEvalPublish,
  getUsersByOrganization,
  getIndividualEvaluationsByOrg,
  getAllUsers,
  getOrganizations,
} from '@/lib/firestore';
import type { Organization } from '@/types';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import { compareUserByRoleHire } from '@/lib/user-sort';
import SimpleEvalGate from '@/components/simple-eval/SimpleEvalGate';
import type { IndividualEvaluation, OrganizationEvaluation, User } from '@/types';
import { Lock, CheckCircle2, ChevronDown, ChevronUp } from 'lucide-react';
import { getEffectiveEvalRole, isLeaderlessHome } from '@/lib/approval-filters';

const GRADE_LABELS: Record<string, { label: string; color: string }> = {
  A: { label: 'A등급', color: 'bg-blue-100 text-blue-700' },
  B: { label: 'B등급', color: 'bg-green-100 text-green-700' },
  C: { label: 'C등급', color: 'bg-yellow-100 text-yellow-700' },
  D: { label: 'D등급', color: 'bg-orange-100 text-orange-700' },
  E: { label: 'E등급', color: 'bg-red-100 text-red-700' },
};

// ── 연도 선택 탭 공통 컴포넌트 ────────────────────────────
function YearTabBar({
  selectedYear,
  yearTabs,
  onChange,
}: {
  selectedYear: number;
  yearTabs: readonly number[];
  onChange: (year: number) => void;
}) {
  return (
    <div className="flex items-center gap-2 px-6 py-3 bg-gray-50 border-b shrink-0">
      {yearTabs.map(year => (
        <button
          key={year}
          onClick={() => onChange(year)}
          className={cn(
            'px-4 py-1.5 rounded-full text-sm font-medium transition-colors',
            selectedYear === year
              ? 'bg-blue-600 text-white'
              : 'bg-white border border-gray-200 text-gray-500 hover:text-gray-700 hover:border-gray-300',
          )}
        >
          {year}년
        </button>
      ))}
    </div>
  );
}

export default function EvaluationResultPage() {
  return (
    <AuthGuard allowedRoles={['MEMBER', 'TEAM_LEAD']}>
      {/* 간편평가 대상자는 등급·평가결과 공개가 없다 — 주소로 직접 들어와도 안내만 보여 준다 */}
      <SimpleEvalGate title="평가결과 확인">
        <EvaluationResultRouter />
      </SimpleEvalGate>
    </AuthGuard>
  );
}

function EvaluationResultRouter() {
  const { userProfile } = useAuth();
  if (!userProfile) return null;
  if (userProfile.role === 'TEAM_LEAD') return <TeamLeadResultView />;
  return <MemberResultView />;
}

// ── 팀장: 내 결과 + 팀원 결과 탭 ──────────────────────────
function TeamLeadResultView() {
  const { activeYear } = useActiveYear();
  const YEAR_TABS = [activeYear, activeYear - 1, activeYear - 2] as const;
  const [tab, setTab] = useState<'mine' | 'team'>('mine');
  const [yearTab, setYearTab] = useState<number>(activeYear);

  return (
    <div className="flex flex-col h-full">
      <Header title="평가결과 확인" />
      <div className="flex border-b bg-white px-6 shrink-0">
        {(['mine', 'team'] as const).map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={cn(
              'mr-6 py-3 text-sm font-medium border-b-2 -mb-px transition-colors',
              tab === t
                ? 'border-blue-600 text-blue-600'
                : 'border-transparent text-gray-500 hover:text-gray-700',
            )}
          >
            {t === 'mine' ? '내 평가결과' : '소속 인원 평가결과'}
          </button>
        ))}
      </div>
      <YearTabBar selectedYear={yearTab} yearTabs={YEAR_TABS} onChange={setYearTab} />
      {tab === 'mine'
        ? <MemberResultView standalone={false} year={yearTab} />
        : <TeamMembersResultView year={yearTab} />
      }
    </div>
  );
}

// ── 팀원·팀장 결과 목록 (팀장·본부장 전용) ────────────────────────────
function TeamMembersResultView({ year }: { year: number }) {
  const { userProfile, effectiveEvalRole } = useAuth();
  const [loading, setLoading] = useState(true);
  const [members, setMembers] = useState<User[]>([]);
  const [indivEvals, setIndivEvals] = useState<Record<string, IndividualEvaluation>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [isHQHead, setIsHQHead] = useState(false);
  // 해당 연도 개인평가결과 공개 여부(evaluationPeriods.isPublished) — §6-1: 공개 후에만 등급 노출
  const [periodPublished, setPeriodPublished] = useState(false);
  useEffect(() => {
    let alive = true;
    setPeriodPublished(false);
    getDoc(doc(db, 'evaluationPeriods', `${year}`))
      .then(snap => { if (alive) setPeriodPublished(snap.exists() && snap.data().isPublished === true); })
      .catch(() => { if (alive) setPeriodPublished(false); });
    return () => { alive = false; };
  }, [year]);
  const [teamTabs, setTeamTabs] = useState<Organization[]>([]);
  const [activeTeamTabId, setActiveTeamTabId] = useState<string>('');

  function getDescendantIds(orgId: string, allOrgs: Organization[]): string[] {
    const ids: string[] = [orgId];
    for (const c of allOrgs.filter(o => o.parentId === orgId)) {
      ids.push(...getDescendantIds(c.id, allOrgs));
    }
    return ids;
  }

  useEffect(() => {
    async function load() {
      if (!userProfile) return;
      setLoading(true);
      try {
      const allOrgs = await getOrganizations();
      // 본부장 판별: leaderId 인 본부 있거나 본인 소속이 HEADQUARTERS
      const myLedHQ = allOrgs.filter(o => o.leaderId === userProfile.id && o.type === 'HEADQUARTERS');
      const myOrg = allOrgs.find(o => o.id === userProfile.organizationId);
      // 책임자 미지정 보정 — 소속 조직의 책임자가 비어 있을 때만(서버 lib/eval-authz.ts 와 같은 기준, 2026-12-29)
      const homeUnset = isLeaderlessHome(myOrg);
      const fallbackHQ = myLedHQ.length === 0 && myOrg?.type === 'HEADQUARTERS' && homeUnset ? [myOrg] : [];
      const hqOrgs = [...myLedHQ, ...fallbackHQ];
      const detectedHQHead = hqOrgs.length > 0;
      setIsHQHead(detectedHQHead);

      // scope orgIds 결정
      //  - EXEC_SUB (차순위 임원): home DIVISION descendants 모두
      //  - 본부장: HQ descendants
      //  - 일반 팀장: home + 본인이 leader 인 모든 팀
      let scopeOrgIds: string[];
      if (effectiveEvalRole === 'EXEC_SUB' && userProfile.organizationId) {
        const ledOrgs = allOrgs.filter(o => o.leaderId === userProfile.id);
        const ledIds = ledOrgs.flatMap(o => getDescendantIds(o.id, allOrgs));
        const homeIds = getDescendantIds(userProfile.organizationId, allOrgs);
        scopeOrgIds = Array.from(new Set([...homeIds, ...ledIds]));
      } else if (detectedHQHead) {
        scopeOrgIds = [...new Set(hqOrgs.flatMap(o => getDescendantIds(o.id, allOrgs)))];
      } else {
        const ledTeams = allOrgs.filter(o => o.leaderId === userProfile.id);
        const ledIds = ledTeams.flatMap(o => getDescendantIds(o.id, allOrgs));
        // 소속 조직은 평가 권한이 있을 때만 넣는다 — 책임자가 비어 있어도 맡을 일이 없는 계정(평가 단위가 아닌 팀의 임원 역할)은 팀원과 같다.
        //  (방금 읽은 조직 목록으로 판정한다 — 서버 lib/eval-authz.ts 와 같은 기준)
        const homeInScope = homeUnset
          && getEffectiveEvalRole(userProfile.id, userProfile.role, userProfile.organizationId, allOrgs) !== 'MEMBER';
        scopeOrgIds = Array.from(new Set([...(homeInScope ? [userProfile.organizationId] : []), ...ledIds]));
      }

      const [allUsers, ...evalLists] = await Promise.all([
        getAllUsers(),
        ...scopeOrgIds.map(id => getIndividualEvaluationsByOrg(id, year)),
      ]);
      const evalList = evalLists.flat();
      const memberList = allUsers.filter(u => scopeOrgIds.includes(u.organizationId));
      // 본부장: MEMBER + TEAM_LEAD 모두, 일반 팀장: MEMBER 만
      const active = memberList.filter(u => {
        if (!u.isActive) return false;
        if (u.id === userProfile.id) return false;
        if (detectedHQHead) return u.role === 'MEMBER' || u.role === 'TEAM_LEAD';
        return u.role === 'MEMBER';
      });
      active.sort(compareUserByRoleHire); // 팀장 → 팀원, 동일 역할 입사일순
      setMembers(active);
      const ieMap: Record<string, IndividualEvaluation> = {};
      evalList.forEach(ie => { ieMap[ie.userId] = ie; });
      setIndivEvals(ieMap);
      // 팀 탭 — 멤버가 속한 leaf 조직들
      const memberOrgIds = new Set(active.map(m => m.organizationId));
      const leafOrgs = allOrgs
        .filter(o => memberOrgIds.has(o.id))
        .slice()
        .sort((a, b) => (a.displayOrder ?? 999) - (b.displayOrder ?? 999) || a.name.localeCompare(b.name, 'ko'));
      setTeamTabs(leafOrgs);
      setActiveTeamTabId(prev => leafOrgs.some(o => o.id === prev) ? prev : (leafOrgs[0]?.id ?? ''));
      } catch (e: any) {
        console.error('평가결과 로드 실패:', e);
        toast.error('평가결과를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [userProfile, year]);

  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-2xl space-y-3">
        <p className="text-sm text-gray-500">{year}년 {isHQHead ? '본부 산하 인원' : '소속 팀원'} 평가결과</p>
        {/* 팀 탭 (다중 팀 겸직 시) */}
        {teamTabs.length > 1 && (
          <div className="flex gap-1 border-b bg-white px-1 pt-1 overflow-x-auto">
            {teamTabs.map(o => (
              <button
                key={o.id}
                onClick={() => setActiveTeamTabId(o.id)}
                className={cn(
                  'px-4 py-2 text-sm font-medium rounded-t border-b-2 -mb-px transition-colors whitespace-nowrap',
                  activeTeamTabId === o.id ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700',
                )}
              >
                {o.name}
              </button>
            ))}
          </div>
        )}
        {(() => {
          const filteredMembers = teamTabs.length > 1
            ? members.filter(m => m.organizationId === activeTeamTabId)
            : members;
          return loading ? (
          <div className="space-y-2">
            {[1,2,3].map(i => <div key={i} className="h-14 animate-pulse rounded-xl bg-gray-100" />)}
          </div>
        ) : filteredMembers.length === 0 ? (
          <div className="py-16 text-center text-gray-400">{isHQHead ? '산하 인원이 없습니다.' : '소속 팀원이 없습니다.'}</div>
        ) : (<>{
          filteredMembers.map(member => {
            const ie = indivEvals[member.id];
            const isOpen = expanded[member.id] ?? false;
            // 공개 = HR 의 결과 공개 + 해당 인원 최종 확정. (기존: status==='PUBLISHED' 만 봤는데 이 상태를 기록하는 곳이 없어
            //  공개 후에도 전원 '비공개'로 표시됐음)
            const isPublished = periodPublished && (ie?.status === 'EXEC_CONFIRMED' || ie?.status === 'PUBLISHED');
            return (
              <div key={member.id} className="rounded-xl border bg-white overflow-hidden">
                <button
                  className="w-full flex items-center justify-between px-5 py-4 text-left hover:bg-gray-50 transition-colors"
                  onClick={() => setExpanded(p => ({ ...p, [member.id]: !isOpen }))}
                >
                  <div>
                    <p className="font-medium text-gray-900">{member.name}</p>
                    <p className="text-xs text-gray-400">{member.position}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    {isPublished && ie?.execGrade ? (
                      <span className={`rounded-full px-3 py-0.5 text-sm font-bold ${GRADE_LABELS[ie.execGrade]?.color}`}>
                        {ie.execGrade}등급
                      </span>
                    ) : (
                      <span className="text-xs text-gray-400 bg-gray-100 rounded-full px-2.5 py-0.5">
                        {isPublished ? '미확정' : '비공개'}
                      </span>
                    )}
                    {isOpen ? <ChevronUp className="h-4 w-4 text-gray-400" /> : <ChevronDown className="h-4 w-4 text-gray-400" />}
                  </div>
                </button>
                {isOpen && (
                  <div className="border-t px-5 py-4 space-y-3">
                    {!isPublished ? (
                      <p className="text-sm text-gray-400 flex items-center gap-2">
                        <Lock className="h-4 w-4" /> 아직 공개되지 않은 평가결과입니다.
                      </p>
                    ) : ie?.execGrade ? (
                      <>
                        <div className="flex items-center gap-3">
                          <span className="text-xs text-gray-500">최종 등급</span>
                          <span className={`rounded-full px-3 py-1 text-sm font-bold ${GRADE_LABELS[ie.execGrade]?.color}`}>
                            {GRADE_LABELS[ie.execGrade]?.label}
                          </span>
                        </div>
                        {ie.execComment && (
                          <div className="rounded-lg bg-gray-50 p-3 space-y-1">
                            <p className="text-xs font-medium text-gray-500">최종 평가 의견</p>
                            <p className="text-sm text-gray-700">{ie.execComment}</p>
                          </div>
                        )}
                      </>
                    ) : (
                      <p className="text-sm text-gray-400">평가등급이 아직 확정되지 않았습니다.</p>
                    )}
                  </div>
                )}
              </div>
            );
          })
        }</>);
        })()}
      </div>
    </div>
  );
}

// ── MEMBER / TEAM_LEAD 본인 결과 ──────────────────────────
function MemberResultView({
  standalone = true,
  year: yearProp,
}: {
  standalone?: boolean;
  year?: number;
}) {
  const { userProfile } = useAuth();
  const { activeYear } = useActiveYear();
  const YEAR_TABS = [activeYear, activeYear - 1, activeYear - 2] as const;
  const [selectedYear, setSelectedYear] = useState<number>(yearProp ?? activeYear);
  const [isPublished, setIsPublished] = useState(false);
  const [eval_, setEval] = useState<IndividualEvaluation | null>(null);
  const [orgEval, setOrgEval] = useState<OrganizationEvaluation | null>(null);
  const [orgPublished, setOrgPublished] = useState(false);
  const [loading, setLoading] = useState(true);

  // yearProp이 외부에서 변경되면(팀장 연도탭) 동기화
  useEffect(() => {
    if (yearProp !== undefined) setSelectedYear(yearProp);
  }, [yearProp]);

  useEffect(() => {
    async function load() {
      if (!userProfile) return;
      setLoading(true);
      try {
      const periodSnap = await getDoc(doc(db, 'evaluationPeriods', `${selectedYear}`));
      const published = periodSnap.exists() ? periodSnap.data().isPublished : false;
      setIsPublished(published);

      // §6-1(2026-06-12 개정): 조직평가등급은 HR마스터/CEO 의 '조직평가결과 공개' 이후에만 노출
      // 개인평가등급은 evaluationPeriods.isPublished 일 때만 노출
      const [orgPublished, orgEvals, allOrgs] = await Promise.all([
        getOrgEvalPublish(selectedYear),
        getOrgEvaluations(selectedYear),
        getOrganizations(),
      ]);
      const approvedEvalByOrg = new Map(
        orgEvals.filter(e => e.status === 'APPROVED').map(e => [e.organizationId, e]),
      );
      // 1차: 부모 체인 따라 올라가며 평가 단위(체크된 본부·부문) 우선
      let cur: Organization | undefined = allOrgs.find(o => o.id === userProfile.organizationId);
      let chosen: OrganizationEvaluation | undefined;
      while (cur) {
        if ((cur.type === 'DIVISION' && cur.isEvalUnit !== false) || cur.isEvalUnit === true) {
          const ev = approvedEvalByOrg.get(cur.id);
          if (ev) { chosen = ev; break; }
        }
        cur = cur.parentId ? allOrgs.find(o => o.id === cur!.parentId) : undefined;
      }
      // fallback: DIVISION 매칭 없으면 가장 가까운 상위(또는 자기) 평가
      if (!chosen) {
        let walk: Organization | undefined = allOrgs.find(o => o.id === userProfile.organizationId);
        while (walk) {
          const ev = approvedEvalByOrg.get(walk.id);
          if (ev) { chosen = ev; break; }
          walk = walk.parentId ? allOrgs.find(o => o.id === walk!.parentId) : undefined;
        }
      }
      // 공개 전에는 조직등급 '값'은 미노출 (§6-1) — 다만 공개여부(orgPublished)로 플레이스홀더 카드는 표시
      setOrgPublished(orgPublished);
      setOrgEval(orgPublished ? (chosen ?? null) : null);

      // 개인평가는 published 일 때만 표시
      if (published) {
        const result = await getIndividualEvaluation(userProfile.id, selectedYear);
        setEval(result);
      } else {
        setEval(null);
      }
      } catch (e: any) {
        console.error('평가결과 로드 실패:', e);
        toast.error('평가결과를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.');
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [userProfile, selectedYear]);

  const isFinal = eval_?.status === 'EXEC_CONFIRMED' || eval_?.status === 'PUBLISHED';

  if (loading) {
    return (
      <div className={standalone ? 'flex flex-col h-full' : 'flex-1 flex items-center justify-center'}>
        {standalone && <Header title="평가결과 확인" />}
        {standalone && (
          <YearTabBar selectedYear={selectedYear} yearTabs={YEAR_TABS} onChange={setSelectedYear} />
        )}
        <div className="flex-1 flex items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
        </div>
      </div>
    );
  }

  return (
    <div className={standalone ? 'flex flex-col h-full' : 'flex-1 overflow-y-auto'}>
      {standalone && <Header title="평가결과 확인" />}
      {standalone && (
        <YearTabBar selectedYear={selectedYear} yearTabs={YEAR_TABS} onChange={setSelectedYear} />
      )}
      <div className="flex-1 overflow-y-auto p-6 max-w-3xl space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
          {/* 조직 평가등급 — '조직평가결과 공개' 후에만 등급 노출. 공개 전/확정 전에는 플레이스홀더 카드. */}
          {!orgPublished ? (
            <div className="rounded-xl border bg-white p-8 flex flex-col items-center gap-3 text-center">
              <Lock className="h-10 w-10 text-gray-300" />
              <p className="text-sm font-semibold text-gray-500">조직 평가 결과는 아직 공개되지 않았습니다.</p>
              <p className="text-sm text-gray-400">HR관리자가 공개하면 이곳에서 확인할 수 있습니다.</p>
            </div>
          ) : orgEval ? (
            <div className="rounded-xl border bg-white p-5 space-y-3">
              <h2 className="font-semibold text-gray-900">조직 평가등급</h2>
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-500">소속 조직 등급</span>
                <span className={`rounded-full px-4 py-1 text-sm font-bold ${GRADE_LABELS[orgEval.grade]?.color}`}>
                  {GRADE_LABELS[orgEval.grade]?.label}
                </span>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border bg-white p-5 space-y-1">
              <h2 className="font-semibold text-gray-900">조직 평가등급</h2>
              <p className="text-sm text-gray-400">조직 평가등급이 아직 확정되지 않았습니다.</p>
            </div>
          )}

          {/* 개인 평가결과 — HR 일괄 공개 후에만 노출 */}
          {!isPublished ? (
            <div className="rounded-xl border bg-white p-8 flex flex-col items-center gap-3 text-center">
              <Lock className="h-10 w-10 text-gray-300" />
              <p className="text-sm font-semibold text-gray-500">개인 평가 결과는 아직 공개되지 않았습니다.</p>
              <p className="text-sm text-gray-400">HR관리자가 공개하면 이곳에서 확인할 수 있습니다.</p>
            </div>
          ) : !eval_ ? (
            <div className="rounded-xl border bg-white p-8 flex flex-col items-center gap-3 text-center">
              <CheckCircle2 className="h-10 w-10 text-gray-300" />
              <p className="font-semibold text-gray-500">개인 평가 결과가 없습니다.</p>
            </div>
          ) : (
            <div className="rounded-xl border bg-white p-6 space-y-4">
              <h2 className="font-semibold text-gray-900">{selectedYear}년 개인 평가결과</h2>
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-500">최종 평가등급</span>
                {/* 최종 확정(EXEC_CONFIRMED/PUBLISHED)된 등급만 표시 — 배정만 되고 확정 전인 등급은 결과가 아니다 */}
                {isFinal && eval_.execGrade ? (
                  <span className={`rounded-full px-4 py-1 text-sm font-bold ${GRADE_LABELS[eval_.execGrade]?.color}`}>
                    {GRADE_LABELS[eval_.execGrade]?.label}
                  </span>
                ) : (
                  <span className="text-sm text-gray-400">미확정</span>
                )}
              </div>
              {isFinal && eval_.execComment && (
                <div className="rounded-lg bg-gray-50 p-4 space-y-1">
                  <p className="text-xs font-medium text-gray-500">최종 평가 의견</p>
                  <p className="text-sm text-gray-700">{eval_.execComment}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
