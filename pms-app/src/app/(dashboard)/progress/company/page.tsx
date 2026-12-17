'use client';

/**
 * 전사 업무추진현황
 * 접근: MEMBER, TEAM_LEAD, EXECUTIVE, CEO 모두
 * 표시:
 *  - 부문/공장(DIVISION)별 연간목표 + 그 산하 팀장·팀원의 핵심목표(추진중·완료) 리스트
 *  - 혁신활동: 스마트 프로젝트 / TDS (HR 입력)
 *  - 세부내용은 노출하지 않음 (제목·소유자·진행률·상태)
 *  - 대내외비(혁신활동)는 제목을 CONFIDENTIAL 로 표기
 */

import { useEffect, useMemo, useState } from 'react';
import {
  getOrganizations,
  getAllUsers,
  getAllGoalsByYear,
  getAllOrgAnnualGoals,
  listInnovationActivities,
  listAllInnovationActivities,
} from '@/lib/firestore';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { useAuth } from '@/contexts/AuthContext';
import { useEscToClose } from '@/hooks/useEscToClose';
import Header from '@/components/layout/Header';
import AuthGuard from '@/components/layout/AuthGuard';
import { cn } from '@/lib/utils';
import { compareOrgByDisplayOrder } from '@/lib/approval-filters';
import { getPmIds, getPerformerIds } from '@/lib/innovation';
import { ChevronDown, ChevronLeft, ChevronRight, Lightbulb, FileText, Target, Lock, X, Search } from 'lucide-react';
import type {
  Organization, User, Goal, AnnualGoal, InnovationActivity,
} from '@/types';

export default function CompanyProgressPage() {
  return (
    <AuthGuard allowedRoles={['MEMBER', 'TEAM_LEAD', 'EXECUTIVE', 'CEO']}>
      <div className="flex flex-col h-full">
        <Header title="전사 업무추진현황" />
        <CompanyProgressBody />
      </div>
    </AuthGuard>
  );
}

/**
 * 페이지 본문 — CEO 대시보드에서도 재사용
 * `withHeader` 옵션이 false 면 헤더 없이 본문만 렌더 (대시보드 임베드용)
 */
export function CompanyProgressBody({ embedded = false }: { embedded?: boolean } = {}) {
  return <Content embedded={embedded} />;
}

function Content({ embedded = false }: { embedded?: boolean }) {
  const { activeYear } = useActiveYear();
  const { userProfile } = useAuth();
  // 최고관리자(CEO) 는 대내외비도 정상 노출
  const revealConfidential = userProfile?.role === 'CEO';
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [annualGoals, setAnnualGoals] = useState<AnnualGoal[]>([]);
  const [innovations, setInnovations] = useState<InnovationActivity[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // 부문 카드에서 완료/추진중 클릭 시 뜨는 팝업(화면 스크롤 이동 없이 오버레이로 표시).
  const [popup, setPopup] = useState<{ label: string; cat: 'done' | 'ongoing'; goals: Goal[] } | null>(null);
  useEscToClose(!!popup, () => setPopup(null));
  const [showInnovHistory, setShowInnovHistory] = useState(false); // 혁신활동 연도별 내역 팝업
  // 전사 '완료 항목 있음' 신규 배지 — 입장 직전 '마지막 확인시각' 스냅샷(이번 방문 동안 유지). 사이드바가 입장 시 now 로 갱신.
  const doneSeenAt = useMemo(() => {
    if (typeof window === 'undefined' || !userProfile) return 0;
    return Number(localStorage.getItem(`seenProgressDone_${userProfile.id}`) ?? 0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile?.id]);
  const isNewDone = (g: Goal) => g.status === 'COMPLETED' && !!g.completedAt && g.completedAt.getTime() > doneSeenAt;

  useEffect(() => {
    setLoading(true);
    (async () => {
      const [o, u, g, ag, inv] = await Promise.all([
        getOrganizations(),
        getAllUsers(),
        getAllGoalsByYear(activeYear),
        getAllOrgAnnualGoals(activeYear),
        listInnovationActivities(activeYear),
      ]);
      setOrgs(o);
      setUsers(u);
      setGoals(g);
      setAnnualGoals(ag);
      setInnovations(inv);
      setLoading(false);
    })().catch(() => setLoading(false));
  }, [activeYear]);

  const usersById = useMemo(() => new Map(users.map(u => [u.id, u])), [users]);
  const orgsById = useMemo(() => new Map(orgs.map(o => [o.id, o])), [orgs]);

  // 팝업 목표 행 렌더러 — 제목·진행률·진행막대를 눈에 띄게 표시
  const goalRow = (g: Goal) => {
    const ownerOrg = orgsById.get(g.organizationId);
    const masked = g.isConfidential && !revealConfidential;
    const titleText = masked ? 'CONFIDENTIAL (대내외비)' : g.title;
    const pct = Math.max(0, Math.min(100, g.progress ?? 0));
    const done = g.status === 'COMPLETED';
    return (
      <div key={g.id} className="px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <p className={cn('text-sm font-semibold leading-snug break-words flex items-center gap-1.5 flex-1 min-w-0', masked ? 'text-red-600' : 'text-gray-900')}>
            {g.isConfidential && <Lock className="h-3.5 w-3.5 shrink-0" />}
            {titleText}
          </p>
          <span className={cn('text-base font-bold tabular-nums shrink-0', done ? 'text-green-600' : 'text-blue-600')}>{pct}%</span>
        </div>
        <div className="mt-2 h-2 rounded-full bg-gray-100 overflow-hidden">
          <div className={cn('h-full rounded-full transition-all', done ? 'bg-green-500' : 'bg-blue-500')} style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1.5 flex items-center justify-between gap-2">
          <p className="text-[11px] text-gray-400 truncate">{ownerOrg?.name ?? '—'}</p>
          <span className={cn('text-[10px] font-semibold px-1.5 py-0.5 rounded-full shrink-0', done ? 'bg-green-100 text-green-700' : 'bg-blue-100 text-blue-700')}>
            {done ? '완료' : '추진중'}
          </span>
        </div>
      </div>
    );
  };

  // 부문/공장 목록 — DIVISION 우선, 없으면 최상위 (COMPANY 의 자식) 비-COMPANY 조직
  const divisions = useMemo(() => {
    const divList = orgs.filter(o => o.type === 'DIVISION');
    if (divList.length > 0) {
      return divList.sort(compareOrgByDisplayOrder);
    }
    // fallback: 부문 등록이 없는 환경에서는 최상위(부모가 COMPANY 이거나 없는) 비-COMPANY 조직을 사용
    const companyIds = new Set(orgs.filter(o => o.type === 'COMPANY').map(o => o.id));
    return orgs
      .filter(o => o.type !== 'COMPANY' && (!o.parentId || companyIds.has(o.parentId)))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [orgs]);

  // 부문/공장별 descendant orgIds
  function descendantOrgIds(rootId: string): string[] {
    const ids: string[] = [rootId];
    for (const c of orgs.filter(o => o.parentId === rootId)) {
      ids.push(...descendantOrgIds(c.id));
    }
    return ids;
  }

  // 부문별 핵심목표 — 임원 승인 이후(APPROVED/IN_PROGRESS/COMPLETED) 모두 표시. 세부 내용은 제외.
  // 공동 수행자가 다른 부문 소속이면 그 부문에서도 동일 목표가 노출됨 (relatedOrgIds 활용).
  function goalsForDivision(divId: string): Goal[] {
    const scopeIds = new Set(descendantOrgIds(divId));
    const VISIBLE = new Set(['APPROVED', 'IN_PROGRESS', 'COMPLETED']);
    return goals
      .filter(g => {
        if (!VISIBLE.has(g.status) || g.trashedAt || g.softDeletedAt) return false;
        if (scopeIds.has(g.organizationId)) return true;
        // relatedOrgIds 매칭 — 공동 수행자 소속 조직 포함
        if ((g.relatedOrgIds ?? []).some(orgId => scopeIds.has(orgId))) return true;
        return false;
      })
      // 완료된 업무를 상단으로 → 그 외(추진중)는 그 아래, 동일 그룹 내 제목순
      .sort((a, b) => {
        const ac = a.status === 'COMPLETED' ? 0 : 1;
        const bc = b.status === 'COMPLETED' ? 0 : 1;
        if (ac !== bc) return ac - bc;
        return a.title.localeCompare(b.title);
      });
  }

  function annualGoalForOrg(orgId: string): AnnualGoal | undefined {
    return annualGoals.find(g => g.organizationId === orgId);
  }
  // 조직목표(연간목표) 주제 목록 — 신규 스키마(subject/detail) 우선, 구버전 content 호환.
  function subjectsForOrg(orgId: string): string[] {
    const ag = annualGoalForOrg(orgId);
    if (!ag) return [];
    if (ag.items && ag.items.length > 0) return ag.items.map(it => it.subject ?? it.content ?? '').filter(Boolean);
    return ag.content ? [ag.content] : [];
  }
  // 조직목표가 등록된 부문/공장만 노출 (#1: 조직목표 비어있으면 조직 자체를 표시하지 않음)
  const shownDivisions = useMemo(
    () => divisions.filter(d => subjectsForOrg(d.id).length > 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [divisions, annualGoals],
  );

  return (
    <div className={embedded ? '' : 'flex-1 overflow-y-auto'}>
      <div className={cn('space-y-6', embedded ? '' : 'p-6 max-w-6xl')}>
        <p className="text-xs text-gray-400">{activeYear}년 · 세부 내용은 공유되지 않습니다. (목표명·팀·상태만 표시)</p>

        {/* ── 1. 혁신활동 (최상단) ────────────────────────────── */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Lightbulb className="h-5 w-5 text-orange-500" />
            <h3 className="font-semibold text-gray-900">혁신활동</h3>
            <button
              onClick={() => setShowInnovHistory(true)}
              title="연도별 추진 내역 보기"
              className="ml-1 inline-flex items-center justify-center rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-orange-600 transition-colors"
            >
              <Search className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3">
            {/* 스마트 프로젝트 — 전체 폭, 접기 가능 */}
            {(() => {
              const spOpen = expanded['__sp'] ?? false;
              const list = innovations.filter(i => i.type === 'SMART_PROJECT');
              return (
                <div className="rounded-xl border bg-white overflow-hidden">
                  <button
                    onClick={() => setExpanded(p => ({ ...p, __sp: !spOpen }))}
                    className="w-full px-4 py-2.5 bg-orange-50 border-b flex items-center gap-2 hover:bg-orange-100/70 transition-colors"
                  >
                    <span className="text-sm font-semibold text-orange-700">스마트 프로젝트</span>
                    <span className="text-xs text-orange-500">{list.length}건</span>
                    <ChevronDown className={cn('h-4 w-4 text-orange-400 ml-auto shrink-0 transition-transform', !spOpen && '-rotate-90')} />
                  </button>
                  {spOpen && (loading
                    ? <div className="p-4 space-y-2">{[1,2].map(i => <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />)}</div>
                    : list.length === 0
                      ? <p className="px-4 py-6 text-center text-sm text-gray-400">등록된 항목이 없습니다.</p>
                      : <div className="divide-y">{list.map(it => (
                          <InnovationRow key={it.id} item={it} usersById={usersById} revealConfidential={revealConfidential} />
                        ))}</div>
                  )}
                </div>
              );
            })()}

            {/* TDS — 스마트 프로젝트 아래, 2열 배치, 접기 가능 */}
            {(() => {
              const tdsOpen = expanded['__tds'] ?? false;
              const list = innovations.filter(i => i.type === 'TDS');
              return (
                <div className="rounded-xl border bg-white overflow-hidden">
                  <button
                    onClick={() => setExpanded(p => ({ ...p, __tds: !tdsOpen }))}
                    className="w-full px-4 py-2.5 bg-purple-50 border-b flex items-center gap-2 hover:bg-purple-100/70 transition-colors"
                  >
                    <FileText className="h-4 w-4 text-purple-600 shrink-0" />
                    <span className="text-sm font-semibold text-purple-700">TDS</span>
                    <span className="text-xs text-purple-500">{list.length}건</span>
                    <ChevronDown className={cn('h-4 w-4 text-purple-400 ml-auto shrink-0 transition-transform', !tdsOpen && '-rotate-90')} />
                  </button>
                  {tdsOpen && (loading
                    ? <div className="p-4 space-y-2">{[1,2].map(i => <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />)}</div>
                    : list.length === 0
                      ? <p className="px-4 py-6 text-center text-sm text-gray-400">등록된 항목이 없습니다.</p>
                      : <div className="p-3 grid grid-cols-1 md:grid-cols-2 gap-2">{list.map(it => (
                          <div key={it.id} className="rounded-lg border bg-gray-50/50">
                            <InnovationRow item={it} usersById={usersById} revealConfidential={revealConfidential} compact />
                          </div>
                        ))}</div>
                  )}
                </div>
              );
            })()}
          </div>
        </section>

        {/* ── 2. 부문/공장별 업무목표추진현황 ─────────────────── */}
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Target className="h-5 w-5 text-blue-600" />
            <h3 className="font-semibold text-gray-900">부문/공장별 업무목표추진현황</h3>
          </div>
          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">{[1,2,3].map(i => <div key={i} className="h-40 animate-pulse rounded-xl bg-gray-100" />)}</div>
          ) : shownDivisions.length === 0 ? (
            <p className="text-center text-sm text-gray-400 py-8 rounded-xl border bg-white">조직목표가 등록된 부문/공장이 없습니다.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 items-stretch">
              {shownDivisions.map((div) => {
                const subjects = subjectsForOrg(div.id);
                const divGoals = goalsForDivision(div.id);
                const doneGoals = divGoals.filter(g => g.status === 'COMPLETED');
                const ongoingGoals = divGoals.filter(g => g.status !== 'COMPLETED');
                const newDoneCount = doneGoals.filter(isNewDone).length;
                return (
                  <div key={div.id} className={cn('rounded-xl border bg-white overflow-hidden h-full flex flex-col', newDoneCount > 0 && 'ring-2 ring-green-300')}>
                    {/* 상단: 부문명 + 조직목표 주제 */}
                    <div className="px-4 py-3 space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold text-gray-900 truncate">{div.name}</p>
                        {newDoneCount > 0 && (
                          <span className="shrink-0 inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-bold text-green-700" title="확인하지 않은 새 완료 항목">
                            <span className="h-1.5 w-1.5 rounded-full bg-green-500" />새 완료 {newDoneCount}
                          </span>
                        )}
                      </div>
                      {subjects.map((s, idx) => (
                        <p key={idx} className="text-xs font-medium text-blue-800 leading-snug break-words">· {s}</p>
                      ))}
                    </div>

                    {/* 하단 고정 블록: 완료/추진중 2구역 버튼 — 클릭 시 팝업으로 해당 목표 현황 표시 */}
                    <div className="mt-auto grid grid-cols-2 border-t divide-x">
                      <button
                        onClick={() => setPopup({ label: `${div.name} · 완료`, cat: 'done', goals: doneGoals })}
                        className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-green-700 hover:bg-green-50 transition-colors"
                      >
                        완료 <span className="tabular-nums">{doneGoals.length}</span>
                      </button>
                      <button
                        onClick={() => setPopup({ label: `${div.name} · 추진중`, cat: 'ongoing', goals: ongoingGoals })}
                        className="flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 transition-colors"
                      >
                        추진중 <span className="tabular-nums">{ongoingGoals.length}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 완료/추진중 업무현황 팝업 — 화면 중앙 오버레이(페이지 스크롤 이동 없음) */}
      {popup && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPopup(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[80vh] overflow-hidden flex flex-col"
            onClick={e => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b flex items-center justify-between shrink-0">
              <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
                <span className={cn('w-2 h-2 rounded-full', popup.cat === 'done' ? 'bg-green-500' : 'bg-blue-500')} />
                {popup.label}
                <span className="text-gray-400 font-normal tabular-nums">({popup.goals.length})</span>
              </h2>
              <button onClick={() => setPopup(null)} className="rounded-lg p-1.5 hover:bg-gray-100 text-gray-500">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">
              {popup.goals.length === 0
                ? <p className="px-4 py-10 text-center text-xs text-gray-400">{popup.cat === 'done' ? '완료된 목표가 없습니다.' : '추진 중인 목표가 없습니다.'}</p>
                : <div className="divide-y">{popup.goals.map(goalRow)}</div>}
            </div>
          </div>
        </div>
      )}

      {/* 혁신활동 연도별 추진 내역 팝업 — 혁신활동 관리와 동일 데이터(listInnovationActivities) 연결 */}
      {showInnovHistory && (
        <InnovationHistoryModal
          activeYear={activeYear}
          usersById={usersById}
          revealConfidential={revealConfidential}
          onClose={() => setShowInnovHistory(false)}
        />
      )}
    </div>
  );
}

// ── 혁신활동 연도별 내역 모달 ──────────────────────────────
function InnovationHistoryModal({
  activeYear, usersById, revealConfidential, onClose,
}: {
  activeYear: number;
  usersById: Map<string, User>;
  revealConfidential: boolean;
  onClose: () => void;
}) {
  const [allItems, setAllItems] = useState<InnovationActivity[] | null>(null); // 전체 연도(혁신활동 관리와 동일 소스)
  const [year, setYear] = useState<number | null>(null);
  const [winStart, setWinStart] = useState(0); // 연도 탭 3개년 창의 시작 인덱스
  const [q, setQ] = useState('');
  const PAGE = 3;
  useEscToClose(true, onClose);

  useEffect(() => {
    let alive = true;
    listAllInnovationActivities()
      .then(list => { if (alive) setAllItems(list); })
      .catch(() => { if (alive) setAllItems([]); });
    return () => { alive = false; };
  }, []);

  const loading = allItems == null;
  // 데이터가 존재하는 연도만 탭으로 — 최신순. 데이터 없으면 올해만.
  const years = useMemo(() => {
    const ys = [...new Set((allItems ?? []).map(i => i.year).filter((y): y is number => typeof y === 'number'))].sort((a, b) => b - a);
    return ys.length ? ys : [activeYear];
  }, [allItems, activeYear]);
  // 기본 선택 = 올해(데이터 있으면) 아니면 가장 최근 연도. 창도 선택 연도가 보이는 3개년 블록으로.
  useEffect(() => {
    if (year == null && years.length) {
      const def = years.includes(activeYear) ? activeYear : years[0];
      setYear(def);
      setWinStart(Math.floor(years.indexOf(def) / PAGE) * PAGE);
    }
  }, [years, year, activeYear]);

  const curYear = year ?? activeYear;
  const query = q.trim().toLowerCase();
  const matchTitle = (it: InnovationActivity) => {
    if (!query) return true;
    const name = (it.isConfidential && !revealConfidential) ? 'CONFIDENTIAL' : it.name; // 대내외비는 표시명 기준(원제목 미노출)
    return (name ?? '').toLowerCase().includes(query);
  };
  const list = (allItems ?? []).filter(i => i.year === curYear && matchTitle(i));
  const sp = list.filter(i => i.type === 'SMART_PROJECT');
  const tds = list.filter(i => i.type === 'TDS');

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[85vh] overflow-hidden flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-3.5 border-b flex items-center justify-between shrink-0">
          <h2 className="text-sm font-bold text-gray-900 flex items-center gap-2">
            <Lightbulb className="h-4 w-4 text-orange-500" /> 혁신활동 추진 내역
          </h2>
          <button onClick={onClose} className="rounded-lg p-1.5 hover:bg-gray-100 text-gray-500"><X className="h-4 w-4" /></button>
        </div>
        {/* 연도 탭 — 3개년씩 창으로, 양쪽 화살표로 이동(한 번에 3개년) */}
        <div className="flex items-center gap-2 px-5 py-2.5 border-b bg-gray-50 shrink-0">
          <button
            disabled={winStart === 0}
            onClick={() => setWinStart(s => Math.max(0, s - PAGE))}
            title="최근 연도"
            className="shrink-0 rounded-lg p-1 text-gray-500 hover:bg-gray-200 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <div className="flex items-center gap-2 flex-1 justify-center">
            {years.slice(winStart, winStart + PAGE).map(y => (
              <button key={y} onClick={() => setYear(y)}
                className={cn('px-3 py-1 rounded-full text-xs font-medium transition-colors',
                  curYear === y ? 'bg-blue-600 text-white' : 'bg-white border border-gray-200 text-gray-500 hover:border-gray-300')}>
                {y}년
              </button>
            ))}
          </div>
          <button
            disabled={winStart + PAGE >= years.length}
            onClick={() => setWinStart(s => Math.min(Math.max(0, Math.floor((years.length - 1) / PAGE) * PAGE), s + PAGE))}
            title="이전 연도"
            className="shrink-0 rounded-lg p-1 text-gray-500 hover:bg-gray-200 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        {/* 제목 검색 */}
        <div className="px-5 py-2.5 border-b shrink-0">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
            <input
              value={q}
              onChange={e => setQ(e.target.value)}
              placeholder="제목 검색"
              className="w-full rounded-lg border border-gray-200 bg-white pl-8 pr-8 py-1.5 text-sm placeholder:text-gray-400 focus:outline-none focus:ring-2 focus:ring-blue-200 focus:border-blue-300"
            />
            {q && (
              <button onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-gray-400 hover:text-gray-600">
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading ? (
            <div className="space-y-2">{[1, 2, 3].map(i => <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />)}</div>
          ) : (
            <>
              {/* 스마트 프로젝트 */}
              <div>
                <div className="flex items-center gap-1.5 mb-1.5 px-1">
                  <span className="text-xs font-semibold text-orange-700">스마트 프로젝트</span>
                  <span className="text-[11px] text-orange-400">{sp.length}건</span>
                </div>
                <div className="rounded-lg border divide-y overflow-hidden">
                  {sp.length === 0
                    ? <p className="px-4 py-5 text-center text-xs text-gray-400">{query ? '검색 결과가 없습니다.' : '등록된 항목이 없습니다.'}</p>
                    : sp.map(it => <InnovationRow key={it.id} item={it} usersById={usersById} revealConfidential={revealConfidential} />)}
                </div>
              </div>
              {/* TDS */}
              <div>
                <div className="flex items-center gap-1.5 mb-1.5 px-1">
                  <FileText className="h-3.5 w-3.5 text-purple-600" />
                  <span className="text-xs font-semibold text-purple-700">TDS</span>
                  <span className="text-[11px] text-purple-400">{tds.length}건</span>
                </div>
                <div className="rounded-lg border divide-y overflow-hidden">
                  {tds.length === 0
                    ? <p className="px-4 py-5 text-center text-xs text-gray-400">{query ? '검색 결과가 없습니다.' : '등록된 항목이 없습니다.'}</p>
                    : tds.map(it => <InnovationRow key={it.id} item={it} usersById={usersById} revealConfidential={revealConfidential} />)}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function InnovationRow({ item, usersById, revealConfidential = false, compact = false }: { item: InnovationActivity; usersById: Map<string, User>; revealConfidential?: boolean; compact?: boolean }) {
  const masked = item.isConfidential && !revealConfidential;
  const displayName = masked ? 'CONFIDENTIAL' : item.name;
  return (
    <div className={cn('flex items-start gap-3', compact ? 'px-3 py-2 gap-2' : 'px-4 py-2.5')}>
      <span className={cn(
        'font-bold rounded-full shrink-0',
        compact ? 'text-[10px] px-1.5 py-0.5' : 'text-xs px-2 py-0.5',
        item.status === 'COMPLETED' ? 'bg-green-100 text-green-700'
          : item.status === 'DROPPED' ? 'bg-gray-200 text-gray-600'
          : 'bg-blue-100 text-blue-700',
      )}>
        {item.status === 'COMPLETED' ? '완료' : item.status === 'DROPPED' ? 'Drop' : '추진중'}
      </span>
      <div className="flex-1 min-w-0">
        <p className={cn(
          'font-medium flex items-center gap-1.5',
          compact ? 'text-xs leading-snug break-words' : 'text-sm',
          masked ? 'text-red-600' : 'text-gray-900',
        )}>
          {item.isConfidential && <Lock className={compact ? 'h-3 w-3 shrink-0' : 'h-3.5 w-3.5'} />}
          {displayName}
        </p>
        <p className={cn('text-gray-400 mt-0.5', compact ? 'text-[10px]' : 'text-xs')}>
          {item.type === 'SMART_PROJECT' ? (
            <>
              PM: {getPmIds(item).map(id => usersById.get(id)?.name).filter(Boolean).join(', ') || '—'}
              {(item.memberIds?.length ?? 0) > 0 && ` · 팀원 ${(item.memberIds ?? []).length}명`}
            </>
          ) : (
            <>
              수행자: {getPerformerIds(item).map(id => usersById.get(id)?.name).filter(Boolean).join(', ') || '—'}
              {' · '}지시자: {usersById.get(item.instructorId ?? '')?.name ?? '—'}
            </>
          )}
        </p>
      </div>
    </div>
  );
}
