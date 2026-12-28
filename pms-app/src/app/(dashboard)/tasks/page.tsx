'use client';

import { toCarriedItem, carryableWillDo } from '@/lib/weekly-carry';
import { listMajorGeneral, MAX_MAJOR_GENERAL } from '@/lib/major-general';
import { applyWeeklyOps, EMPTY_WEEKLY_BODY, type WeeklyOp, type WeeklyBody, type WeeklySection } from '@/lib/weekly-ops';
import { useEffect, useState, useRef, useCallback, Fragment } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import {
  getTeamWeeklyTask,
  getWeeklyTasksByMembersAndYear,
  applyTeamWeeklyOps,
  getScopeTeamWeeklyTasksByYear,
  carryTeamWeeklyIfMissing,
  syncNextWeekCarried,
  subscribeTeamWeeklyTask,
  addLeadComment,
  updateLeadComment,
  deleteLeadComment,
  syncWeeklyGoalProgress,
  getGoalsByOrganization,
  getGoalsByUser,
  upsertCollabTFItem,
  getAllUsers,
  getOrganizations,
  updateGoal,
} from '@/lib/firestore';
import Header from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { cn, shiftEnterSubmit } from '@/lib/utils';
import {
  ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Plus, Trash2, Pencil, Star, Printer, Save, Lock, GripVertical, Info,
} from 'lucide-react';
import { toast } from 'sonner';
import { findDescendantIds } from '@/components/goals/OrgGoalTree';
import { getMyScopeOrgIds } from '@/lib/approval-filters';
import { simpleEvalOrgIds } from '@/lib/simple-eval';
import SimpleEvalGate from '@/components/simple-eval/SimpleEvalGate';
import type {
  WeeklyTask, SimpleTaskItem, LeadCommentEntry, User, Organization, Goal,
} from '@/types';

// 핵심업무목표 연계 대상 — 승인된 활성 목표
const WEEKLY_GOAL_STATUSES = new Set(['APPROVED', 'IN_PROGRESS']);

// ── 주차 유틸 ──────────────────────────────────────────────
function getISOWeek(date: Date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return { year: d.getUTCFullYear(), week: Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7) };
}
// 1차 베타 한시 조치 — 이 시점까지는 지난 주 주간업무보고도 작성·수정 허용(주 토요일 이후 잠금 해제).
// 베타 종료 후엔 기존대로 해당 주 토요일 이후 본문 잠금으로 복귀.
const BETA_PAST_EDIT_UNTIL = new Date('2026-09-10T23:59:59+09:00');
function isBetaPastEditOpen(): boolean {
  return new Date() <= BETA_PAST_EDIT_UNTIL;
}

function getWeekRange(year: number, week: number) {
  const jan4 = new Date(year, 0, 4);
  const jan4Day = (jan4.getDay() + 6) % 7;
  const monday = new Date(jan4);
  monday.setDate(jan4.getDate() - jan4Day + (week - 1) * 7);
  monday.setHours(0, 0, 0, 0);
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  sunday.setHours(23, 59, 59, 999);
  return { start: monday, end: sunday };
}
function fmtDate(d: Date) {
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}
function prevWeek(year: number, week: number) {
  if (week === 1) { const l = getISOWeek(new Date(year - 1, 11, 28)); return { year: year - 1, week: l.week }; }
  return { year, week: week - 1 };
}
function nextWeek(year: number, week: number) {
  const l = getISOWeek(new Date(year, 11, 28));
  if (week >= l.week) return { year: year + 1, week: 1 };
  return { year, week: week + 1 };
}
// n주 점프(연·주 경계 안전) — '«' / '»' 네비게이션용
function jumpWeeks(year: number, week: number, delta: number) {
  let cur = { year, week };
  const step = delta < 0 ? prevWeek : nextWeek;
  for (let i = 0; i < Math.abs(delta); i++) cur = step(cur.year, cur.week);
  return cur;
}

// ── 빈 간단 아이템 ─────────────────────────────────────────
const EMPTY_SIMPLE = (): Omit<SimpleTaskItem, 'id'> => ({ title: '', content: '' });
// 목표 연결 해제 — 연도 활성 전 주차(예: 전환 전 2027년 1월)는 일반업무만 다루므로 goalId·참여인원 제거
const asGeneral = (i: SimpleTaskItem): SimpleTaskItem => {
  const c = { ...i };
  delete c.goalId;
  delete c.participantIds;
  return c;
};

// ── 메인 라우터 ────────────────────────────────────────────
export default function TasksPage() {
  const { userProfile } = useAuth();
  if (!userProfile) return null;
  if (userProfile.role === 'EXECUTIVE') return <OrgTasksView allOrgs={false} />;
  if (userProfile.role === 'CEO') return <OrgTasksView allOrgs />;
  // 간편평가 대상자는 주간업무보고를 쓰지 않는다 — 열기만 해도 그 주 문서가 만들어지므로 화면을 그리지 않는다
  return <SimpleEvalGate title="주간업무보고"><MemberTasksPage /></SimpleEvalGate>;
}

// ── 팀원 / 팀장 페이지 ─────────────────────────────────────
function MemberTasksPage() {
  const { userProfile } = useAuth();
  const { isYearLocked } = useActiveYear();
  const [tab, setTab] = useState<'my' | 'team'>('my');
  const today = getISOWeek(new Date());
  const [year, setYear] = useState(today.year);
  const [week, setWeek] = useState(today.week);
  const locked = isYearLocked(year);
  const { start, end } = getWeekRange(year, week);
  const isCurrentWeek = year === today.year && week === today.week;
  // 산하 '다른 팀'(본인 팀 제외) — 있을 때만 '팀 업무 현황' 탭 노출
  const [orgsAll, setOrgsAll] = useState<Organization[]>([]);
  const [otherTeams, setOtherTeams] = useState<Organization[]>([]);

  useEffect(() => {
    if (!userProfile) return;
    (async () => {
      const allOrgs = await getOrganizations();
      const scopeIds = getMyScopeOrgIds(userProfile.id, userProfile.role, userProfile.organizationId, allOrgs);
      const scopeSet = new Set(scopeIds);
      const leaves = allOrgs
        .filter(o => scopeSet.has(o.id) && o.id !== userProfile.organizationId) // 본인 팀 제외
        .filter(o => !allOrgs.some(c => c.parentId === o.id && scopeSet.has(c.id)))
        .slice()
        .sort((a, b) => (a.displayOrder ?? 999) - (b.displayOrder ?? 999) || a.name.localeCompare(b.name, 'ko'));
      setOrgsAll(allOrgs);
      setOtherTeams(leaves);
    })().catch(console.error);
  }, [userProfile]);

  if (!userProfile) return null;
  const hasOtherTeams = otherTeams.length > 0;
  // 팀장 역할 본부 책임자 — 본부 주간보고를 따로 두지 않고 산하 팀 주간보고에 직접 작성.
  const homeOrg = orgsAll.find(o => o.id === userProfile.organizationId);
  const isHqTeamLead = userProfile.role === 'TEAM_LEAD' && homeOrg?.type === 'HEADQUARTERS' && homeOrg?.leaderId === userProfile.id;

  return (
    <div className="flex flex-col h-full">
      <Header title="주간업무보고" />
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        {locked && (
          <div className="flex items-center gap-2 rounded-lg border border-gray-300 bg-gray-100 px-4 py-2.5 text-sm text-gray-600">
            <Lock className="h-4 w-4 shrink-0 text-gray-500" />
            <span><b>{year}년</b>은 확정된 연도입니다. 주간업무보고는 조회만 가능합니다.</span>
          </div>
        )}
        {!locked && isBetaPastEditOpen() && (
          <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-700">
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-blue-500" />
            <span>
              <b>주간업무보고 1차 베타 안내</b> — <b>9월 10일까지</b> 지난 주 주간업무보고도 한시적으로 <b>작성·수정</b>할 수 있습니다.
              빠진 주차가 있다면 이 기간 안에 보완해 주세요. (베타 종료 후에는 해당 주 마감 이후 수정이 잠깁니다.)
            </span>
          </div>
        )}
        {hasOtherTeams && !isHqTeamLead && (
          <div className="flex gap-1 bg-gray-100 rounded-lg p-1 w-fit">
            {(['my', 'team'] as const).map(t => (
              <button key={t} onClick={() => setTab(t)}
                className={cn('px-5 py-1.5 rounded-md text-sm font-medium transition-colors',
                  tab === t ? 'bg-white shadow-sm text-gray-900' : 'text-gray-500 hover:text-gray-700')}>
                {t === 'my' ? '우리 팀 주간보고' : '산하 팀 현황'}
              </button>
            ))}
          </div>
        )}
        {isHqTeamLead && (
          <div className="flex items-start gap-2 rounded-lg border border-violet-200 bg-violet-50 px-4 py-2.5 text-sm text-violet-700">
            <Info className="h-4 w-4 shrink-0 mt-0.5 text-violet-500" />
            <span>본부 책임자({homeOrg?.name})는 별도 본부 주간보고 대신 <b>산하 팀 주간보고</b>에 직접 작성합니다. 본인이 수행하는 핵심업무가 있는 팀 탭에서 입력하세요.</span>
          </div>
        )}

        <WeekNav year={year} week={week} start={start} end={end}
          isCurrentWeek={isCurrentWeek} saveStatus="idle"
          onPrev={() => { const p = prevWeek(year, week); setYear(p.year); setWeek(p.week); }}
          onNext={() => { const n = nextWeek(year, week); setYear(n.year); setWeek(n.week); }}
          onPrev5={() => { const p = jumpWeeks(year, week, -5); setYear(p.year); setWeek(p.week); }}
          onNext5={() => { const n = jumpWeeks(year, week, 5); setYear(n.year); setWeek(n.week); }}
          onToday={() => { setYear(today.year); setWeek(today.week); }}
          onSelect={(y, w) => { setYear(y); setWeek(w); }}
        />

        {isHqTeamLead ? (
          // 팀장 역할 본부 책임자 — 산하 팀 주간보고 직접 작성(본부 보고서 없음)
          <ScopeTeamsView year={year} week={week} teams={otherTeams} orgs={orgsAll}
            locked={locked}
            currentUser={{ id: userProfile.id, name: userProfile.name }}
            currentUserRole={userProfile.role} />
        ) : (tab === 'my' || !hasOtherTeams) ? (
          <div className="max-w-6xl">
            <TeamWeeklyForm
              orgId={userProfile.organizationId}
              year={year} week={week}
              editable={!locked}
              currentUser={{ id: userProfile.id, name: userProfile.name }}
              showCollabTF
            />
          </div>
        ) : (
          <ScopeTeamsView year={year} week={week} teams={otherTeams} orgs={orgsAll}
            locked={locked}
            currentUser={{ id: userProfile.id, name: userProfile.name }}
            currentUserRole={userProfile.role} />
        )}
      </div>
    </div>
  );
}

// ── 주차 캘린더 팝업 ───────────────────────────────────────
function WeekCalendar({ year, week, onSelect, onClose }: {
  year: number; week: number;
  onSelect: (y: number, w: number) => void;
  onClose: () => void;
}) {
  const today = new Date();
  const todayW = getISOWeek(today);
  const [calYear, setCalYear] = useState(year);
  const [calMonth, setCalMonth] = useState(() => {
    const { start } = getWeekRange(year, week);
    return start.getMonth(); // 현재 선택된 주의 월
  });
  const ref = useRef<HTMLDivElement>(null);

  // 외부 클릭 감지
  useEffect(() => {
    function handle(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener('mousedown', handle);
    return () => document.removeEventListener('mousedown', handle);
  }, [onClose]);

  // 해당 월의 캘린더 날짜 배열 생성 (월요일 시작)
  function buildCalDays(y: number, m: number): (Date | null)[] {
    const first = new Date(y, m, 1);
    const startDay = (first.getDay() + 6) % 7; // 0=월
    const days: (Date | null)[] = Array(startDay).fill(null);
    const last = new Date(y, m + 1, 0).getDate();
    for (let d = 1; d <= last; d++) days.push(new Date(y, m, d));
    while (days.length % 7 !== 0) days.push(null);
    return days;
  }

  const days = buildCalDays(calYear, calMonth);
  const MONTH_NAMES = ['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];
  const DAY_NAMES   = ['월','화','수','목','금','토','일'];

  function prevMonth() {
    if (calMonth === 0) { setCalYear(y => y - 1); setCalMonth(11); }
    else setCalMonth(m => m - 1);
  }
  function nextMonth() {
    if (calMonth === 11) { setCalYear(y => y + 1); setCalMonth(0); }
    else setCalMonth(m => m + 1);
  }

  // 날짜가 선택된 주에 속하는지 확인
  function isInSelectedWeek(d: Date | null) {
    if (!d) return false;
    const w = getISOWeek(d);
    return w.year === year && w.week === week;
  }
  // 날짜가 오늘 주에 속하는지 확인
  function isInTodayWeek(d: Date | null) {
    if (!d) return false;
    const w = getISOWeek(d);
    return w.year === todayW.year && w.week === todayW.week;
  }

  // 주 단위로 rows 분할
  const rows: (Date | null)[][] = [];
  for (let i = 0; i < days.length; i += 7) rows.push(days.slice(i, i + 7));

  function handleDayClick(d: Date) {
    const w = getISOWeek(d);
    onSelect(w.year, w.week);
    onClose();
  }

  return (
    <div ref={ref} className="absolute top-full left-0 mt-2 z-50 rounded-xl border bg-white shadow-xl p-4 w-72 select-none">
      {/* 월 헤더 */}
      <div className="flex items-center justify-between mb-3">
        <button onClick={prevMonth} className="p-1 rounded hover:bg-gray-100 transition-colors">
          <ChevronLeft className="h-4 w-4 text-gray-500" />
        </button>
        <span className="text-sm font-semibold text-gray-800">{calYear}년 {MONTH_NAMES[calMonth]}</span>
        <button onClick={nextMonth} className="p-1 rounded hover:bg-gray-100 transition-colors">
          <ChevronRight className="h-4 w-4 text-gray-500" />
        </button>
      </div>

      {/* 요일 헤더 */}
      <div className="grid grid-cols-7 mb-1">
        {DAY_NAMES.map(d => (
          <div key={d} className={cn('text-center text-xs font-medium py-1',
            d === '토' ? 'text-blue-400' : d === '일' ? 'text-red-400' : 'text-gray-400'
          )}>{d}</div>
        ))}
      </div>

      {/* 주 rows */}
      <div className="space-y-0.5">
        {rows.map((row, ri) => {
          const isSelected = row.some(isInSelectedWeek);
          const isToday    = row.some(isInTodayWeek);
          const firstDay   = row.find(Boolean);
          return (
            <button
              key={ri}
              onClick={() => firstDay && handleDayClick(firstDay)}
              className={cn(
                'grid grid-cols-7 w-full rounded-lg transition-colors',
                isSelected
                  ? 'bg-blue-600 hover:bg-blue-700'
                  : isToday
                    ? 'bg-blue-50 hover:bg-blue-100'
                    : 'hover:bg-gray-50'
              )}
            >
              {row.map((d, di) => {
                const isT = d ? (d.getDate() === today.getDate() && d.getMonth() === today.getMonth() && d.getFullYear() === today.getFullYear()) : false;
                const isOtherMonth = d ? d.getMonth() !== calMonth : false;
                return (
                  <div key={di} className={cn('text-center text-xs py-1.5',
                    !d || isOtherMonth
                      ? 'text-gray-200'
                      : isSelected
                        ? 'text-white font-medium'
                        : isT
                          ? 'text-blue-600 font-bold'
                          : di === 5
                            ? 'text-blue-500'
                            : di === 6
                              ? 'text-red-500'
                              : 'text-gray-700'
                  )}>
                    {d?.getDate() ?? ''}
                  </div>
                );
              })}
            </button>
          );
        })}
      </div>

      {/* 오늘 주 이동 */}
      <div className="mt-3 border-t pt-2.5 text-center">
        <button onClick={() => { onSelect(todayW.year, todayW.week); onClose(); }}
          className="text-xs text-blue-600 hover:underline font-medium">
          이번 주로 이동
        </button>
      </div>
    </div>
  );
}

// ── 주차 네비게이터 ────────────────────────────────────────
function WeekNav({ year, week, start, end, isCurrentWeek, saveStatus, onPrev, onNext, onPrev5, onNext5, onToday, onSelect }: {
  year: number; week: number; start: Date; end: Date;
  isCurrentWeek: boolean; saveStatus: 'idle' | 'saving' | 'saved';
  onPrev: () => void; onNext: () => void; onToday: () => void;
  onPrev5: () => void; onNext5: () => void;
  onSelect: (y: number, w: number) => void;
}) {
  const [calOpen, setCalOpen] = useState(false);

  return (
    <div className="flex items-center gap-3 flex-wrap">
      <div className="relative flex items-center rounded-xl border bg-white shadow-sm overflow-visible">
        <button onClick={onPrev5} title="5주 이전" className="px-2.5 py-2 hover:bg-gray-50 border-r rounded-l-xl transition-colors">
          <ChevronsLeft className="h-4 w-4 text-gray-500" />
        </button>
        <button onClick={onPrev} title="이전 주" className="px-2.5 py-2 hover:bg-gray-50 border-r transition-colors">
          <ChevronLeft className="h-4 w-4 text-gray-500" />
        </button>
        <button
          onClick={() => setCalOpen(o => !o)}
          className="px-5 py-2 text-sm font-semibold text-gray-800 min-w-[240px] text-center hover:bg-gray-50 transition-colors"
        >
          {year}년 {week}주차&nbsp;
          <span className="font-normal text-gray-500">({fmtDate(start)} ~ {fmtDate(end)})</span>
        </button>
        <button onClick={onNext} title="다음 주" className="px-2.5 py-2 hover:bg-gray-50 border-l transition-colors">
          <ChevronRight className="h-4 w-4 text-gray-500" />
        </button>
        <button onClick={onNext5} title="5주 이후" className="px-2.5 py-2 hover:bg-gray-50 border-l rounded-r-xl transition-colors">
          <ChevronsRight className="h-4 w-4 text-gray-500" />
        </button>

        {calOpen && (
          <WeekCalendar
            year={year} week={week}
            onSelect={onSelect}
            onClose={() => setCalOpen(false)}
          />
        )}
      </div>

      {!isCurrentWeek && (
        <button onClick={onToday} className="text-xs font-medium text-blue-600 hover:underline">이번 주</button>
      )}
      <span className={cn('text-xs transition-opacity',
        saveStatus === 'idle' ? 'opacity-0' : 'opacity-100',
        saveStatus === 'saving' ? 'text-gray-400' : 'text-green-600 font-medium'
      )}>
        {saveStatus === 'saving' ? '저장 중...' : '✓ 저장됨'}
      </span>
    </div>
  );
}

// ── 간단 업무 폼 ──────────────────────────────────────────
function SimpleItemForm({
  value, onChange, onSave, onCancel, isNew, coreMode = false, participants = [],
}: {
  value: Omit<SimpleTaskItem, 'id'>;
  onChange: (v: Omit<SimpleTaskItem, 'id'>) => void;
  onSave: () => void;
  onCancel: () => void;
  isNew: boolean;
  coreMode?: boolean;   // 핵심업무 — 업무명 생략, 진행사항(content)만 입력
  /** 핵심업무 실적 참여 후보(수행자+공동수행자). coreMode 일 때만 사용 */
  participants?: { id: string; name: string }[];
}) {
  const label = coreMode ? '진행사항' : '업무';
  const canSave = coreMode ? !!value.content.trim() : !!value.title.trim();
  const selected = value.participantIds ?? [];
  const toggleParticipant = (id: string) => {
    const next = selected.includes(id) ? selected.filter(x => x !== id) : [...selected, id];
    onChange({ ...value, participantIds: next });
  };
  return (
    <div className="rounded-xl border-2 border-blue-200 bg-blue-50/30 p-4 space-y-3">
      <p className="text-xs font-semibold text-blue-700">{isNew ? `${label} 추가` : `${label} 수정`}</p>
      {!coreMode && (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-gray-600">업무명 <span className="text-red-400">*</span></label>
          <input
            type="text"
            value={value.title}
            onChange={e => onChange({ ...value, title: e.target.value })}
            onKeyDown={shiftEnterSubmit(onSave, canSave)}
            placeholder="업무명을 입력하세요"
            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 placeholder:text-gray-300"
          />
        </div>
      )}
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-gray-600">{coreMode ? '진행사항' : '업무 상세내용'}{coreMode && <span className="text-red-400"> *</span>}</label>
        <textarea
          rows={3}
          value={value.content}
          onChange={e => onChange({ ...value, content: e.target.value })}
          onKeyDown={shiftEnterSubmit(onSave, canSave)}
          placeholder={coreMode ? '진행사항을 입력하세요 (Shift+Enter 저장)' : '업무 상세내용을 입력하세요 (Shift+Enter 저장)'}
          className="w-full resize-none rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 placeholder:text-gray-300"
        />
      </div>
      {coreMode && participants.length > 0 && (
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-gray-600">참여 인원 <span className="text-gray-400 font-normal">(이 실적에 참여한 수행자 — AI 성과요약 반영)</span></label>
          <div className="flex flex-wrap gap-1.5">
            {participants.map(p => {
              const on = selected.includes(p.id);
              return (
                <button key={p.id} type="button" onClick={() => toggleParticipant(p.id)}
                  className={cn('rounded-full border px-2.5 py-1 text-xs font-medium transition-colors',
                    on ? 'border-blue-500 bg-blue-500 text-white' : 'border-gray-200 bg-white text-gray-600 hover:border-blue-300')}>
                  {p.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel}>취소</Button>
        <Button size="sm" onClick={onSave} disabled={!canSave}>
          {isNew ? '추가' : '저장'}
        </Button>
      </div>
    </div>
  );
}

// ── 입력자 배지 ────────────────────────────────────────────
function AuthorBadge({ name }: { name?: string }) {
  if (!name) return null;
  return (
    <span className="shrink-0 rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-500">{name}</span>
  );
}

// ── 팀 공유 주간보고 폼 (editable=우리 팀 / read-only=상위자 검토) ──
// ── 참여 공동업무(TF) 섹션 — 다른 팀 소유 공동목표에 본인이 참여한 경우 ──
// 작성 내용은 소유 팀 주간보고 문서에 authorId=본인으로 저장(서버 API). 본인에게만 표시.
function TFEdit({ draft, setDraft, onSave, onCancel, saving }: {
  draft: { title: string; content: string };
  setDraft: React.Dispatch<React.SetStateAction<{ title: string; content: string }>>;
  onSave: () => void; onCancel: () => void; saving: boolean;
}) {
  return (
    <div className="rounded border bg-white p-2 space-y-1.5">
      <input value={draft.title} onChange={e => setDraft(d => ({ ...d, title: e.target.value }))}
        placeholder="제목" className="w-full rounded border border-gray-200 px-2 py-1 text-sm" />
      <textarea value={draft.content} onChange={e => setDraft(d => ({ ...d, content: e.target.value }))}
        onKeyDown={shiftEnterSubmit(onSave, !saving)} placeholder="내용 (Shift+Enter 저장)" rows={2}
        className="w-full rounded border border-gray-200 px-2 py-1 text-sm resize-none" />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={saving}>취소</Button>
        <Button size="sm" onClick={onSave} disabled={saving}>저장</Button>
      </div>
    </div>
  );
}

function CollabTFSection({ year, week, weekStart, weekEnd, currentUser, myOrgId, locked }: {
  year: number; week: number; weekStart: Date; weekEnd: Date;
  currentUser: { id: string; name: string }; myOrgId: string; locked: boolean;
}) {
  // 연도 활성 전(연도 전환 전 1월) — 핵심업무(목표) 미표시
  const { activeYear } = useActiveYear();
  const preActive = year > activeYear;
  const [goals, setGoals] = useState<Goal[]>([]);
  const [docs, setDocs] = useState<Record<string, WeeklyTask | null>>({});
  const [orgNames, setOrgNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ goalId: string; section: 'hd' | 'wd'; id?: string } | null>(null);
  const [draft, setDraft] = useState({ title: '', content: '' });

  const load = useCallback(async () => {
    setLoading(true);
    try {
      if (preActive) { setGoals([]); setDocs({}); return; }
      const all = await getGoalsByUser(currentUser.id, year);
      // 다른 팀 소유 + 본인이 공동수행자. 완료 목표는 '완료한 주차'까지만 표시(핵심업무 블록과 동일).
      const viewedKey = year * 100 + week;
      const tf = all.filter(g => {
        if (g.organizationId === myOrgId) return false;
        if (!(g.collaboratorIds ?? []).includes(currentUser.id)) return false;
        if (g.trashedAt || g.softDeletedAt) return false;
        if (g.status === 'APPROVED' || g.status === 'IN_PROGRESS') return true;
        if (g.status === 'COMPLETED') {
          const at = g.completionExecApprovedAt ?? g.updatedAt;
          if (!at) return false;
          const w = getISOWeek(at instanceof Date ? at : new Date(at));
          return viewedKey <= (w.year * 100 + w.week);
        }
        return false;
      });
      setGoals(tf);
      const dm: Record<string, WeeklyTask | null> = {};
      await Promise.all(tf.map(async g => { dm[g.id] = await getTeamWeeklyTask(g.organizationId, year, week).catch(() => null); }));
      setDocs(dm);
      if (tf.length > 0) {
        const orgs = await getOrganizations().catch(() => []);
        const nm: Record<string, string> = {};
        orgs.forEach(o => { nm[o.id] = o.name; });
        setOrgNames(nm);
      }
    } finally { setLoading(false); }
  }, [currentUser.id, year, preActive, week, myOrgId]);
  useEffect(() => { load(); }, [load]);

  if (loading || goals.length === 0) return null;

  const myItems = (g: Goal, section: 'hd' | 'wd'): SimpleTaskItem[] => {
    const d = docs[g.id];
    const arr = section === 'hd' ? d?.hasDoneItems : d?.willDoItems;
    return (arr ?? []).filter(i => i.goalId === g.id && i.authorId === currentUser.id);
  };
  const resetEdit = () => { setEditing(null); setDraft({ title: '', content: '' }); };

  async function submit(g: Goal, section: 'hd' | 'wd') {
    if (!draft.title.trim() && !draft.content.trim()) return;
    setSaving(true);
    try {
      const id = editing?.id ?? crypto.randomUUID();
      await upsertCollabTFItem({ targetOrgId: g.organizationId, year, week, weekStart, weekEnd, goalId: g.id, section, op: 'upsert', item: { id, title: draft.title.trim(), content: draft.content.trim() } });
      resetEdit();
      await load();
    } catch (e: any) { toast.error(e?.message ?? '저장에 실패했습니다.'); }
    finally { setSaving(false); }
  }
  async function remove(g: Goal, section: 'hd' | 'wd', itemId: string) {
    if (!confirm('이 항목을 삭제하시겠습니까?')) return;
    setSaving(true);
    try {
      await upsertCollabTFItem({ targetOrgId: g.organizationId, year, week, weekStart, weekEnd, goalId: g.id, section, op: 'delete', itemId });
      await load();
    } catch (e: any) { toast.error(e?.message ?? '삭제에 실패했습니다.'); }
    finally { setSaving(false); }
  }

  return (
    <div className="rounded-xl border border-violet-200 bg-violet-50/40 overflow-hidden">
      <div className="px-4 py-2.5 bg-violet-50 border-b flex flex-wrap items-center gap-x-2">
        <span className="text-xs font-bold uppercase tracking-wide text-violet-700">참여 공동업무 (TF)</span>
        <span className="text-[11px] text-violet-500">다른 팀이 소유한 공동목표 · 작성 내용은 소유 팀 보고서에 기록됩니다</span>
      </div>
      <div className="divide-y">
        {goals.map(g => (
          <div key={g.id} className="px-4 py-3 space-y-2">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-gray-800">{g.title}</span>
              <span className="text-[11px] rounded-full bg-violet-100 text-violet-700 px-2 py-0.5">{orgNames[g.organizationId] ?? '타 팀'}</span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {(['hd', 'wd'] as const).map(section => {
                const items = myItems(g, section);
                const addingHere = editing?.goalId === g.id && editing.section === section && !editing.id;
                return (
                  <div key={section}>
                    <p className="text-[11px] font-bold text-gray-500 mb-1">{section === 'hd' ? '이번 주 실적' : '다음 주 계획'}</p>
                    <div className="space-y-1">
                      {items.map(it => {
                        const isEdit = editing?.goalId === g.id && editing.section === section && editing.id === it.id;
                        if (isEdit) return <TFEdit key={it.id} draft={draft} setDraft={setDraft} onSave={() => submit(g, section)} onCancel={resetEdit} saving={saving} />;
                        return (
                          <div key={it.id} className="group flex items-start gap-2 rounded bg-white border px-2.5 py-1.5">
                            <div className="flex-1 min-w-0">
                              {it.title && <p className="text-sm text-gray-800 break-words">{it.title}</p>}
                              {it.content && <p className="text-xs text-gray-500 whitespace-pre-wrap break-words">{it.content}</p>}
                            </div>
                            {!locked && (
                              <div className="flex gap-1 opacity-0 group-hover:opacity-100 shrink-0">
                                <button onClick={() => { setEditing({ goalId: g.id, section, id: it.id }); setDraft({ title: it.title || '', content: it.content || '' }); }} className="p-1 text-gray-400 hover:text-blue-600"><Pencil className="h-3.5 w-3.5" /></button>
                                <button onClick={() => remove(g, section, it.id)} className="p-1 text-gray-400 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {addingHere && <TFEdit draft={draft} setDraft={setDraft} onSave={() => submit(g, section)} onCancel={resetEdit} saving={saving} />}
                      {!locked && !addingHere && (
                        <button onClick={() => { setEditing({ goalId: g.id, section }); setDraft({ title: '', content: '' }); }} className="flex items-center gap-1 text-xs text-violet-600 hover:text-violet-700 font-medium">
                          <Plus className="h-3.5 w-3.5" /> 추가
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TeamWeeklyForm({ orgId, year, week, editable, currentUser, showCollabTF = false }: {
  orgId: string; year: number; week: number; editable: boolean;
  currentUser: { id: string; name: string };
  /** 본인이 자기 팀 주간보고를 보는 맥락에서만 true — 참여 공동업무(TF) 섹션 표시 */
  showCollabTF?: boolean;
}) {
  const [hasDoneItems, setHasDoneItems] = useState<SimpleTaskItem[]>([]);
  const [willDoItems, setWillDoItems] = useState<SimpleTaskItem[]>([]);
  // 표시범위 잠금 시 — 표시에서만 대상 작성 항목 제거. 상태(state)는 원본 유지 → 저장 시 대상 항목 보존(비파괴).
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    import('@/lib/firestore').then(m => m.getHiddenUserIds()).then(s => { if (alive) setHiddenIds(s); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  const viewItems = (items: SimpleTaskItem[]) => hiddenIds.size === 0 ? items
    : items.filter(i => !(i.authorId && hiddenIds.has(i.authorId)))
        .map(i => i.participantIds?.some(id => hiddenIds.has(id))
          ? { ...i, participantIds: i.participantIds.filter(id => !hiddenIds.has(id)) } : i);
  const [goalProgress, setGoalProgress] = useState<Record<string, number>>({});
  const [leadComments, setLeadComments] = useState<LeadCommentEntry[]>([]);
  const [activeGoals, setActiveGoals] = useState<Goal[]>([]);
  const [userNames, setUserNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<Omit<SimpleTaskItem, 'id'>>(EMPTY_SIMPLE());
  const [commentDraft, setCommentDraft] = useState('');
  const [posting, setPosting] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');


  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const carriedRef = useRef(false);
  // 동시 편집 안전 저장 — 화면 전체가 아니라 '변경분(ops)'만 모아 보낸다.
  //  pendingOpsRef: 아직 보내지 않은 변경 / inFlightOpsRef: 저장 중인 변경 / serverBodyRef: 서버가 마지막으로 알려준 본문
  //  다른 사람의 저장이 구독으로 도착해도, 내 미반영 변경을 그 위에 덧입혀 화면에서 사라지지 않게 한다.
  const pendingOpsRef = useRef<WeeklyOp[]>([]);
  const inFlightOpsRef = useRef<{ key: string; op: WeeklyOp }[]>([]);
  const scopeKey = `${orgId}_${year}_${week}`;   // 지금 보고 있는 문서
  const scopeRef = useRef(scopeKey);
  const serverBodyRef = useRef<WeeklyBody>(EMPTY_WEEKLY_BODY);
  const syncGoalsRef = useRef(false);
  const flushRef = useRef<(() => void) | null>(null);
  const showBody = useCallback((server: WeeklyBody) => {
    // 저장 중인 변경 중 '지금 보는 주차'의 것만 덧입힌다(주차를 옮긴 뒤 이전 주차 변경이 섞이지 않게)
    const mine = inFlightOpsRef.current.filter(x => x.key === scopeRef.current).map(x => x.op);
    const v = applyWeeklyOps(server, [...mine, ...pendingOpsRef.current]);
    setHasDoneItems(v.hasDoneItems);
    setWillDoItems(v.willDoItems);
    setGoalProgress(v.goalProgress);
  }, []);

  const { isYearLocked, activeYear, loading: yearLoading } = useActiveYear();
  const yearLocked = isYearLocked(year);   // 확정 연도 — 코멘트 포함 모든 쓰기 차단
  // 연도 활성 전 — 주간보고 주차(ISO 연도)가 활성 연도보다 앞서면(예: 2027년 1월, 평가 마무리·연도 전환 전)
  // 핵심업무(목표)는 표시·연동하지 않고 일반업무만 입력. 지난 연도 목표가 평가 중에 바뀌지 않도록.
  const preActive = year > activeYear;
  // 그 해의 마지막 주차 — 핵심업무(목표) 계획은 다음 해로 넘기지 않으므로 작성자에게 안내한다.
  const yearEndWeek = nextWeek(year, week).year !== year;
  const { start, end } = getWeekRange(year, week);
  // 작성 마감 = 익주 월요일 23:59:59 → 다음 주 화요일 0시(= start+8일)부터 본문 잠금.
  const lockAt = new Date(start); lockAt.setDate(start.getDate() + 8); lockAt.setHours(0, 0, 0, 0);
  // 검토자(read-only)는 항상 본문 잠금. 편집 가능자도 작성 마감(익주 월요일 23:59) 이후 잠금.
  // 단, 1차 베타 기간에는 지난 주도 한시적으로 작성·수정 허용(마감 잠금 해제).
  const isBodyLocked = !editable || (new Date() >= lockAt && !isBetaPastEditOpen());
  // 핵심업무(골 연동) 항목은 해당 목표의 수행자(owner)+공동수행자만 추가/수정/삭제 가능.
  // 일반업무(goalId 없음)는 팀 공용이므로 누구나(편집권자) 가능.
  function canWriteGoalItem(goalId?: string): boolean {
    if (!goalId) return true;
    const g = activeGoals.find(x => x.id === goalId);
    if (!g) return true; // 목표 정보 없으면(예외) 차단하지 않음
    return g.userId === currentUser.id || (g.collaboratorIds ?? []).includes(currentUser.id);
  }

  // 팀 목표 로드 (핵심업무 그룹)
  useEffect(() => {
    let alive = true;
    setActiveGoals([]);
    if (preActive) return () => { alive = false; }; // 활성 전 연도 — 목표 미표시
    getGoalsByOrganization(orgId, year)
      // 진행 목표 + 완료 목표(완료 주차까지만 표시하기 위해 포함) — 주차별 가시성은 renderSection 에서 필터
      // organizationId 일치만: 공동과제(relatedOrgIds)로 다른 팀 목표가 잡혀 부모/타 팀 폼에 중복되는 것 방지
      .then(list => {
        if (!alive) return;
        const filtered = list.filter(g => g.organizationId === orgId && (WEEKLY_GOAL_STATUSES.has(g.status) || g.status === 'COMPLETED'));
        // 핵심업무 골 블록 표시 순서 — weeklyOrder 오름차순(미설정은 기존 순서 유지)
        filtered.sort((a, b) => (a.weeklyOrder ?? 1e9) - (b.weeklyOrder ?? 1e9));
        setActiveGoals(filtered);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [orgId, year, preActive]);

  // 참여인원 표시·선택용 사용자명 맵 (핵심업무 실적 참여자) — 1회 로드
  useEffect(() => {
    let alive = true;
    getAllUsers().then(us => { if (alive) setUserNames(Object.fromEntries(us.map(u => [u.id, u.name]))); }).catch(() => {});
    return () => { alive = false; };
  }, []);

  // 특정 목표의 참여 후보(수행자+공동수행자) → [{id,name}]
  function goalPerformers(goalId?: string): { id: string; name: string }[] {
    if (!goalId) return [];
    const g = activeGoals.find(x => x.id === goalId);
    if (!g) return [];
    const ids = [g.userId, ...(g.collaboratorIds ?? [])].filter((v, i, a) => v && a.indexOf(v) === i);
    return ids.map(id => ({ id, name: userNames[id] ?? '?' }));
  }

  // 핵심업무 골 블록 순서 변경 (제목 왼쪽 :: 드래그) — weeklyOrder 재인덱싱 후 변경된 골만 저장
  const [reordering, setReordering] = useState(false);
  const [dragGoalId, setDragGoalId] = useState<string | null>(null);
  const [overGoalId, setOverGoalId] = useState<string | null>(null);
  async function moveGoalTo(goalId: string, targetId: string) {
    if (reordering || goalId === targetId) return;
    const ordered = [...activeGoals];
    const from = ordered.findIndex(g => g.id === goalId);
    const to = ordered.findIndex(g => g.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = ordered.splice(from, 1);
    ordered.splice(to, 0, moved);
    const prevOrder = new Map(activeGoals.map(g => [g.id, g.weeklyOrder]));
    const reindexed = ordered.map((g, i) => ({ ...g, weeklyOrder: i }));
    setActiveGoals(reindexed); // 낙관적 반영
    setReordering(true);
    try {
      // weeklyOrder 가 실제로 바뀐 골만 저장
      await Promise.all(reindexed
        .filter(g => prevOrder.get(g.id) !== g.weeklyOrder)
        .map(g => updateGoal(g.id, { weeklyOrder: g.weeklyOrder }).catch(() => {})));
    } finally { setReordering(false); }
  }

  // 팀 문서 실시간 구독 (동시 편집 반영)
  useEffect(() => {
    if (!orgId) return;
    setLoading(true);
    scopeRef.current = `${orgId}_${year}_${week}`;
    carriedRef.current = false;
    setEditingKey(null);
    setCommentDraft('');
    const unsub = subscribeTeamWeeklyTask(orgId, year, week, async (wt) => {
      if (wt) {
        serverBodyRef.current = {
          hasDoneItems: wt.hasDoneItems ?? [], willDoItems: wt.willDoItems ?? [], goalProgress: wt.goalProgress ?? {},
        };
        showBody(serverBodyRef.current);
        setLeadComments(wt.leadComments ?? []);
        setLoading(false);
      } else {
        serverBodyRef.current = EMPTY_WEEKLY_BODY;
        showBody(serverBodyRef.current); setLeadComments([]);
        setLoading(false);
        // 문서 없음 — 편집 가능 시 1회 자동 이월(지난 주 계획 → 이번 주 실적)
        // 활성 연도 로딩 전에는 이월하지 않음(활성 전 연도 판정이 확정된 뒤 목표 연결 해제 여부 결정)
        // 연도 경계(지난 주가 지난해): 핵심목표에 연결된 계획은 넘기지 않는다 — 핵심목표는 연도 단위로 마무리.
        if (editable && !yearLoading && !carriedRef.current) {
          carriedRef.current = true;
          try {
            const prev = prevWeek(year, week);
            const prevWt = await getTeamWeeklyTask(orgId, prev.year, prev.week);
            const carried: SimpleTaskItem[] = carryableWillDo(prevWt?.willDoItems ?? [], prev.year, year)
              .map(i => toCarriedItem(i, x => (preActive ? asGeneral(x) : x))); // 활성 전 연도로 이월 시 목표 연결 해제
            if (carried.length > 0) {
              // 문서가 '아직 없을 때만' 생성 — 다른 사람이 먼저 만들었으면 덮어쓰지 않는다.
              const created = await carryTeamWeeklyIfMissing(orgId, year, week, start, end, carried);
              if (created) toast.success(`지난 주 계획 ${carried.length}개를 이번 주 실적으로 불러왔습니다.`);
            }
          } catch (e) { console.error('[이월] 실패:', e); }
        }
      }
    });
    return () => {
      unsub();
      // 주차 이동·화면 이탈 — 아직 보내지 않은 변경은 즉시 저장(대기 중 타이머를 당겨 실행)
      if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; flushRef.current?.(); }
      flushRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, year, week, editable, yearLoading, preActive]);

  /**
   * 변경분 저장 예약(0.6초 모아 보내기). syncGoals=true 면 저장 후 핵심목표 연동까지 실행.
   * 저장은 서버의 최신 문서에 변경분만 반영하므로, 그사이 다른 사람이 넣은 항목·진행률이 지워지지 않는다.
   */
  const queueOps = useCallback((ops: WeeklyOp[], syncGoals = false) => {
    pendingOpsRef.current = [...pendingOpsRef.current, ...ops];
    if (syncGoals) syncGoalsRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    setSaveStatus('saving');
    const flush = async () => {
      timerRef.current = null;
      const batch = pendingOpsRef.current;
      pendingOpsRef.current = [];
      const doSync = syncGoalsRef.current;
      syncGoalsRef.current = false;
      const key = `${orgId}_${year}_${week}`;
      inFlightOpsRef.current = [...inFlightOpsRef.current, ...batch.map(op => ({ key, op }))];
      const done = () => { inFlightOpsRef.current = inFlightOpsRef.current.filter(x => !batch.includes(x.op)); };
      try {
        // 연도 활성 전 주차 — 일반업무만 저장(목표 연결 해제)·진행률 비움·목표연동 안 함
        const body = await applyTeamWeeklyOps(orgId, year, week, start, end, batch,
          preActive ? { mapAll: asGeneral, clearProgress: true } : undefined);
        done();
        const hd = body.hasDoneItems;
        const gpEff = body.goalProgress;
        // 핵심목표 연동 — '저장·목표연동' 버튼으로 수동 실행 시에만.
        // 진행률을 바꾼 목표 + 이번 주 진행사항(Has Done)이 있는 목표를 모두 연동(진행사항만 입력해도 골카드에 반영).
        if (doSync && !preActive) {
          const goalComments: Record<string, string> = {};
          const noteGoalIds = new Set(hd.filter(i => i.goalId).map(i => i.goalId as string));
          for (const gid of new Set<string>([...Object.keys(gpEff ?? {}), ...noteGoalIds])) {
            const titles = hd.filter(i => i.goalId === gid).map(i => (i.title || i.content).trim()).filter(Boolean);
            // 각 진행사항('+진행사항 추가')을 한 줄씩 내려서 연동 — 골카드 진행기록은 whitespace-pre-wrap로 줄바꿈 보존.
            // 진행사항이 여러 개일 때만 글머리(▷)로 구분. 1개면 글머리 없이 그대로.
            const bodyText = titles.length > 1 ? titles.map(t => `▷ ${t}`).join('\n') : (titles[0] ?? '');
            goalComments[gid] = titles.length
              ? `[${year}년 ${week}주차]\n${bodyText}`
              : `${year}년 ${week}주차 주간보고`;
          }
          if (Object.keys(goalComments).length > 0) {
            try { await syncWeeklyGoalProgress({ orgId, actorId: currentUser.id, year, week, goalProgress: gpEff ?? {}, goalComments }); }
            catch (e) { console.error('[핵심목표 연동] 실패:', e); }
          }
        }
        // 차주 hasDone 이월 동기화 — 다음 주에서 손댄 이월 항목(실적 입력·별표)은 보존하고,
        // 손대지 않은 항목만 이번 주 계획 변경을 따라간다. (차주 문서도 읽기·쓰기를 한 묶음으로)
        // 다음 주가 다음 해(연도 경계)면 핵심목표에 연결된 계획은 넘기지 않는다 — 일반업무 계획만 동기화.
        try {
          const nxt = nextWeek(year, week);
          await syncNextWeekCarried(orgId, nxt.year, nxt.week, carryableWillDo(body.willDoItems, year, nxt.year),
            x => (nxt.year > activeYear ? asGeneral(x) : x)); // 다음 주가 활성 전 연도면 목표 연결 해제
        } catch (e) { console.error('[차주 동기화] 실패:', e); }
        // (알림 정책 v2) 주간보고 저장 시 임원 알림 제거 — 임원은 '위클리 리포트 생성' 알림으로 일원화.
        setSaveStatus('saved');
        setTimeout(() => setSaveStatus('idle'), 2000);
      } catch (e) {
        done();
        console.error('[주간보고 저장] 실패:', e);
        // 저장되지 않은 변경은 화면에서 되돌린다(저장된 것처럼 보이지 않게)
        if (scopeRef.current === key) showBody(serverBodyRef.current);
        toast.error('저장에 실패했습니다. 방금 입력한 내용을 다시 입력해 주세요.');
        setSaveStatus('idle');
      }
    };
    flushRef.current = flush;
    timerRef.current = setTimeout(flush, 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orgId, year, week, currentUser.id, preActive, activeYear]);

  function editing(section: 'hd' | 'wd', id: string) { return editingKey === `${section}-${id}`; }
  function openNew(section: 'hd' | 'wd', goalId?: string) {
    // 핵심업무 실적은 작성자(본인)를 참여인원에 기본 포함
    setEditDraft({ ...EMPTY_SIMPLE(), goalId, ...(goalId ? { participantIds: [currentUser.id] } : {}) });
    setEditingKey(`${section}-new`);
  }
  function openEdit(section: 'hd' | 'wd', item: SimpleTaskItem) {
    const { id, ...rest } = item;
    setEditDraft(rest);
    setEditingKey(`${section}-${id}`);
  }
  function saveItem() {
    if ((!editDraft.title.trim() && !editDraft.content.trim()) || !editingKey) return;
    const isHd = editingKey.startsWith('hd-');
    const idPart = editingKey.slice(3);
    const list = isHd ? hasDoneItems : willDoItems;
    const section: WeeklySection = isHd ? 'hd' : 'wd';
    const item: SimpleTaskItem = idPart === 'new'
      ? { ...editDraft, id: crypto.randomUUID(), authorId: currentUser.id, authorName: currentUser.name }
      : { ...editDraft, id: idPart }; // 수정 시 원 작성자 보존(editDraft 에 author 포함)
    const newItems = idPart === 'new' ? [...list, item] : list.map(i => i.id === idPart ? item : i);
    if (isHd) setHasDoneItems(newItems); else setWillDoItems(newItems);
    queueOps([{ kind: 'upsertItem', section, item }]);
    setEditingKey(null);
  }
  function deleteItem(section: 'hd' | 'wd', id: string) {
    if (section === 'hd') setHasDoneItems(hasDoneItems.filter(i => i.id !== id));
    else setWillDoItems(willDoItems.filter(i => i.id !== id));
    queueOps([{ kind: 'deleteItem', section, id }]);
  }
  async function toggleImportant(section: 'hd' | 'wd', id: string) {
    if (yearLocked) { toast.error(`${year}년은 확정된 연도입니다.`); return; }
    const list = section === 'hd' ? hasDoneItems : willDoItems;
    const item = list.find(i => i.id === id);
    if (!item) return;
    const turningOn = !item.important;
    // 주요 일반업무(goalId 없는 항목) 별표를 켤 때만 — 작성자 1인당 연간 5개 제한
    if (turningOn && !item.goalId) {
      const authorId = item.authorId ?? currentUser.id;
      try {
        const yearDocs = await getWeeklyTasksByMembersAndYear([{ id: authorId, organizationId: orgId }], year);
        // 작성자 본인 별표 + (작성자가 팀장이면) 다른 사람 업무를 본인 주요 업무로 지정한 것까지 합산
        const scopeDocs = await getScopeTeamWeeklyTasksByYear(authorId, orgId, year).catch(() => []);
        const starred = listMajorGeneral([...yearDocs, ...scopeDocs], authorId);
        if (starred.length >= MAX_MAJOR_GENERAL) {
          toast.error('주요 일반업무 별표는 1인당 연간 5개까지만 지정할 수 있습니다.');
          return;
        }
      } catch { /* 집계 실패 시 통과 */ }
    }
    const n = list.map(i => i.id === id ? { ...i, important: !i.important } : i);
    if (section === 'hd') setHasDoneItems(n); else setWillDoItems(n);
    // 별표만 변경 — 그사이 다른 사람이 고친 문구는 건드리지 않는다
    queueOps([{ kind: 'patchItem', section, id, patch: { important: !item.important } }]);
  }

  /** 팀장 별표 토글 — 작성자 별표와 별개. 자기평가 '업무 찾기'의 팀장 별표와 같은 값. 팀장 1인당 연 5개(본인 작성분 별표 포함). */
  async function toggleLeadStar(id: string) {
    if (yearLocked) { toast.error(`${year}년은 확정된 연도입니다.`); return; }
    const item = hasDoneItems.find(i => i.id === id);
    if (!item || item.goalId) return;
    const turningOn = !(item.starredBy ?? []).includes(currentUser.id);
    if (turningOn) {
      try {
        const [mine, scope] = await Promise.all([
          getWeeklyTasksByMembersAndYear([{ id: currentUser.id, organizationId: orgId }], year),
          getScopeTeamWeeklyTasksByYear(currentUser.id, orgId, year),
        ]);
        if (listMajorGeneral([...mine, ...scope], currentUser.id).length >= MAX_MAJOR_GENERAL) {
          toast.error('주요 일반업무 별표는 1인당 연간 5개까지만 지정할 수 있습니다.');
          return;
        }
      } catch { /* 집계 실패 시 통과 */ }
    }
    const op: WeeklyOp = { kind: 'setLeadStar', id, userId: currentUser.id, on: turningOn };
    setHasDoneItems(applyWeeklyOps({ hasDoneItems, willDoItems, goalProgress }, [op]).hasDoneItems);
    queueOps([op]);
  }

  // Has Done → Will Do 드래그 복사 — 손잡이(::)에서만 시작하므로 본문 텍스트 선택에는 영향 없음
  const [dragItemId, setDragItemId] = useState<string | null>(null);
  const dragItem = dragItemId ? hasDoneItems.find(i => i.id === dragItemId) : undefined;

  // 활성 전 주차(preActive)는 전부 일반업무로 다루므로 목표 연결 없이 복사
  const dropGoalIdOf = (item: SimpleTaskItem) => (preActive ? undefined : item.goalId || undefined);

  function copyToWillDo(item: SimpleTaskItem) {
    if (isBodyLocked || !canWriteGoalItem(item.goalId)) return;
    // 별표(important·starredBy)는 제외(차주 이월 시 연 5개 제한 우회 방지), 이월 마커도 제외. 작성자는 복사한 사람.
    const { title, content, participantIds } = item;
    const goalId = dropGoalIdOf(item);
    const copied: SimpleTaskItem = {
      id: crypto.randomUUID(), title, content,
      ...(goalId ? { goalId } : {}),
      ...(participantIds ? { participantIds: [...participantIds] } : {}),
      authorId: currentUser.id, authorName: currentUser.name,
    };
    setWillDoItems([...willDoItems, copied]);
    queueOps([{ kind: 'upsertItem', section: 'wd', item: copied }]);
    toast.success('다음 주 계획으로 복사했습니다.');
  }

  // Will Do 드롭 영역 — 같은 목표(또는 일반업무끼리)일 때만 허용
  function dropZoneProps(section: 'hd' | 'wd', goalId?: string) {
    if (section !== 'wd' || !dragItem || dropGoalIdOf(dragItem) !== goalId) return {};
    const allow = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; };
    return {
      onDragEnter: allow, onDragOver: allow,
      onDrop: (e: React.DragEvent) => { e.preventDefault(); copyToWillDo(dragItem); setDragItemId(null); },
      'data-drop-active': true,
    };
  }
  // 목표 블록 — 목표 순서 드래그 중이면 순서 변경 대상, 아니면 항목 복사 드롭 영역
  function goalBlockDropProps(section: 'hd' | 'wd', goalId: string) {
    if (!dragGoalId) return dropZoneProps(section, goalId);
    if (dragGoalId === goalId) return {};
    const allow = (e: React.DragEvent) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOverGoalId(goalId); };
    return {
      onDragEnter: allow, onDragOver: allow,
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverGoalId(p => p === goalId ? null : p);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        moveGoalTo(dragGoalId, goalId);
        setDragGoalId(null); setOverGoalId(null);
      },
      ...(overGoalId === goalId ? { 'data-drop-active': true } : {}),
    };
  }
  const DROP_ZONE_CLASS = 'data-[drop-active]:bg-blue-50 data-[drop-active]:ring-2 data-[drop-active]:ring-inset data-[drop-active]:ring-blue-300';

  function renderItemRow(section: 'hd' | 'wd', item: SimpleTaskItem, isGreen: boolean) {
    if (editing(section, item.id)) {
      return (
        <div key={item.id} className="p-3">
          <SimpleItemForm value={editDraft} onChange={setEditDraft} onSave={saveItem} onCancel={() => setEditingKey(null)} isNew={false} coreMode={!!item.goalId} participants={goalPerformers(item.goalId)} />
        </div>
      );
    }
    const hasTitle = !!item.title?.trim();
    return (
      <div key={item.id} className={cn('flex items-start gap-2.5 px-3 py-2.5 group hover:bg-gray-50 transition-colors', item.important && 'bg-amber-50/60')}>
        {section === 'hd' && !isBodyLocked && canWriteGoalItem(item.goalId) && (
          <span draggable title="드래그하여 다음 주 계획(Will Do)으로 복사"
            onDragStart={e => {
              e.dataTransfer.effectAllowed = 'copy';
              e.dataTransfer.setData('application/x-weekly-item', item.id);
              const row = e.currentTarget.parentElement;
              if (row) e.dataTransfer.setDragImage(row, 12, 12);
              setDragItemId(item.id);
            }}
            onDragEnd={() => setDragItemId(null)}
            className="hidden md:block shrink-0 mt-0.5 -ml-1 py-0.5 select-none cursor-grab active:cursor-grabbing text-gray-300 hover:text-blue-500 transition-colors">
            <GripVertical className="h-4 w-4" />
          </span>
        )}
        {/* 별표(주요 일반업무실적)는 일반업무 항목에만 — 본문 잠금(과거 주차)이어도 편집권자/미확정연도면 토글 가능 */}
        {isGreen && editable && !yearLocked && !item.goalId && (
          <button onClick={() => toggleImportant(section, item.id)} title={item.important ? '중요 해제' : '중요 표시 (자기평가 주요 일반업무 연동, 연 5개)'}
            className={cn('shrink-0 mt-0.5 rounded p-0.5 transition-colors', item.important ? 'text-amber-500' : 'text-gray-300 hover:text-amber-400')}>
            <Star className={cn('h-4 w-4', item.important && 'fill-amber-400')} />
          </button>
        )}
        {isGreen && !(editable && !yearLocked) && item.important && !item.goalId && (
          <Star className="h-4 w-4 shrink-0 mt-0.5 text-amber-500 fill-amber-400" />
        )}
        {/* 팀장 별표(남색) — 다른 사람이 쓴 일반업무를 팀장이 본인의 주요 일반업무로 지정. 작성자 별표(노랑)와 별개 */}
        {(() => {
          if (!isGreen || item.goalId) return null;
          const mineLead = (item.starredBy ?? []).includes(currentUser.id);
          // (2026-12) 팀장만 → 누구나: 다른 사람이 대신 적어 준 업무도 본인의 주요 일반업무로 지정할 수 있어야 한다
          const canToggle = editable && !yearLocked && (item.authorId ?? '') !== currentUser.id;
          if (canToggle) return (
            <button onClick={() => toggleLeadStar(item.id)} title={mineLead ? '내 별표 해제' : '내 별표 — 다른 사람이 작성한 업무를 내 자기평가 주요 일반업무로 지정 (연 5개)'}
              className={cn('shrink-0 mt-0.5 rounded p-0.5 transition-colors', mineLead ? 'text-indigo-500' : 'text-gray-300 hover:text-indigo-400')}>
              <Star className={cn('h-4 w-4', mineLead && 'fill-indigo-400')} />
            </button>
          );
          if ((item.starredBy?.length ?? 0) > 0) return (
            <span title="다른 사람이 본인의 주요 일반업무로 지정한 업무" className="shrink-0 mt-1"><Star className="h-3.5 w-3.5 text-indigo-400 fill-indigo-300" /></span>
          );
          return null;
        })()}
        <div className="flex-1 min-w-0">
          {hasTitle ? (
            <>
              <p className="text-sm font-medium text-gray-800 leading-snug">{item.title}</p>
              {item.content && <p className="text-xs text-gray-500 mt-0.5 leading-relaxed whitespace-pre-wrap">{item.content}</p>}
            </>
          ) : (
            <p className="text-sm text-gray-700 leading-relaxed whitespace-pre-wrap">{item.content}</p>
          )}
          {item.goalId && (item.participantIds?.length ?? 0) > 0 && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-gray-400">참여</span>
              {item.participantIds!.map(pid => (
                <span key={pid} className="rounded-full bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-600">{userNames[pid] ?? '?'}</span>
              ))}
            </div>
          )}
        </div>
        {/* 핵심업무 실적은 참여인원 칩이 작성자를 포함하므로 별도 작성자 배지 생략(레거시·일반업무는 유지) */}
        {(!item.goalId || !(item.participantIds?.length)) && <AuthorBadge name={item.authorName} />}
        {!isBodyLocked && canWriteGoalItem(item.goalId) && (
          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity shrink-0">
            <button onClick={() => openEdit(section, item)} className="rounded p-1 text-gray-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"><Pencil className="h-3.5 w-3.5" /></button>
            <button onClick={() => deleteItem(section, item.id)} className="rounded p-1 text-gray-400 hover:text-red-500 hover:bg-red-50 transition-colors"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        )}
      </div>
    );
  }

  function renderAdd(section: 'hd' | 'wd', goalId: string | undefined) {
    const isAddingHere = editingKey === `${section}-new` && (editDraft.goalId ?? undefined) === goalId;
    const isCore = !!goalId;
    if (isAddingHere) {
      return <div className="p-3"><SimpleItemForm value={editDraft} onChange={setEditDraft} onSave={saveItem} onCancel={() => setEditingKey(null)} isNew coreMode={isCore} participants={goalPerformers(goalId)} /></div>;
    }
    if (isBodyLocked) return null;
    // 핵심업무는 해당 목표의 수행자/공동수행자만 추가 가능
    if (isCore && !canWriteGoalItem(goalId)) {
      return <div className="px-3 py-1.5 text-[11px] text-gray-300">수행자만 진행사항을 추가할 수 있습니다.</div>;
    }
    return (
      <div className="px-3 py-2">
        <button onClick={() => openNew(section, goalId)} className="flex items-center gap-1.5 text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors">
          <Plus className="h-3.5 w-3.5" /> {isCore ? '진행사항 추가' : '업무 추가'}
        </button>
      </div>
    );
  }

  // 표시할 핵심목표 — 완료 목표는 완료 주차까지만. 읽기전용(임원 등, !editable) 뷰에서는 항목 있는 목표만.
  function goalsToShowFor(items: SimpleTaskItem[]): Goal[] {
    const viewedKey = year * 100 + week;
    return activeGoals.filter(g => {
      if (g.status === 'COMPLETED') {
        const at = g.completionExecApprovedAt ?? g.updatedAt;
        if (!at) return false;
        const w = getISOWeek(at instanceof Date ? at : new Date(at));
        if (viewedKey > (w.year * 100 + w.week)) return false;
      }
      // 임원 등 읽기전용 뷰: 해당 섹션에 진행사항이 기록된 목표만 노출
      if (!editable && !items.some(i => i.goalId === g.id)) return false;
      return true;
    });
  }

  function secHeader(items: SimpleTaskItem[], isGreen: boolean) {
    return (
      <div className={cn('px-4 py-2.5 border-b flex items-center gap-2', isGreen ? 'bg-green-50' : 'bg-gray-50')}>
        <span className={cn('text-xs font-bold uppercase tracking-wide', isGreen ? 'text-green-700' : 'text-gray-700')}>
          {isGreen ? 'Has Done — 이번 주 실적' : 'Will Do — 다음 주 계획'}
        </span>
        <span className={cn('text-xs', isGreen ? 'text-green-500' : 'text-gray-400')}>{items.length}건</span>
      </div>
    );
  }

  function generalBlock(section: 'hd' | 'wd', items: SimpleTaskItem[], isGreen: boolean) {
    const general = preActive ? items : items.filter(i => !i.goalId); // 활성 전 주차: 전부 일반업무로 표시
    return (
      <div {...dropZoneProps(section, undefined)} className={cn('h-full', DROP_ZONE_CLASS)}>
        <div className="px-4 py-1.5 bg-gray-100/70 border-b text-[11px] font-bold text-gray-600">일반업무</div>
        <div className="divide-y">{general.map(it => renderItemRow(section, it, isGreen))}</div>
        {renderAdd(section, undefined)}
      </div>
    );
  }

  // 단일 목표 블록 — 목표 헤더(제목·진행률·순서) + 항목 + 추가 버튼
  function goalBlockFor(section: 'hd' | 'wd', g: Goal, items: SimpleTaskItem[], isGreen: boolean) {
    const gItems = items.filter(i => i.goalId === g.id);
    const pct = goalProgress[g.id] ?? g.progress ?? 0;
    return (
      <div key={g.id} {...goalBlockDropProps(section, g.id)} className={cn('h-full border-b last:border-b-0', DROP_ZONE_CLASS)}>
        <div className="flex items-center gap-2 px-3 py-2 bg-gray-50/60">
          {/* 골 블록 순서 변경 — Has Done 섹션에서만 노출(순서는 양쪽 공통 반영) */}
          {isGreen && !isBodyLocked && activeGoals.length > 1 && (
            <span draggable={!reordering} title="드래그하여 목표 순서 변경"
              onDragStart={e => {
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('application/x-weekly-goal', g.id);
                const header = e.currentTarget.parentElement;
                if (header) e.dataTransfer.setDragImage(header, 12, 12);
                setDragGoalId(g.id);
              }}
              onDragEnd={() => { setDragGoalId(null); setOverGoalId(null); }}
              className="hidden md:block shrink-0 -ml-1 py-0.5 select-none cursor-grab active:cursor-grabbing text-gray-400 hover:text-blue-600 transition-colors">
              <GripVertical className="h-4 w-4" />
            </span>
          )}
          <span className="flex-1 text-sm font-semibold text-gray-800 truncate" title={g.title}>{g.title}</span>
          {isGreen && (
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[11px] text-gray-400">진행률</span>
              {/* 진행률 수정은 목표 소유자/공동수행자만 — 그 외(같은 팀이라도)는 읽기 전용 */}
              {(isBodyLocked || !canWriteGoalItem(g.id)) ? (
                <span className="text-sm font-medium text-blue-600">{pct}%</span>
              ) : (
                <>
                  <input type="number" min={0} max={100} value={pct}
                    onChange={e => {
                      const v = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                      const next = { ...goalProgress, [g.id]: v };
                      setGoalProgress(next);
                      queueOps([{ kind: 'setProgress', goalId: g.id, value: v }]);
                    }}
                    className="w-14 rounded border border-gray-200 px-1.5 py-0.5 text-sm text-right" />
                  <span className="text-[11px] text-gray-400">%</span>
                </>
              )}
            </div>
          )}
        </div>
        <div className="divide-y">{gItems.map(it => renderItemRow(section, it, isGreen))}</div>
        {renderAdd(section, g.id)}
      </div>
    );
  }

  function coreBlock(section: 'hd' | 'wd', items: SimpleTaskItem[], isGreen: boolean) {
    const goalsToShow = goalsToShowFor(items);
    if (goalsToShow.length === 0) return null;
    return (
          <div>
            <div className="px-4 py-1.5 bg-blue-50/70 border-b text-[11px] font-bold text-blue-700">핵심업무</div>
            {goalsToShow.map(g => goalBlockFor(section, g, items, isGreen))}
          </div>
    );
  }

  // 컬럼 단일 카드 — 모바일(및 폴백): 헤더 + 핵심업무 + 일반업무
  function renderColumnCard(section: 'hd' | 'wd', items: SimpleTaskItem[], isGreen: boolean) {
    return (
      <div className="rounded-xl border bg-white overflow-hidden">
        {secHeader(items, isGreen)}
        {coreBlock(section, items, isGreen)}
        {generalBlock(section, items, isGreen)}
      </div>
    );
  }

  async function postComment() {
    if (!commentDraft.trim()) return;
    if (yearLocked) { toast.error(`${year}년은 확정된 연도입니다. 코멘트를 작성할 수 없습니다.`); return; }
    setPosting(true);
    try {
      const entry = await addLeadComment(orgId, year, week, currentUser.id, currentUser.name, commentDraft.trim());
      setLeadComments(prev => [...prev, entry]);
      setCommentDraft('');
    } catch { toast.error('코멘트 등록에 실패했습니다.'); }
    finally { setPosting(false); }
  }
  async function saveEditComment(commentId: string) {
    if (!editingText.trim()) return;
    if (yearLocked) { toast.error(`${year}년은 확정된 연도입니다.`); return; }
    try {
      await updateLeadComment(orgId, year, week, commentId, editingText.trim());
      setLeadComments(prev => prev.map(c => c.id === commentId ? { ...c, text: editingText.trim(), editedAt: new Date() } : c));
    } catch { toast.error('수정에 실패했습니다.'); }
    setEditingCommentId(null); setEditingText('');
  }
  async function removeComment(commentId: string) {
    if (yearLocked) { toast.error(`${year}년은 확정된 연도입니다.`); return; }
    if (!confirm('이 코멘트를 삭제하시겠습니까?')) return;
    try {
      await deleteLeadComment(orgId, year, week, commentId);
      setLeadComments(prev => prev.filter(c => c.id !== commentId));
    } catch { toast.error('삭제에 실패했습니다.'); }
  }

  // 인쇄 — A4 세로, 표 형식(가로: Has Done/Will Do, 세로: 핵심업무/일반업무). 코멘트 제외.
  function handlePrint() {
    const esc = (s?: string) => (s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // 줄내림 일관 적용 — 제목/내용 모두 \n 을 <br> 로 변환해 항상 반영
    const escBr = (s?: string) => esc(s).replace(/\n/g, '<br>');
    const titleById = new Map(activeGoals.map(g => [g.id, g.title]));
    const progressById = new Map(activeGoals.map(g => [g.id, g.progress ?? 0]));
    const itemLi = (i: SimpleTaskItem) => {
      const main = escBr(i.title || i.content);
      const sub = i.title && i.content ? `<div class="sub">${escBr(i.content)}</div>` : '';
      // 참여인원(핵심업무 수행자) 우선 — 없으면 작성자. 항상 별도 줄(블록)로 최하단 배치.
      const partNames = (i.participantIds ?? []).map(id => userNames[id]).filter(Boolean);
      const who = partNames.length
        ? `<div class="au">참여 ${esc(partNames.join(', '))}</div>`
        : (i.authorName ? `<div class="au">작성자 ${esc(i.authorName)}</div>` : '');
      return `<li>${main}${sub}${who}</li>`;
    };
    // 핵심업무 셀 — 목표별 그룹(진행률은 Has Done 만)
    const goalOrder = new Map(activeGoals.map((g, idx) => [g.id, idx]));
    // 화면과 동일한 목표 가시성 규칙 — 완료 목표는 완료한 주차까지만 인쇄(그 이후 주차에서는 제외)
    const viewedKey = year * 100 + week;
    const visibleGoalIds = new Set(activeGoals.filter(g => {
      if (g.status !== 'COMPLETED') return true;
      const at = g.completionExecApprovedAt ?? g.updatedAt;
      if (!at) return false;
      const w = getISOWeek(at instanceof Date ? at : new Date(at));
      return viewedKey <= (w.year * 100 + w.week);
    }).map(g => g.id));
    // 진척률은 Firestore 문서에서 온 값 — 숫자가 아닌 값(문자열 등)이 인쇄 HTML 에 그대로 들어가지 않도록 숫자로 고정
    const pctNum = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0; };
    const coreCell = (items: SimpleTaskItem[], showPct: boolean) => {
      const goalIds = [...new Set(items.filter(i => i.goalId && visibleGoalIds.has(i.goalId)).map(i => i.goalId!))]
        // 화면(핵심목표)과 동일 순서로 정렬 — Has Done/Will Do 순서 어긋남 방지
        .sort((a, b) => (goalOrder.get(a) ?? 999) - (goalOrder.get(b) ?? 999));
      if (!goalIds.length) return '<span class="empty">—</span>';
      return goalIds.map(gid => {
        const gItems = items.filter(i => i.goalId === gid);
        const pct = showPct ? ` <span class="pct">진척률 (${pctNum(goalProgress[gid] ?? progressById.get(gid) ?? 0)}) %</span>` : '';
        return `<div class="g"><div class="gt">${esc(titleById.get(gid) ?? '핵심목표')}${pct}</div><ul>${gItems.map(itemLi).join('')}</ul></div>`;
      }).join('');
    };
    // 일반업무 셀
    const genCell = (items: SimpleTaskItem[]) => {
      const g = items.filter(i => !i.goalId);
      return g.length ? `<ul class="gen">${g.map(itemLi).join('')}</ul>` : '<span class="empty">—</span>';
    };
    const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>주간업무보고 ${year}년 ${week}주차</title>
<style>
  @page { size: A4 portrait; margin: 11mm; }
  *{ box-sizing:border-box; }
  html,body{ width:100%; }
  body{ font-family:'Malgun Gothic','맑은 고딕',sans-serif; color:#111; margin:0; font-size:12.7px; }
  h1{ font-size:20px; margin:0 0 2px; }
  .period{ color:#555; font-size:13px; margin-bottom:10px; }
  table{ width:100%; max-width:100%; border-collapse:collapse; table-layout:fixed; }
  th,td{ border:1px solid #333; padding:6px 6px; vertical-align:top; word-break:break-word; overflow-wrap:anywhere; }
  thead th{ background:#e5e7eb; text-align:center; font-size:14px; padding:6px; }
  .rowlabel{ width:56px; background:#f1f5f9; text-align:center; font-weight:700; font-size:13px; vertical-align:middle; }
  .colcell{ width:calc((100% - 56px)/2); }
  .g{ margin-bottom:6px; }
  .gt{ font-weight:700; background:#eef2ff; padding:2px 5px; border-radius:3px; word-break:break-word; overflow-wrap:anywhere; }
  .pct{ color:#2563eb; white-space:nowrap; }
  ul{ margin:3px 0 0; padding-left:15px; }
  li{ margin:1.5px 0; line-height:1.38; word-break:break-word; overflow-wrap:anywhere; }
  ul.gen li{ margin:6px 0; line-height:1.5; }
  ul.gen .sub{ margin-top:3px; }
  .au{ display:block; margin-top:2px; color:#6b7280; font-size:11px; }
  .sub{ color:#555; white-space:pre-wrap; word-break:break-word; overflow-wrap:anywhere; }
  .empty{ color:#bbb; }
</style></head><body>
  <h1>주간업무보고</h1>
  <div class="period">${year}년 ${week}주차 (${fmtDate(start)} ~ ${fmtDate(end)})</div>
  <table>
    <thead><tr><th class="rowlabel"></th><th>Has Done (이번 주 실적)</th><th>Will Do (다음 주 계획)</th></tr></thead>
    <tbody>
      <tr><td class="rowlabel">핵심<br>업무</td><td class="colcell">${coreCell(hasDoneItems, true)}</td><td class="colcell">${coreCell(willDoItems, false)}</td></tr>
      <tr><td class="rowlabel">일반<br>업무</td><td class="colcell">${genCell(hasDoneItems)}</td><td class="colcell">${genCell(willDoItems)}</td></tr>
    </tbody>
  </table>
</body></html>`;
    const w = window.open('', '_blank', 'width=900,height=1000');
    if (!w) { toast.error('팝업이 차단되었습니다. 팝업 허용 후 다시 시도하세요.'); return; }
    w.document.write(html);
    w.document.close();
    w.focus();
    setTimeout(() => { w.print(); }, 250);
  }

  if (loading) {
    return <div className="space-y-3">{[1, 2].map(i => <div key={i} className="h-36 animate-pulse rounded-xl bg-gray-100" />)}</div>;
  }

  // 렌더 전용(M 숨김 적용) — 저장은 원본 state(hasDoneItems/willDoItems)로 하여 M 항목 보존.
  const hdView = viewItems(hasDoneItems);
  const wdView = viewItems(willDoItems);
  // 연말 안내 — '다음 주 계획'에 핵심업무(목표) 칸이 실제로 떠 있을 때만 보인다.
  // 칸 표시와 같은 판정(goalsToShowFor)을 쓴다: 목표가 모두 이전 주에 완료된 팀은 칸이 없으므로 안내도 없다.
  const showYearEndNotice = yearEndWeek && editable && !isBodyLocked && !preActive && goalsToShowFor(wdView).length > 0;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        {activeGoals.length > 0 && (
          <p className="text-xs text-gray-400 flex-1">
            핵심업무목표는 핵심업무 영역에 자동 표시됩니다. 진행사항·진행률을 입력하면 골카드 진행상황에 자동 반영되며, <span className="font-medium text-blue-600">입력자</span>가 표시됩니다.
          </p>
        )}
        <span className={cn('text-xs transition-opacity ml-auto', saveStatus === 'idle' ? 'opacity-0' : 'opacity-100', saveStatus === 'saving' ? 'text-gray-400' : 'text-green-600 font-medium')}>
          {saveStatus === 'saving' ? '저장 중...' : '✓ 저장됨'}
        </span>
        {editable && !isBodyLocked && (
          <Button size="sm" onClick={() => queueOps([], true)} className="gap-1.5 shrink-0">
            <Save className="h-4 w-4" /> {preActive ? '저장' : '저장 · 목표연동'}
          </Button>
        )}
        <Button variant="outline" size="sm" onClick={handlePrint} className="gap-1.5 shrink-0">
          <Printer className="h-4 w-4" /> 인쇄
        </Button>
      </div>

      {editable && new Date() >= lockAt && !isBetaPastEditOpen() && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-700">
          작성 마감(익주 월요일)이 지나 본문(실적/계획)은 읽기 전용입니다. 코멘트는 계속 가능합니다.
        </div>
      )}

      {preActive && !yearLoading && (
        <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-700">
          <Info className="h-4 w-4 shrink-0 mt-0.5 text-blue-500" />
          <span>
            <b>{year}년은 아직 활성화 전입니다.</b> 지난 연도 평가 마무리 후 연도가 전환되면 {year}년 핵심업무(목표)가 표시됩니다.
            지금은 <b>일반업무만</b> 입력할 수 있습니다.
          </span>
        </div>
      )}

      {showYearEndNotice && (
        <div className="flex items-start gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm text-blue-700">
          <Info className="h-4 w-4 shrink-0 mt-0.5 text-blue-500" />
          <span>
            <b>{year}년의 마지막 주입니다.</b> 핵심업무(목표)의 다음 주 계획은 {year + 1}년으로 넘어가지 않습니다.
            일반업무 계획은 평소처럼 다음 주 실적으로 넘어갑니다.
          </span>
        </div>
      )}

      {/* 모바일: 컬럼별 단일 카드 스택 */}
      <div className="md:hidden space-y-4">
        {renderColumnCard('hd', hdView, true)}
        {renderColumnCard('wd', wdView, false)}
      </div>
      {/* 데스크톱: 동일 핵심목표의 Has Done/Will Do 블록을 목표별 행으로 좌우 정렬.
          한쪽에 진행사항이 없는 목표(읽기전용 뷰에서 생략되는 쪽)는 그 칸을 공백으로 두어 라인을 유지한다. */}
      {(() => {
        const goalsHd = goalsToShowFor(hdView);
        const goalsWd = goalsToShowFor(wdView);
        const hdSet = new Set(goalsHd.map(g => g.id));
        const wdSet = new Set(goalsWd.map(g => g.id));
        const unionGoals = activeGoals.filter(g => hdSet.has(g.id) || wdSet.has(g.id));
        return (
          <div className="hidden md:grid grid-cols-2 gap-x-4 gap-y-3 items-stretch">
            <div className="rounded-xl border bg-white overflow-hidden">{secHeader(hdView, true)}</div>
            <div className="rounded-xl border bg-white overflow-hidden">{secHeader(wdView, false)}</div>
            {unionGoals.length > 0 && (
              /* 핵심업무 — 하나의 박스 안에서 목표별 행(좌 hd / 우 wd) + 행 구분선. 없는 쪽 칸은 공백. */
              <div className="col-span-2 rounded-xl border bg-white overflow-hidden">
                <div className="grid grid-cols-2">
                  <div className="bg-blue-50/70 px-4 py-1.5 text-[11px] font-bold text-blue-700 border-b border-r">핵심업무</div>
                  <div className="bg-blue-50/70 px-4 py-1.5 text-[11px] font-bold text-blue-700 border-b">핵심업무</div>
                  {unionGoals.map((g, idx) => {
                    const rowBorder = idx === unionGoals.length - 1 ? '' : 'border-b';
                    return (
                      <Fragment key={g.id}>
                        <div className={cn('border-r min-w-0', rowBorder)}>
                          {hdSet.has(g.id) ? goalBlockFor('hd', g, hdView, true) : null}
                        </div>
                        <div className={cn('min-w-0', rowBorder)}>
                          {wdSet.has(g.id) ? goalBlockFor('wd', g, wdView, false) : null}
                        </div>
                      </Fragment>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="rounded-xl border bg-white overflow-hidden">{generalBlock('hd', hdView, true)}</div>
            <div className="rounded-xl border bg-white overflow-hidden">{generalBlock('wd', wdView, false)}</div>
          </div>
        );
      })()}

      {/* 참여 공동업무(TF) — 다른 팀이 소유한 공동목표에 내가 참여한 경우. 본인에게만 표시. */}
      {showCollabTF && (
        <CollabTFSection year={year} week={week} weekStart={start} weekEnd={end}
          currentUser={currentUser} myOrgId={orgId} locked={yearLocked} />
      )}

      {/* 코멘트 — 본인 + 조직 체인(팀장·본부장·임원) 스레드 */}
      <div className="rounded-xl border border-blue-200 bg-blue-50 p-5 space-y-3">
        <p className="text-sm font-semibold text-blue-700">코멘트</p>
        {leadComments.length === 0 ? (
          <p className="text-xs text-blue-400 italic">아직 작성된 코멘트가 없습니다.</p>
        ) : (
          <div className="space-y-3">
            {leadComments.map(c => {
              const isOwn = c.authorId === currentUser.id;
              const isEditing = editingCommentId === c.id;
              return (
                <div key={c.id} className="rounded-lg bg-white border border-blue-100 px-4 py-3 space-y-1 group">
                  <div className="flex items-center gap-2 text-xs text-gray-400">
                    <span className="font-medium text-blue-700">{c.authorName}</span>
                    <span>·</span>
                    <span>{c.createdAt.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                    {c.editedAt && <span className="text-gray-300">(수정됨)</span>}
                    {isOwn && !isEditing && !yearLocked && (
                      <span className="ml-auto opacity-0 group-hover:opacity-100 flex gap-1 transition-opacity">
                        <button onClick={() => { setEditingCommentId(c.id); setEditingText(c.text); }} className="text-blue-500 hover:text-blue-700">수정</button>
                        <span>·</span>
                        <button onClick={() => removeComment(c.id)} className="text-red-500 hover:text-red-700">삭제</button>
                      </span>
                    )}
                  </div>
                  {isEditing ? (
                    <div className="space-y-1.5">
                      <textarea rows={2} value={editingText} onChange={e => setEditingText(e.target.value)} className="w-full resize-none rounded-md border border-blue-300 bg-white px-2 py-1.5 text-sm" />
                      <div className="flex justify-end gap-2 text-xs">
                        <button onClick={() => { setEditingCommentId(null); setEditingText(''); }} className="text-gray-500 hover:text-gray-700">취소</button>
                        <button onClick={() => saveEditComment(c.id)} className="text-blue-600 font-medium hover:text-blue-800">저장</button>
                      </div>
                    </div>
                  ) : (
                    <p className="text-sm text-gray-700 whitespace-pre-wrap leading-relaxed">{c.text}</p>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {!yearLocked && (
          <div className="flex items-end gap-2 pt-1">
            <textarea rows={2} value={commentDraft} onChange={e => setCommentDraft(e.target.value)} placeholder="코멘트를 입력하세요"
              className="flex-1 resize-none rounded-lg border border-blue-200 bg-white px-3 py-2 text-sm placeholder:text-gray-300 focus:outline-none focus:ring-2 focus:ring-blue-500" />
            <Button size="sm" disabled={posting || !commentDraft.trim()} onClick={postComment}>{posting ? '등록 중…' : '등록'}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

// ── 산하 팀 현황 (팀장·본부장 — 본인 팀 외 산하 팀 read-only) ───────────
function ScopeTeamsView({ year, week, teams, orgs, currentUser, currentUserRole, locked }: {
  locked?: boolean;
  year: number; week: number;
  teams: Organization[];          // 본인 팀 제외, 산하 leaf 팀들 (호출 측에서 계산)
  orgs: Organization[];
  currentUser: { id: string; name: string };
  currentUserRole?: string;       // 팀장 역할 본부 책임자 판정용
}) {
  const [activeId, setActiveId] = useState('');
  useEffect(() => {
    setActiveId(prev => teams.some(o => o.id === prev) ? prev : (teams[0]?.id ?? ''));
  }, [teams]);

  function teamPath(team: Organization): string {
    const labels: string[] = [team.name];
    let cur = team.parentId ? orgs.find(o => o.id === team.parentId!) : undefined;
    while (cur) { labels.unshift(cur.name); cur = cur.parentId ? orgs.find(o => o.id === cur!.parentId!) : undefined; }
    return labels.join(' · ');
  }

  if (teams.length === 0) return <p className="max-w-6xl rounded-xl border bg-white p-8 text-center text-sm text-gray-400">산하 다른 팀이 없습니다.</p>;

  const active = teams.find(o => o.id === activeId);
  return (
    <div className="space-y-3 max-w-6xl">
      <div className="flex gap-1 border-b bg-white px-1 pt-1 overflow-x-auto">
        {teams.map(o => (
          <button key={o.id} onClick={() => setActiveId(o.id)} title={teamPath(o)}
            className={cn('px-4 py-2 text-sm font-medium rounded-t border-b-2 -mb-px transition-colors whitespace-nowrap',
              activeId === o.id ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700')}>
            {o.name}
          </button>
        ))}
      </div>
      {active && (() => {
        // 해당 산하 팀의 리더(팀장) 또는 그 팀의 부모(본부) 리더인 팀장 역할 본부 책임자면 편집 가능.
        const parent = active.parentId ? orgs.find(p => p.id === active.parentId) : undefined;
        const iLeadParent = currentUserRole === 'TEAM_LEAD' && !!parent && parent.leaderId === currentUser.id;
        const canEdit = !locked && (active.leaderId === currentUser.id || iLeadParent);
        return (
          <>
            <p className="text-xs text-gray-400">{teamPath(active)}</p>
            <TeamWeeklyForm orgId={active.id} year={year} week={week} editable={canEdit} currentUser={currentUser} />
          </>
        );
      })()}
    </div>
  );
}

// ── 임원 / CEO 조직 업무 현황 ──────────────────────────────
function OrgTasksView({ allOrgs: isAllOrgs }: { allOrgs: boolean }) {
  const { userProfile } = useAuth();
  const today = getISOWeek(new Date());
  // 임원·CEO 기본 = 전주(지난 주 보고를 검토하는 용도 — 이번 주는 아직 작성 중). '이번 주' 버튼으로 현재 주 이동.
  const defaultWk = prevWeek(today.year, today.week);
  const [year, setYear] = useState(defaultWk.year);
  const [week, setWeek] = useState(defaultWk.week);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeTeamId, setActiveTeamId] = useState<string | null>(null);
  // 간편평가 조직(주간업무보고를 쓰지 않는다)은 팀 탭에서 뺀다 — lib/simple-eval.ts
  const [simpleEvalOrgs, setSimpleEvalOrgs] = useState<Set<string>>(new Set());
  const { start, end } = getWeekRange(year, week);
  const isCurrentWeek = year === today.year && week === today.week;

  useEffect(() => {
    if (!userProfile) return;
    setLoading(true);
    (async () => {
      const [allUsersList, allOrgsList] = await Promise.all([getAllUsers(), getOrganizations().then(os => os.filter(o => !o.archivedAt))]);
      setSimpleEvalOrgs(simpleEvalOrgIds(allOrgsList));
      const scopeOrgIds: string[] = isAllOrgs
        ? allOrgsList.map(o => o.id)
        : (() => {
            const byOrg = userProfile!.organizationId ? findDescendantIds(userProfile!.organizationId, allOrgsList) : [];
            const byLead = allOrgsList.filter(o => o.leaderId === userProfile!.id).flatMap(o => findDescendantIds(o.id, allOrgsList));
            return [...new Set([...byOrg, ...byLead])];
          })();
      setUsers(allUsersList.filter(u => u.id !== userProfile!.id && scopeOrgIds.includes(u.organizationId)));
      setOrgs(allOrgsList.filter(o => scopeOrgIds.includes(o.id)));
      setLoading(false);
    })().catch(console.error);
  }, [userProfile, isAllOrgs]);

  // 산하 팀 목록 — TEAM + 작성 대상자 있는 HEADQUARTERS, 트리 DFS 정렬
  const teams = (() => {
    const filtered = orgs.filter(o => {
      if (simpleEvalOrgs.has(o.id)) return false;
      if (o.type === 'TEAM') return true;
      if (o.type === 'HEADQUARTERS') {
        // 본부 주간보고 탭은 '본부 소속으로 실제 작성하는 인원'이 있을 때만.
        // 팀장 역할 본부장(리더)은 산하 팀에 작성하므로 제외 → 그 본부장만 있는 본부는 탭 미노출.
        return users.some(u => u.organizationId === o.id
          && (u.role === 'MEMBER' || u.role === 'TEAM_LEAD')
          && !(u.role === 'TEAM_LEAD' && o.leaderId === u.id));
      }
      return false;
    });
    const typeRank: Record<string, number> = { COMPANY: 0, DIVISION: 1, HEADQUARTERS: 2, TEAM: 3 };
    const orgIdSet = new Set(orgs.map(o => o.id));
    const orderMap = new Map<string, number>();
    let idx = 0;
    const sortSiblings = (list: Organization[]) => list.sort((a, b) => {
      const ra = typeRank[a.type] ?? 99, rb = typeRank[b.type] ?? 99;
      return ra !== rb ? ra - rb : a.name.localeCompare(b.name);
    });
    function visit(node: Organization) { orderMap.set(node.id, idx++); for (const c of sortSiblings(orgs.filter(o => o.parentId === node.id))) visit(c); }
    for (const r of sortSiblings(orgs.filter(o => !o.parentId || !orgIdSet.has(o.parentId)))) visit(r);
    return filtered.sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
  })();

  useEffect(() => {
    if (teams.length === 0) { setActiveTeamId(null); return; }
    if (!activeTeamId || !teams.find(t => t.id === activeTeamId)) setActiveTeamId(teams[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teams, activeTeamId]);

  function teamPath(team: Organization): string {
    const labels: string[] = [team.name];
    let cur = team.parentId ? orgs.find(o => o.id === team.parentId!) : undefined;
    while (cur) { labels.unshift(cur.name); cur = cur.parentId ? orgs.find(o => o.id === cur!.parentId!) : undefined; }
    return labels.join(' · ');
  }

  const activeTeam = teams.find(t => t.id === activeTeamId);

  return (
    <div className="flex flex-col h-full">
      <Header title="주간업무보고" />
      <div className="flex-1 overflow-y-auto p-6 space-y-4">
        <WeekNav year={year} week={week} start={start} end={end}
          isCurrentWeek={isCurrentWeek} saveStatus="idle"
          onPrev={() => { const p = prevWeek(year, week); setYear(p.year); setWeek(p.week); }}
          onNext={() => { const n = nextWeek(year, week); setYear(n.year); setWeek(n.week); }}
          onPrev5={() => { const p = jumpWeeks(year, week, -5); setYear(p.year); setWeek(p.week); }}
          onNext5={() => { const n = jumpWeeks(year, week, 5); setYear(n.year); setWeek(n.week); }}
          onToday={() => { setYear(today.year); setWeek(today.week); }}
          onSelect={(y, w) => { setYear(y); setWeek(w); }}
        />
        <h4 className="text-sm font-semibold text-gray-700">{isAllOrgs ? '전체 조직' : '담당 조직'} 주간 업무 현황</h4>
        {loading ? (
          <div className="space-y-3">{[1, 2, 3].map(i => <div key={i} className="h-12 animate-pulse rounded-xl bg-gray-100" />)}</div>
        ) : teams.length === 0 ? (
          <p className="text-center text-sm text-gray-400 py-8 rounded-xl border bg-white">표시할 팀이 없습니다.</p>
        ) : (
          <div className="space-y-3 max-w-6xl">
            <div className="flex gap-1 overflow-x-auto border-b border-gray-200 px-1 pb-px">
              {teams.map(t => (
                <button key={t.id} onClick={() => setActiveTeamId(t.id)} title={teamPath(t)}
                  className={cn('shrink-0 px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap',
                    activeTeamId === t.id ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-500 hover:text-gray-800')}>
                  {t.name}
                </button>
              ))}
            </div>
            {activeTeam && userProfile && (
              <>
                <p className="text-xs text-gray-400">{teamPath(activeTeam)}</p>
                <TeamWeeklyForm orgId={activeTeam.id} year={year} week={week} editable={false} currentUser={{ id: userProfile.id, name: userProfile.name }} />
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
