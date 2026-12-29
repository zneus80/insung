'use client';

/**
 * 간편평가 화면 — 업무목표계획서와 연말 실적·평가. (2026-12-28, 연말 실적·평가 2026-12-29)
 *
 * 두 메뉴가 이 화면을 쓴다(mode):
 *  · work — 대상자·책임자의 '업무목표계획서'(/simple-plan)
 *      내 계획서: 대상자(간편평가 조직의 팀원·팀장)가 작성 → 승인 요청 → 팀장 → 실장 승인 → 확정
 *        지정 조직의 책임자(실장)는 위에 승인자가 없어 제출하면 바로 확정된다.
 *      내 실적: 연말에 확정된 계획서 항목마다 실적 내용과 본인 점수를 적어 제출한다(세부 실적 내역).
 *        점수는 항목의 가중치가 만점이다. 평가 점수와 진행 상황은 본인에게 보이지 않는다.
 *      승인·평가: 책임자는 본인이 단계에 든 사람의 계획서를 승인·반려하고, 연말에는 실적 내역을 보고 항목별 점수를 준다.
 *  · overview — 전체 열람자(HR 마스터·HR 관리자·최고관리자)의 '간편평가조직'(/admin/simple-eval · 메뉴는 'HR 이력' 묶음. 2026-12-29 개발자 결정)
 *      간편평가 대상자 전원의 계획서·실적·평가 진행을 조회만 한다. 종전 '업무목표계획서' 메뉴의 전체 조회 탭을 옮긴 것이다.
 *      누가 보는지는 lib/simple-eval.ts canViewAllSimpleEval 한곳에서 따진다(서버·메뉴와 같은 기준).
 *
 * 자료는 서버(/api/simple-eval/plan)만 읽고 쓴다 — 누가 무엇을 볼 수 있는지는 서버가 정한다.
 * 화면의 탭·버튼 노출은 서버가 내려준 값(view.can · view.review.can)을 그대로 따른다.
 */

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  ArrowLeft, Printer, Save, Send, Undo2, Pencil, Check, X, Info, AlertTriangle, CheckCircle2, Clock, ChevronRight, FileText,
} from 'lucide-react';
import { toast } from 'sonner';
import Header from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import SimplePlanTable, { newSimplePlanItem } from '@/components/simple-eval/SimplePlanTable';
import SimpleResultTable from '@/components/simple-eval/SimpleResultTable';
import SimplePlanSteps, { SimpleReviewSteps } from '@/components/simple-eval/SimplePlanSteps';
import { SimplePlanPrintPortal } from '@/components/simple-eval/SimplePlanPrint';
import SimpleMentoringCard, { type SimpleMentoringLoad } from '@/components/simple-eval/SimpleMentoringCard';
import SimpleAttendanceBar, { type SimpleAttendanceLoad } from '@/components/simple-eval/SimpleAttendanceBar';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { cn } from '@/lib/utils';
import { getAttendance, getMentoringForm } from '@/lib/firestore';
import {
  SIMPLE_PLAN_LIMITS, SIMPLE_PLAN_SECTIONS, SIMPLE_PLAN_STATUS_LABEL, SIMPLE_REVIEW_LIMITS,
  validateSimplePlan, validateSimpleReview, validateSimpleScores, simpleSelfTotal, canViewAllSimpleEval,
} from '@/lib/simple-eval';
import {
  getMySimplePlan, getSimplePlanOf, listSimplePlans, getSimplePlanSummary,
  saveSimplePlan, submitSimplePlan, withdrawSimplePlan, reopenSimplePlan,
  approveSimplePlan, rejectSimplePlan,
  saveSimpleReview, submitSimpleReview, withdrawSimpleReview,
  saveSimpleScore, submitSimpleScore, reopenSimpleScore, returnSimpleReview,
  type SimplePlanView, type SimplePlanRow, type SimplePlanError, type SimplePlanListResult,
} from '@/lib/simple-eval-client';
import type {
  Attendance, MentoringForm, SimplePlanItem, SimplePlanStatus, SimpleReviewEntry, SimpleReviewStatus, SimpleScoreItem,
} from '@/types';

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** 메뉴 배지가 다시 세도록 알린다(승인·반려·제출·평가 뒤) */
const notifyChanged = () => window.dispatchEvent(new Event('simple-plan-changed'));

function ymd(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  const date = `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}`;
  return withTime ? `${date} ${p(d.getHours())}:${p(d.getMinutes())}` : date;
}

const STATUS_CHIP: Record<SimplePlanStatus | 'NONE', { label: string; cls: string }> = {
  NONE: { label: '작성 전', cls: 'bg-gray-100 text-gray-500' },
  DRAFT: { label: SIMPLE_PLAN_STATUS_LABEL.DRAFT, cls: 'bg-gray-100 text-gray-700' },
  PENDING: { label: SIMPLE_PLAN_STATUS_LABEL.PENDING, cls: 'bg-amber-100 text-amber-800' },
  APPROVED: { label: SIMPLE_PLAN_STATUS_LABEL.APPROVED, cls: 'bg-green-100 text-green-700' },
  REJECTED: { label: SIMPLE_PLAN_STATUS_LABEL.REJECTED, cls: 'bg-red-100 text-red-700' },
};

function StatusChip({ status }: { status: SimplePlanStatus | 'NONE' | null }) {
  const s = STATUS_CHIP[status ?? 'NONE'];
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', s.cls)}>{s.label}</span>;
}

// 연말 실적 상태 — 본인 화면에서는 평가가 끝나도 '제출 완료'까지만 내려온다(서버가 가린다)
const REVIEW_CHIP: Record<SimpleReviewStatus | 'NONE', { label: string; mine: string; cls: string }> = {
  NONE: { label: '작성 전', mine: '작성 전', cls: 'bg-gray-100 text-gray-500' },
  DRAFT: { label: '작성 중', mine: '작성 중', cls: 'bg-gray-100 text-gray-700' },
  SUBMITTED: { label: '평가 진행 중', mine: '제출 완료', cls: 'bg-amber-100 text-amber-800' },
  RETURNED: { label: '반려', mine: '반려', cls: 'bg-red-100 text-red-700' },
  DONE: { label: '평가 완료', mine: '제출 완료', cls: 'bg-green-100 text-green-700' },
};

function ReviewChip({ status, mine = false }: { status: SimpleReviewStatus | 'NONE' | null; mine?: boolean }) {
  const s = REVIEW_CHIP[status ?? 'NONE'];
  // 본인 화면의 '제출 완료'는 초록으로(본인이 할 일이 끝난 상태)
  const cls = mine && status === 'SUBMITTED' ? 'bg-green-100 text-green-700' : s.cls;
  return <span className={cn('inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', cls)}>{mine ? s.mine : s.label}</span>;
}

function Spinner() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
    </div>
  );
}

function Notice({ tone, icon, children }: { tone: 'info' | 'warn' | 'ok' | 'bad' | 'muted'; icon?: React.ReactNode; children: React.ReactNode }) {
  const cls = {
    info: 'border-blue-200 bg-blue-50 text-blue-900',
    warn: 'border-amber-200 bg-amber-50 text-amber-900',
    ok: 'border-green-200 bg-green-50 text-green-900',
    bad: 'border-red-200 bg-red-50 text-red-900',
    muted: 'border-gray-200 bg-gray-50 text-gray-700',
  }[tone];
  return (
    <div className={cn('flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm', cls)}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1 space-y-1">{children}</div>
    </div>
  );
}

/** 평가자 순서 — "팀장 홍길동 → 실장 김철수" */
const stepLine = (steps: { label: string; leaderName: string }[]) =>
  steps.map(s => `${s.label} ${s.leaderName}`.trim()).join(' → ');

type Tab = 'mine' | 'result' | 'list';

/** 화면 종류 — work: 대상자·책임자의 '업무목표계획서' · overview: 전체 열람자의 '간편평가조직'(조회만) */
export type SimplePlanScreenMode = 'work' | 'overview';

const WORK_PATH = '/simple-plan';
const OVERVIEW_PATH = '/admin/simple-eval';

// ── 화면 진입 ─────────────────────────────────────────────
export default function SimplePlanScreen({ mode }: { mode: SimplePlanScreenMode }) {
  const { userProfile, simpleEval } = useAuth();
  const { activeYear } = useActiveYear();
  const params = useSearchParams();
  const router = useRouter();
  const overview = mode === 'overview';
  const title = overview ? '간편평가조직' : '업무목표계획서';

  // '승인·평가' 탭의 건수 — 메뉴 배지와 같은 수(내 승인 차례인 계획서 + 지금 평가할 수 있는 실적 내역)를 같은 때에 센다.
  // 화면에서 승인·반려·평가하면 다시 센다. 책임자가 아니면 세지 않는다(조회 화면에는 탭이 없다).
  const leadsScope = !overview && !!userProfile && simpleEval.ready && simpleEval.leadsScope;
  const [pendingCount, setPendingCount] = useState(0);
  useEffect(() => {
    if (!leadsScope) return;
    let alive = true;
    const refresh = () => {
      getSimplePlanSummary(activeYear)
        .then(s => { if (alive) setPendingCount(s.pendingMine + (s.pendingScoreMine ?? 0)); })
        .catch(() => { /* 표시만 비워 둔다 */ });
    };
    refresh();
    window.addEventListener('simple-plan-changed', refresh);
    return () => { alive = false; window.removeEventListener('simple-plan-changed', refresh); };
  }, [leadsScope, activeYear]);
  const listBadge = leadsScope ? pendingCount : 0;

  // 전체 조회는 '간편평가조직'으로 옮겼다 — 전체 열람자(HR 마스터·HR 관리자·최고관리자)가 예전 주소(/simple-plan)로 들어오면 그쪽으로 보낸다.
  // 본인이 대상자이거나 책임자이면 이 화면을 그대로 쓴다(내 계획서·내 실적·승인·평가).
  const rawUser = params.get('user') ?? '';
  const rawView = params.get('view') ?? '';
  const moveToOverview = !overview && !!userProfile && simpleEval.ready
    && canViewAllSimpleEval(userProfile) && !simpleEval.isTarget && !simpleEval.leadsScope;
  useEffect(() => {
    if (!moveToOverview) return;
    const qs = new URLSearchParams();
    if (ID_RE.test(rawUser)) qs.set('user', rawUser);
    if (rawView === 'result') qs.set('view', 'result');
    const q = qs.toString();
    router.replace(q ? `${OVERVIEW_PATH}?${q}` : OVERVIEW_PATH);
  }, [moveToOverview, rawUser, rawView, router]);

  // 간편평가조직은 전체 열람 자격이 있는 사람(HR 마스터·HR 관리자·최고관리자)만 연다 — 아니면 대시보드로 돌려보내고 아무것도 그리지 않는다.
  // (자료는 어차피 서버가 내려주지 않는다. 메뉴·서버와 같은 판정 canViewAllSimpleEval 을 쓴다)
  const overviewDenied = overview && !!userProfile && !canViewAllSimpleEval(userProfile);
  useEffect(() => {
    if (overviewDenied) router.replace('/dashboard');
  }, [overviewDenied, router]);

  if (overviewDenied) return null;
  if (!userProfile || !simpleEval.ready || moveToOverview) {
    return (
      <div className="flex h-full flex-col">
        <Header title={title} />
        <Spinner />
      </div>
    );
  }

  const hasMine = !overview && simpleEval.isTarget;
  // 목록 — 업무목표계획서에서는 책임자의 '승인·평가', 간편평가조직에서는 전체 조회.
  // 누구 것을 내려줄지는 서버가 정한다(책임자는 본인이 단계에 든 사람, 전체 열람자는 전체)
  const hasList = overview || simpleEval.leadsScope;
  const listPath = overview ? OVERVIEW_PATH : `${WORK_PATH}?tab=list`;
  const detailBase = overview ? OVERVIEW_PATH : WORK_PATH;

  const rawTab = params.get('tab');
  const selectedUser = hasList && ID_RE.test(rawUser) && rawUser !== userProfile.id ? rawUser : null;
  const tab: Tab = hasList && (selectedUser || rawTab === 'list' || !hasMine)
    ? 'list'
    : (rawTab === 'result' ? 'result' : 'mine');

  if (!hasMine && !hasList) {
    return (
      <div className="flex h-full flex-col">
        <Header title={title} />
        <div className="flex-1 overflow-y-auto p-6">
          <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
            <p>업무목표계획서는 간편평가로 지정된 조직에서 사용합니다. 지금 소속 조직은 대상이 아닙니다.</p>
          </Notice>
        </div>
      </div>
    );
  }

  // 간편평가조직(조회)에는 탭이 없다 — 목록과 한 사람 화면만 있다
  const tabs: { id: Tab; label: string; href: string }[] = overview ? [] : [
    ...(hasMine ? [
      { id: 'mine' as const, label: '내 계획서', href: WORK_PATH },
      { id: 'result' as const, label: '내 실적', href: `${WORK_PATH}?tab=result` },
    ] : []),
    ...(hasList ? [{ id: 'list' as const, label: '승인·평가', href: `${WORK_PATH}?tab=list` }] : []),
  ];

  return (
    <div className="flex h-full flex-col">
      <Header title={title} />
      {tabs.length > 1 && (
        <div className="flex shrink-0 border-b bg-white px-6">
          {tabs.map(t => (
            <button
              key={t.id}
              onClick={() => router.push(t.href)}
              className={cn(
                'mr-6 -mb-px inline-flex items-center gap-1.5 border-b-2 py-3 text-sm font-medium transition-colors',
                tab === t.id ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700',
              )}
            >
              {t.label}
              {t.id === 'list' && listBadge > 0 && (
                <span
                  className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-500 px-1.5 text-[10px] font-bold text-white"
                  title="승인·평가할 건"
                  aria-label={`승인·평가할 건 ${listBadge}건`}
                >
                  {listBadge > 99 ? '99+' : listBadge}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          {tab === 'mine' && <MyPlan year={activeYear} />}
          {tab === 'result' && <MyResult year={activeYear} />}
          {tab === 'list' && !selectedUser && (
            <PlanList
              year={activeYear}
              canApprove={!overview && simpleEval.leadsScope}
              onOpen={(uid, result) => {
                // 전체 목록에 본인이 들어 있으면(전체 열람자가 대상자이기도 할 때) 본인 화면으로 보낸다 — 자기 것은 내 계획서·내 실적에서 본다
                if (uid === userProfile.id) { router.push(result ? `${WORK_PATH}?tab=result` : WORK_PATH); return; }
                router.push(`${detailBase}?user=${encodeURIComponent(uid)}${result ? '&view=result' : ''}`);
              }}
            />
          )}
          {tab === 'list' && selectedUser && (
            <PlanDetail
              key={selectedUser}
              userId={selectedUser}
              year={activeYear}
              initialSection={rawView === 'result' ? 'result' : 'plan'}
              onBack={() => router.push(listPath)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// ── 내 계획서 ─────────────────────────────────────────────
function starterItems(v: SimplePlanView): SimplePlanItem[] {
  if (v.sheet && v.sheet.items.length > 0) return v.sheet.items;
  if (!v.can.edit) return [];
  // 처음 쓰는 사람에게 구분마다 빈 줄 하나씩
  return SIMPLE_PLAN_SECTIONS
    .filter(s => (s === 'TASK' ? v.sectionWeights.task : v.sectionWeights.general) > 0)
    .map(s => newSimplePlanItem(s));
}

function MyPlan({ year }: { year: number }) {
  const [view, setView] = useState<SimplePlanView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [items, setItems] = useState<SimplePlanItem[]>([]);
  const [baseline, setBaseline] = useState('[]');
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [printing, setPrinting] = useState<SimplePlanView | null>(null);

  const apply = useCallback((v: SimplePlanView) => {
    const start = starterItems(v);
    setView(v);
    setItems(start);
    setBaseline(JSON.stringify(start));
    setErrors([]);
  }, []);

  useEffect(() => {
    let alive = true;
    getMySimplePlan(year)
      .then(v => { if (alive) apply(v); })
      .catch((e: Error) => { if (alive) setLoadError(e.message || '계획서를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [year, apply]);

  if (loadError) return <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}><p>{loadError}</p></Notice>;
  if (!view) return <Spinner />;
  if (!view.target) {
    return (
      <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
        <p>간편평가 대상이 아닙니다. 소속 조직이 바뀌었다면 화면을 새로 고쳐 주세요.</p>
      </Notice>
    );
  }

  const status = view.sheet?.status ?? null;
  const editable = view.can.edit;
  const dirty = editable && JSON.stringify(items) !== baseline;
  const noApprover = view.steps.length === 0 && !view.top;
  const w = view.sectionWeights;
  const nextStep = view.steps.find(s => s.state === 'current');
  const resultSubmitted = view.review.status === 'SUBMITTED' || view.review.status === 'DONE';

  async function run(kind: string, fn: () => Promise<SimplePlanView>, okMessage: string) {
    setBusy(kind);
    try {
      apply(await fn());
      toast.success(okMessage);
      notifyChanged();
    } catch (e) {
      const err = e as SimplePlanError;
      setErrors(Array.isArray(err.errors) ? err.errors : []);
      toast.error(err.message || '처리에 실패했습니다.');
    } finally {
      setBusy('');
    }
  }

  function handleSubmit() {
    if (!view) return;
    const found = validateSimplePlan(items, view.sectionWeights);
    if (found.length > 0) { setErrors(found); toast.error(found[0]); return; }
    const message = view.top
      ? '업무목표계획서를 제출하시겠습니까?\n위 승인자가 없어 제출하면 바로 확정됩니다.'
      : `업무목표계획서 승인을 요청하시겠습니까?\n${stepLine(view.steps)} 순서로 승인합니다.`;
    if (!confirm(message)) return;
    run('submit', () => submitSimplePlan(year, items), view.top ? '제출했습니다. 계획서가 확정되었습니다.' : '승인을 요청했습니다.');
  }

  function handleWithdraw() {
    if (!confirm('승인 요청을 회수하시겠습니까? 작성 중 상태로 돌아갑니다.')) return;
    run('withdraw', () => withdrawSimplePlan(year), '회수했습니다.');
  }

  function handleReopen() {
    if (!view) return;
    const again = view.top ? '고친 뒤 다시 제출해야 합니다.' : '고친 뒤 다시 승인을 받아야 합니다.';
    if (!confirm(`확정된 계획서를 수정하시겠습니까?\n작성 중 상태로 돌아가며, ${again}`)) return;
    run('reopen', () => reopenSimplePlan(year), '작성 중 상태로 돌아갔습니다.');
  }

  function handlePrint() {
    if (!view) return;
    // 화면에 보이는 내용 그대로 찍는다(저장 전 수정분 포함)
    const sheet = view.sheet ?? {
      id: '', userId: view.owner.id, cycleYear: year, status: null, items: [], approvals: [], rejection: null,
      submittedAt: null, approvedAt: null, history: [], updatedAt: null,
    };
    setPrinting({ ...view, sheet: { ...sheet, items } });
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-gray-900">{year}년 업무목표계획서</h3>
            <StatusChip status={status} />
          </div>
          <p className="text-sm text-gray-500">
            {[view.owner.orgName, view.owner.position, view.owner.name].filter(Boolean).join(' · ')}
          </p>
          <SimplePlanSteps ownerName={view.owner.name} status={status} steps={view.steps} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={handlePrint} disabled={!!busy || items.length === 0}>
            <Printer /> 인쇄
          </Button>
          {editable && (
            <>
              <Button variant="outline" onClick={() => run('save', () => saveSimplePlan(year, items), '임시저장했습니다.')} disabled={!!busy || !dirty}>
                <Save /> 임시저장
              </Button>
              <Button onClick={handleSubmit} disabled={!!busy || noApprover}>
                <Send /> {view.top ? '제출' : '승인 요청'}
              </Button>
            </>
          )}
          {view.can.withdraw && (
            <Button variant="outline" onClick={handleWithdraw} disabled={!!busy}><Undo2 /> 회수</Button>
          )}
          {view.can.reopen && (
            <Button variant="outline" onClick={handleReopen} disabled={!!busy}><Pencil /> 수정</Button>
          )}
        </div>
      </div>

      {!view.writable && (
        <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
          <p>{year}년은 지금 작성·승인할 수 있는 연도가 아닙니다. 내용은 볼 수만 있습니다.</p>
        </Notice>
      )}
      {view.writable && noApprover && (
        <Notice tone="warn" icon={<AlertTriangle className="h-4 w-4" />}>
          <p className="font-medium">승인할 책임자가 지정되어 있지 않습니다.</p>
          <p>인사팀에 조직 책임자 지정을 요청해 주세요. 지정되기 전에는 임시저장만 할 수 있습니다.</p>
        </Notice>
      )}
      {status === 'REJECTED' && view.sheet?.rejection && (
        <Notice tone="bad" icon={<X className="h-4 w-4" />}>
          <p className="font-medium">
            반려되었습니다 — {view.sheet.rejection.label} {view.sheet.rejection.byName} ({ymd(view.sheet.rejection.at)})
          </p>
          <p className="whitespace-pre-wrap">{view.sheet.rejection.reason}</p>
          <p className="text-xs opacity-80">내용을 고친 뒤 다시 승인을 요청해 주세요.</p>
        </Notice>
      )}
      {status === 'PENDING' && (
        <Notice tone="warn" icon={<Clock className="h-4 w-4" />}>
          <p>
            승인 요청 중입니다{nextStep ? ` — 지금 차례: ${nextStep.label} ${nextStep.leaderName}` : ''}.
            고치려면 먼저 회수해 주세요.
          </p>
        </Notice>
      )}
      {status === 'APPROVED' && (
        <Notice tone="ok" icon={<CheckCircle2 className="h-4 w-4" />}>
          <p>
            확정된 계획서입니다{view.sheet?.approvedAt ? ` (${ymd(view.sheet.approvedAt)})` : ''}.{' '}
            연말에 이 항목마다 실적 내용과 본인 점수를 <Link href="/simple-plan?tab=result" className="font-medium underline">내 실적</Link>에 적어 제출합니다.
          </p>
          {resultSubmitted && view.writable && (
            <p className="text-xs opacity-80">실적 내역을 제출한 뒤에는 계획서를 고칠 수 없습니다.</p>
          )}
        </Notice>
      )}
      {editable && view.writable && (
        <Notice tone="info" icon={<Info className="h-4 w-4" />}>
          <p>
            가중치는 {w.task > 0 && <>과제평가 <b>{w.task}%</b></>}{w.task > 0 && w.general > 0 && ' · '}{w.general > 0 && <>일반업무 <b>{w.general}%</b></>}로
            나누어 적습니다. 구분별 가중치 합이 맞아야 {view.top ? '제출' : '승인 요청'}할 수 있습니다.
            {view.top && ' 위 승인자가 없어 제출하면 바로 확정됩니다.'}
          </p>
          {dirty && <p className="text-xs font-medium text-blue-700">저장하지 않은 변경이 있습니다.</p>}
        </Notice>
      )}
      {errors.length > 0 && (
        <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}>
          <p className="font-medium">아래 내용을 고쳐 주세요.</p>
          <ul className="list-disc space-y-0.5 pl-4">
            {errors.map(e => <li key={e}>{e}</li>)}
          </ul>
        </Notice>
      )}

      <SimplePlanTable
        items={items}
        weights={view.sectionWeights}
        editable={editable}
        busy={!!busy}
        onChange={next => { setItems(next); if (errors.length > 0) setErrors([]); }}
      />

      <HistoryList history={view.sheet?.history ?? []} kind="plan" />

      {printing && <SimplePlanPrintPortal view={printing} year={year} onDone={() => setPrinting(null)} />}
    </>
  );
}

// ── 내 실적(연말 세부 실적 내역) ─────────────────────────────
function MyResult({ year }: { year: number }) {
  const [view, setView] = useState<SimplePlanView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [entries, setEntries] = useState<SimpleReviewEntry[]>([]);
  const [baseline, setBaseline] = useState('[]');
  const [busy, setBusy] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [printing, setPrinting] = useState<SimplePlanView | null>(null);

  const apply = useCallback((v: SimplePlanView) => {
    setView(v);
    setEntries(v.review.entries);
    setBaseline(JSON.stringify(v.review.entries));
    setErrors([]);
  }, []);

  useEffect(() => {
    let alive = true;
    getMySimplePlan(year)
      .then(v => { if (alive) apply(v); })
      .catch((e: Error) => { if (alive) setLoadError(e.message || '실적 내역을 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [year, apply]);

  if (loadError) return <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}><p>{loadError}</p></Notice>;
  if (!view) return <Spinner />;
  if (!view.target) {
    return (
      <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
        <p>간편평가 대상이 아닙니다. 소속 조직이 바뀌었다면 화면을 새로 고쳐 주세요.</p>
      </Notice>
    );
  }

  const rv = view.review;
  const items = view.sheet?.items ?? [];
  const editable = rv.can.edit;
  const dirty = editable && JSON.stringify(entries) !== baseline;
  const noEvaluator = view.steps.length === 0 && !view.top;
  const line = stepLine(rv.steps);

  async function run(kind: string, fn: () => Promise<SimplePlanView>, okMessage: string) {
    setBusy(kind);
    try {
      apply(await fn());
      toast.success(okMessage);
      notifyChanged();
    } catch (e) {
      const err = e as SimplePlanError;
      setErrors(Array.isArray(err.errors) ? err.errors : []);
      toast.error(err.message || '처리에 실패했습니다.');
    } finally {
      setBusy('');
    }
  }

  function handleSubmit() {
    if (!view) return;
    const found = validateSimpleReview(entries, items);
    if (found.length > 0) { setErrors(found); toast.error(found[0]); return; }
    const total = simpleSelfTotal(entries);
    const message = view.top
      ? `세부 실적 내역을 제출하시겠습니까? (본인 점수 합계 ${total}점)\n위 평가자가 없어 제출하면 그대로 끝납니다.`
      : `세부 실적 내역을 제출하시겠습니까? (본인 점수 합계 ${total}점)\n${line} 순서로 평가합니다.`;
    if (!confirm(message)) return;
    run('submit', () => submitSimpleReview(year, entries), '제출했습니다.');
  }

  function handleWithdraw() {
    if (!confirm('제출한 실적 내역을 회수하시겠습니까? 작성 중 상태로 돌아갑니다.')) return;
    run('withdraw', () => withdrawSimpleReview(year), '회수했습니다.');
  }

  function handlePrint() {
    if (!view) return;
    // 화면에 보이는 내용 그대로 찍는다(저장 전 수정분 포함)
    setPrinting({ ...view, review: { ...view.review, entries, selfTotal: simpleSelfTotal(entries) } });
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-gray-900">{year}년 세부 실적 내역</h3>
            {rv.planApproved && !rv.excluded && <ReviewChip status={rv.status} mine />}
          </div>
          <p className="text-sm text-gray-500">
            {[view.owner.orgName, view.owner.position, view.owner.name].filter(Boolean).join(' · ')}
          </p>
        </div>
        {rv.planApproved && !rv.excluded && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" onClick={handlePrint} disabled={!!busy || items.length === 0}>
              <Printer /> 인쇄
            </Button>
            {editable && (
              <>
                <Button variant="outline" onClick={() => run('save', () => saveSimpleReview(year, entries), '임시저장했습니다.')} disabled={!!busy || !dirty}>
                  <Save /> 임시저장
                </Button>
                <Button onClick={handleSubmit} disabled={!!busy || !rv.can.submit}>
                  <Send /> 제출
                </Button>
              </>
            )}
            {rv.can.withdraw && (
              <Button variant="outline" onClick={handleWithdraw} disabled={!!busy}><Undo2 /> 회수</Button>
            )}
          </div>
        )}
      </div>

      {!view.writable && (
        <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
          <p>{year}년은 지금 작성·평가할 수 있는 연도가 아닙니다. 내용은 볼 수만 있습니다.</p>
        </Notice>
      )}

      {rv.excluded ? (
        <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
          <p className="font-medium">올해 평가 대상이 아닙니다 — {rv.excluded.text}</p>
          <p>실적 내역을 작성하지 않습니다.</p>
        </Notice>
      ) : !rv.planApproved ? (
        <Notice tone="info" icon={<Info className="h-4 w-4" />}>
          <p className="font-medium">업무목표계획서가 확정된 뒤에 작성할 수 있습니다.</p>
          <p>
            실적 내역은 확정된 계획서의 항목마다 적습니다.{' '}
            <Link href="/simple-plan" className="font-medium underline">내 계획서</Link>에서 계획서를 먼저 확정해 주세요.
          </p>
        </Notice>
      ) : (
        <>
          {rv.status === 'RETURNED' && rv.returned && (
            <Notice tone="bad" icon={<X className="h-4 w-4" />}>
              <p className="font-medium">반려되었습니다 — {rv.returned.label} {rv.returned.byName} ({ymd(rv.returned.at)})</p>
              <p className="whitespace-pre-wrap">{rv.returned.reason}</p>
              <p className="text-xs opacity-80">내용을 고친 뒤 다시 제출해 주세요.</p>
            </Notice>
          )}
          {rv.status === 'SUBMITTED' && (
            <Notice tone="ok" icon={<CheckCircle2 className="h-4 w-4" />}>
              <p>
                제출했습니다{rv.submittedAt ? ` (${ymd(rv.submittedAt)})` : ''}.{' '}
                {view.top || !line ? '위 평가자가 없어 제출로 끝납니다.' : `${line} 순서로 평가합니다. 평가 점수와 의견은 공개되지 않습니다.`}
              </p>
              {view.writable && (
                <p className="text-xs opacity-80">
                  {rv.can.withdraw
                    ? '고치려면 먼저 회수해 주세요.'
                    : '평가가 진행되어 회수할 수 없습니다. 고쳐야 하면 평가자에게 반려를 요청해 주세요.'}
                </p>
              )}
            </Notice>
          )}
          {editable && !rv.periodOpen && (
            <Notice tone="warn" icon={<Clock className="h-4 w-4" />}>
              <p>
                아직 평가기간이 아닙니다. 작성·임시저장은 가능하지만 <b>제출은 평가기간에만</b> 할 수 있습니다
                {rv.periodStart ? ` (시작일: ${ymd(rv.periodStart)})` : ''}.
              </p>
            </Notice>
          )}
          {editable && noEvaluator && (
            <Notice tone="warn" icon={<AlertTriangle className="h-4 w-4" />}>
              <p className="font-medium">평가할 책임자가 지정되어 있지 않습니다.</p>
              <p>인사팀에 조직 책임자 지정을 요청해 주세요. 지정되기 전에는 임시저장만 할 수 있습니다.</p>
            </Notice>
          )}
          {editable && (
            <Notice tone="info" icon={<Info className="h-4 w-4" />}>
              <p>
                확정된 계획서 항목마다 <b>실적 내용</b>과 <b>본인 점수</b>를 적습니다. 점수는 그 항목의 가중치가 만점입니다
                (가중치 20% → 20점 만점). 합계가 100점 만점의 본인 점수입니다.
              </p>
              <p>
                {view.top || !line
                  ? '위 평가자가 없어 제출하면 그대로 끝납니다.'
                  : `제출하면 ${line} 순서로 평가합니다. 평가 점수와 의견은 공개되지 않습니다.`}
              </p>
              {dirty && <p className="text-xs font-medium text-blue-700">저장하지 않은 변경이 있습니다.</p>}
            </Notice>
          )}
          {rv.mentoring !== 'SUBMITTED' && view.writable && (
            <Notice tone="warn" icon={<FileText className="h-4 w-4" />}>
              <p>
                육성면담서가 아직 제출되지 않았습니다.{' '}
                {view.top || !line ? '육성면담서도 함께 제출해 주세요.' : '실적 내역과 육성면담서가 모두 제출되어야 평가가 진행됩니다.'}{' '}
                <Link href="/mentoring" className="font-medium underline">육성면담서 작성</Link>
              </p>
            </Notice>
          )}
          {errors.length > 0 && (
            <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}>
              <p className="font-medium">아래 내용을 고쳐 주세요.</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {errors.map(e => <li key={e}>{e}</li>)}
              </ul>
            </Notice>
          )}

          <SimpleResultTable
            items={items}
            weights={view.sectionWeights}
            entries={entries}
            editable={editable}
            busy={!!busy}
            onChange={next => { setEntries(next); if (errors.length > 0) setErrors([]); }}
          />
        </>
      )}

      <HistoryList history={view.sheet?.history ?? []} kind="result" />

      {printing && <SimplePlanPrintPortal view={printing} year={year} withResult onDone={() => setPrinting(null)} />}
    </>
  );
}

// ── 승인·평가 목록 ─────────────────────────────────────────
function PlanList({ year, canApprove, onOpen }: {
  year: number; canApprove: boolean; onOpen: (userId: string, result: boolean) => void;
}) {
  const [data, setData] = useState<SimplePlanListResult | null>(null);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    let alive = true;
    listSimplePlans(year)
      .then(d => { if (alive) setData(d); })
      .catch((e: Error) => { if (alive) setLoadError(e.message || '목록을 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [year]);

  if (loadError) return <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}><p>{loadError}</p></Notice>;
  if (!data) return <Spinner />;

  // 지금 평가를 제출할 수 있는 건 — 내 차례이고 육성면담서까지 제출된 것(대시보드·메뉴 배지와 같은 기준).
  // 내 차례여도 육성면담서가 아직이면 '육성면담서 미제출'만 보여 준다
  const scoreReady = (r: SimplePlanRow) => r.review.awaitingMyScore && r.review.mentoring === 'SUBMITTED';
  // 내 승인·평가 차례인 건을 위로
  const mineFirst = (r: SimplePlanRow) => Number(r.awaitingMe || scoreReady(r));
  const rows = [...data.rows].sort((a, b) => mineFirst(b) - mineFirst(a));
  const count = (s: SimplePlanRow['status']) => rows.filter(r => r.status === s).length;
  const waiting = rows.filter(r => r.awaitingMe).length;
  const scoring = rows.filter(scoreReady).length;
  // 연말 실적·평가 칸 — 평가기간이 시작됐거나 이미 작성된 것이 있을 때만 보여 준다(연초에는 계획서 승인만 보인다)
  const showReview = data.reviewOpen === true || rows.some(r => r.review.status !== 'NONE');
  const reviewDone = rows.filter(r => r.review.status === 'DONE').length;
  const reviewGoing = rows.filter(r => r.review.status === 'SUBMITTED').length;
  // 실적이 제출된 사람은 실적·평가 화면을 먼저 연다(계획서 승인 차례인 건은 계획서부터)
  const opensResult = (r: SimplePlanRow) => !r.awaitingMe && (r.review.status === 'SUBMITTED' || r.review.status === 'DONE');

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-gray-900">{year}년 업무목표계획서 {canApprove ? '승인·평가' : '조회'}</h3>
          <p className="text-sm text-gray-500">
            {data.scope === 'ALL'
              ? '간편평가 대상자 전체입니다. 승인과 평가는 대상자의 팀장·실장이 합니다.'
              : '본인이 승인·평가 단계에 들어 있는 대상자입니다.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-700">대상 {rows.length}명</span>
          <span className="rounded-full bg-green-100 px-2.5 py-1 font-medium text-green-700">계획서 확정 {count('APPROVED')}</span>
          <span className="rounded-full bg-amber-100 px-2.5 py-1 font-medium text-amber-800">승인 요청 중 {count('PENDING')}</span>
          <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-600">
            작성 전·작성 중 {count('NONE') + count('DRAFT') + count('REJECTED')}
          </span>
          {showReview && (
            <>
              <span className="rounded-full bg-amber-100 px-2.5 py-1 font-medium text-amber-800">평가 진행 중 {reviewGoing}</span>
              <span className="rounded-full bg-green-100 px-2.5 py-1 font-medium text-green-700">평가 완료 {reviewDone}</span>
            </>
          )}
          {waiting > 0 && <span className="rounded-full bg-red-500 px-2.5 py-1 font-semibold text-white">내 승인 차례 {waiting}</span>}
          {scoring > 0 && <span className="rounded-full bg-red-500 px-2.5 py-1 font-semibold text-white">내 평가 차례 {scoring}</span>}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">
          {data.scope === 'ALL'
            ? '간편평가 대상자가 없습니다. 조직 관리에서 본부·팀을 간편평가로 지정하면 그 조직의 팀원·팀장이 여기에 나타납니다.'
            : '승인할 대상자가 없습니다.'}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-gray-200 bg-white">
          <table className={cn('w-full text-sm', showReview ? 'min-w-[1080px]' : 'min-w-[760px]')}>
            <thead>
              <tr className="border-b bg-gray-50 text-left text-xs font-medium text-gray-500">
                <th className="px-4 py-2.5">소속</th>
                <th className="px-4 py-2.5">이름</th>
                <th className="px-4 py-2.5">계획서</th>
                <th className="px-4 py-2.5">승인 단계</th>
                {!showReview && <th className="px-4 py-2.5">요청일</th>}
                {showReview && <th className="px-4 py-2.5">실적·평가</th>}
                {showReview && <th className="px-4 py-2.5">점수(100점 만점)</th>}
                <th className="px-4 py-2.5"><span className="sr-only">보기</span></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map(r => {
                const mine = r.awaitingMe || scoreReady(r);
                const scoreParts = [
                  ...(r.review.selfTotal !== null ? [{ label: '본인', total: r.review.selfTotal }] : []),
                  ...r.review.totals,
                ];
                return (
                  <tr
                    key={r.userId}
                    onClick={() => onOpen(r.userId, opensResult(r))}
                    className={cn('cursor-pointer transition-colors hover:bg-gray-50', mine && 'bg-amber-50/60 hover:bg-amber-50')}
                  >
                    <td className="whitespace-nowrap px-4 py-3 text-gray-600">{r.orgName}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <span className="font-medium text-gray-900">{r.name}</span>
                      {r.position && <span className="ml-1.5 text-xs text-gray-500">{r.position}</span>}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusChip status={r.status} />
                        {r.awaitingMe && <span className="whitespace-nowrap rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white">승인 필요</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {r.steps.length > 0
                        ? <SimplePlanSteps ownerName={r.name} status={r.status} steps={r.steps} compact />
                        : <span className="text-xs text-gray-400">{r.top ? '승인 단계 없음(제출하면 확정)' : '승인자 미지정'}</span>}
                    </td>
                    {!showReview && <td className="px-4 py-3 text-xs text-gray-500">{ymd(r.submittedAt) || '-'}</td>}
                    {showReview && (
                      <td className="px-4 py-3">
                        {r.review.excluded ? (
                          <span className="text-xs text-gray-500">평가 제외 — {r.review.excluded}</span>
                        ) : r.status !== 'APPROVED' ? (
                          <span className="text-xs text-gray-400">계획서 확정 뒤</span>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <ReviewChip status={r.review.status} />
                              {scoreReady(r) && (
                                <span className="whitespace-nowrap rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white">평가 필요</span>
                              )}
                              {r.review.mentoring !== 'SUBMITTED' && (
                                <span className="whitespace-nowrap rounded-full bg-gray-100 px-2 py-0.5 text-[11px] font-medium text-gray-600">육성면담서 미제출</span>
                              )}
                            </div>
                            {(r.review.status === 'SUBMITTED' || r.review.status === 'DONE') && r.review.steps.length > 0 && (
                              <SimpleReviewSteps ownerName={r.name} status={r.review.status} steps={r.review.steps} compact />
                            )}
                          </div>
                        )}
                      </td>
                    )}
                    {showReview && (
                      <td className="px-4 py-3 text-xs text-gray-700">
                        {scoreParts.length > 0
                          ? (
                            <span className="inline-flex flex-wrap gap-x-2.5 gap-y-0.5 tabular-nums">
                              {scoreParts.map((p, i) => (
                                <span key={i} className="whitespace-nowrap"><span className="text-gray-400">{p.label}</span> <b className="font-semibold text-gray-900">{p.total}</b></span>
                              ))}
                            </span>
                          )
                          : <span className="text-gray-300">-</span>}
                      </td>
                    )}
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={e => { e.stopPropagation(); onOpen(r.userId, opensResult(r)); }}
                        className="inline-flex items-center gap-0.5 whitespace-nowrap text-xs font-medium text-blue-600 hover:underline"
                      >
                        보기 <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ── 다른 사람의 계획서·실적(승인·평가·조회) ─────────────────────
function PlanDetail({ userId, year, initialSection, onBack }: {
  userId: string; year: number; initialSection: 'plan' | 'result'; onBack: () => void;
}) {
  const [view, setView] = useState<SimplePlanView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [printing, setPrinting] = useState<SimplePlanView | null>(null);
  const [section, setSection] = useState<'plan' | 'result'>(initialSection);

  useEffect(() => {
    let alive = true;
    getSimplePlanOf(userId, year)
      .then(v => { if (alive) setView(v); })
      .catch((e: Error) => { if (alive) setLoadError(e.message || '계획서를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [userId, year]);

  const back = (
    <button type="button" onClick={onBack} className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-800">
      <ArrowLeft className="h-4 w-4" /> 목록으로
    </button>
  );

  if (loadError) {
    return (
      <>
        {back}
        <Notice tone="bad" icon={<AlertTriangle className="h-4 w-4" />}><p>{loadError}</p></Notice>
      </>
    );
  }
  if (!view) return <Spinner />;

  const sheet = view.sheet;
  const status = sheet?.status ?? null;
  const nextStep = view.steps.find(s => s.state === 'current');
  const rv = view.review;

  async function run(kind: string, fn: () => Promise<SimplePlanView>, okMessage: string) {
    setBusy(kind);
    try {
      setView(await fn());
      toast.success(okMessage);
      notifyChanged();
      return true;
    } catch (e) {
      toast.error((e as Error).message || '처리에 실패했습니다.');
      return false;
    } finally {
      setBusy('');
    }
  }

  function handleApprove() {
    if (!view) return;
    if (!confirm(`${view.owner.name}님의 업무목표계획서를 승인하시겠습니까?`)) return;
    run('approve', () => approveSimplePlan(userId, year), '승인했습니다.');
  }

  async function handleReject() {
    const text = reason.trim();
    if (!text) { toast.error('반려 사유를 적어 주세요.'); return; }
    if (await run('reject', () => rejectSimplePlan(userId, year, text), '반려했습니다.')) {
      setRejectOpen(false);
      setReason('');
    }
  }

  return (
    <>
      {back}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-lg font-semibold text-gray-900">
              {view.owner.name}님의 {year}년 {section === 'plan' ? '업무목표계획서' : '세부 실적 내역'}
            </h3>
            {section === 'plan' ? <StatusChip status={status} /> : (rv.planApproved && !rv.excluded && <ReviewChip status={rv.status} />)}
          </div>
          <p className="text-sm text-gray-500">{[view.owner.orgName, view.owner.position].filter(Boolean).join(' · ')}</p>
          {section === 'plan'
            ? <SimplePlanSteps ownerName={view.owner.name} status={status} steps={view.steps} />
            : (rv.planApproved && !rv.excluded && <SimpleReviewSteps ownerName={view.owner.name} status={rv.status} steps={rv.steps} />)}
        </div>
        {section === 'plan' && (
          <div className="flex flex-wrap items-center gap-2">
            {sheet && !view.contentHidden && sheet.items.length > 0 && (
              <Button variant="outline" onClick={() => setPrinting(view)} disabled={!!busy}><Printer /> 인쇄</Button>
            )}
            {view.can.decide && (
              <>
                <Button variant="destructive" onClick={() => setRejectOpen(true)} disabled={!!busy}><X /> 반려</Button>
                <Button onClick={handleApprove} disabled={!!busy}><Check /> 승인</Button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex border-b">
        {(['plan', 'result'] as const).map(s => (
          <button
            key={s}
            type="button"
            onClick={() => setSection(s)}
            className={cn(
              'mr-5 -mb-px inline-flex items-center gap-1.5 border-b-2 py-2 text-sm font-medium transition-colors',
              section === s ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700',
            )}
          >
            {s === 'plan' ? '계획서' : '실적·평가'}
            {s === 'plan' && view.can.decide && <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="승인 필요" />}
            {s === 'result' && rv.can.score && rv.mentoring === 'SUBMITTED' && <span className="h-1.5 w-1.5 rounded-full bg-red-500" aria-label="평가 필요" />}
          </button>
        ))}
      </div>

      {!view.target && (
        <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
          <p>지금은 간편평가 대상이 아닌 사람입니다(소속 변경·퇴직 등). 남아 있는 내용만 보여 줍니다.</p>
        </Notice>
      )}

      {section === 'plan' ? (
        <>
          {view.can.decide && (
            <Notice tone="info" icon={<Info className="h-4 w-4" />}>
              <p className="font-medium">승인할 차례입니다.</p>
              <p>내용을 확인하고 승인하거나, 고칠 점이 있으면 사유를 적어 반려해 주세요.</p>
            </Notice>
          )}
          {status === 'PENDING' && !view.can.decide && (
            <Notice tone="warn" icon={<Clock className="h-4 w-4" />}>
              <p>승인 진행 중입니다{nextStep ? ` — 지금 차례: ${nextStep.label} ${nextStep.leaderName}` : ''}.</p>
            </Notice>
          )}
          {status === 'APPROVED' && (
            <Notice tone="ok" icon={<CheckCircle2 className="h-4 w-4" />}>
              <p>확정된 계획서입니다{sheet?.approvedAt ? ` (${ymd(sheet.approvedAt)})` : ''}.</p>
            </Notice>
          )}
          {status === 'REJECTED' && sheet?.rejection && (
            <Notice tone="bad" icon={<X className="h-4 w-4" />}>
              <p className="font-medium">반려 — {sheet.rejection.label} {sheet.rejection.byName} ({ymd(sheet.rejection.at)})</p>
              <p className="whitespace-pre-wrap">{sheet.rejection.reason}</p>
            </Notice>
          )}

          {!sheet ? (
            <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">아직 작성하지 않았습니다.</div>
          ) : view.contentHidden ? (
            <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">
              {status === 'REJECTED' ? '작성자가 고치는 중입니다.' : '작성 중입니다.'}{' '}
              {view.top ? '제출되면' : '승인 요청이 올라오면'} 내용을 볼 수 있습니다.
            </div>
          ) : (
            <SimplePlanTable items={sheet.items} weights={view.sectionWeights} />
          )}

          <HistoryList history={sheet?.history ?? []} kind="plan" />
        </>
      ) : (
        <ReviewPanel
          // 평가를 제출·수정·반려하면 입력 칸을 새 내용으로 다시 채운다
          key={`${rv.status}-${rv.scores.length}`}
          view={view}
          year={year}
          userId={userId}
          busy={busy}
          run={run}
          onPrint={() => setPrinting(view)}
        />
      )}

      <Dialog open={rejectOpen} onOpenChange={open => { if (!busy) setRejectOpen(open); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>업무목표계획서 반려</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-gray-600">{view.owner.name}님에게 전달할 반려 사유를 적어 주세요.</p>
            <Textarea
              value={reason}
              onChange={e => setReason(e.target.value)}
              maxLength={SIMPLE_PLAN_LIMITS.reason}
              placeholder="고쳐야 할 점"
              aria-label="반려 사유"
              className="min-h-28"
            />
            <p className="text-right text-xs text-gray-400">{reason.length} / {SIMPLE_PLAN_LIMITS.reason}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)} disabled={!!busy}>취소</Button>
            <Button variant="destructive" onClick={handleReject} disabled={!!busy || !reason.trim()}>반려</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {printing && (
        <SimplePlanPrintPortal view={printing} year={year} withResult={section === 'result'} onDone={() => setPrinting(null)} />
      )}
    </>
  );
}

// ── 다른 사람의 실적 내역과 평가 ───────────────────────────────
function ReviewPanel({ view, year, userId, busy, run, onPrint }: {
  view: SimplePlanView;
  year: number;
  userId: string;
  busy: string;
  run: (kind: string, fn: () => Promise<SimplePlanView>, okMessage: string) => Promise<boolean>;
  onPrint: () => void;
}) {
  const rv = view.review;
  const items = view.sheet?.items ?? [];
  const blank = (): SimpleScoreItem[] => items.map(i => ({ itemId: i.id, score: null }));
  const [mine, setMine] = useState<SimpleScoreItem[]>(() => rv.myDraft?.items ?? blank());
  const [comment, setComment] = useState(rv.myDraft?.comment ?? '');
  const [returnOpen, setReturnOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [form, setForm] = useState<MentoringForm | null>(null);
  const [formLoad, setFormLoad] = useState<SimpleMentoringLoad>('loading');
  const [attendance, setAttendance] = useState<Attendance | null>(null);
  const [attendanceLoad, setAttendanceLoad] = useState<SimpleAttendanceLoad>('loading');

  const submitted = rv.status === 'SUBMITTED' || rv.status === 'DONE';
  const myStep = rv.steps.find(s => s.state === 'current');
  const mentoringReady = rv.mentoring === 'SUBMITTED';
  // 평가 참고 자료(육성면담서·근태현황)는 연말 실적·평가를 진행하는 사람에게만 보여 준다
  const showsReference = rv.planApproved && !rv.excluded;

  // 육성면담서 — 표준 평가와 같은 경로(api/evaluation/forms)로 읽는다. 볼 권한이 없으면 아무것도 오지 않는다.
  useEffect(() => {
    if (!mentoringReady) return;
    let alive = true;
    getMentoringForm(userId, year)
      .then(f => {
        if (!alive) return;
        if (f?.status === 'SUBMITTED') { setForm(f); setFormLoad('ready'); }
        else setFormLoad('none');
      })
      .catch(() => { if (alive) setFormLoad('error'); });
    return () => { alive = false; };
  }, [userId, year, mentoringReady]);

  // 근태현황 — 표준 평가 화면과 같은 자료(HR 이 넣은 그 해 지각·결근 횟수). 이 사람 것 한 건만 읽는다.
  useEffect(() => {
    if (!showsReference) return;
    let alive = true;
    getAttendance(userId, year)
      .then(a => { if (alive) { setAttendance(a); setAttendanceLoad('ready'); } })
      .catch(() => { if (alive) setAttendanceLoad('error'); });
    return () => { alive = false; };
  }, [userId, year, showsReference]);

  function handleScoreSubmit() {
    const found = validateSimpleScores(mine, items);
    if (found.length > 0) { toast.error(found[0]); return; }
    const total = mine.reduce((s, m) => s + (m.score ?? 0), 0);
    if (!confirm(`${view.owner.name}님의 평가를 제출하시겠습니까? (합계 ${total}점)\n점수와 의견은 ${view.owner.name}님에게 보이지 않습니다.`)) return;
    run('score', () => submitSimpleScore(userId, year, mine, comment), '평가를 제출했습니다.');
  }

  function handleReopen() {
    if (!confirm('제출한 평가를 수정하시겠습니까?\n임시저장 상태로 돌아가며, 고친 뒤 다시 제출해야 합니다.')) return;
    run('reopen', () => reopenSimpleScore(userId, year), '평가를 다시 고칠 수 있습니다.');
  }

  async function handleReturn() {
    const text = reason.trim();
    if (!text) { toast.error('반려 사유를 적어 주세요.'); return; }
    if (await run('return', () => returnSimpleReview(userId, year, text), '반려했습니다.')) {
      setReturnOpen(false);
      setReason('');
    }
  }

  if (rv.excluded) {
    return (
      <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
        <p className="font-medium">평가 제외 대상입니다 — {rv.excluded.text}</p>
        <p>올해 연말 실적·평가를 진행하지 않습니다.</p>
      </Notice>
    );
  }
  if (!rv.planApproved) {
    return (
      <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">
        계획서가 확정된 뒤에 실적 내역을 작성합니다.
      </div>
    );
  }

  const comments = rv.scores.filter(s => s.comment.trim());
  const canPrint = submitted && items.length > 0;
  const hasActions = canPrint || rv.can.reopenScore || rv.can.return || rv.can.score;

  return (
    <>
      {hasActions && (
        <div className="flex flex-wrap items-center justify-end gap-2">
          {canPrint && (
            <Button variant="outline" onClick={onPrint} disabled={!!busy}><Printer /> 인쇄</Button>
          )}
          {rv.can.reopenScore && (
            <Button variant="outline" onClick={handleReopen} disabled={!!busy}><Pencil /> 평가 수정</Button>
          )}
          {rv.can.return && (
            <Button variant="destructive" onClick={() => setReturnOpen(true)} disabled={!!busy}><X /> 반려</Button>
          )}
          {rv.can.score && (
            <>
              <Button variant="outline" onClick={() => run('scoreSave', () => saveSimpleScore(userId, year, mine, comment), '임시저장했습니다.')} disabled={!!busy}>
                <Save /> 임시저장
              </Button>
              <Button onClick={handleScoreSubmit} disabled={!!busy || !mentoringReady}>
                <Send /> 평가 제출
              </Button>
            </>
          )}
        </div>
      )}

      {rv.can.score && (
        <Notice tone="info" icon={<Info className="h-4 w-4" />}>
          <p className="font-medium">평가할 차례입니다.</p>
          <p>
            {mentoringReady ? '아래 육성면담서·근태현황과 실적 내용을 확인한 뒤' : '아래 근태현황과 실적 내용을 확인한 뒤'} 항목마다 점수를 넣어 주세요.
            점수는 그 항목의 만점(가중치) 안에서 적고, 합계가 100점 만점 총점입니다.
            점수와 의견은 {view.owner.name}님에게 보이지 않습니다.
          </p>
        </Notice>
      )}
      {rv.status === 'SUBMITTED' && !rv.can.score && (
        <Notice tone="warn" icon={<Clock className="h-4 w-4" />}>
          <p>평가 진행 중입니다{myStep ? ` — 지금 차례: ${myStep.label} ${myStep.leaderName}` : ''}.</p>
        </Notice>
      )}
      {rv.status === 'DONE' && (
        <Notice tone="ok" icon={<CheckCircle2 className="h-4 w-4" />}>
          <p>
            {rv.steps.length === 0 ? '위 평가자가 없어 제출로 끝났습니다' : '평가가 끝났습니다'}
            {rv.completedAt ? ` (${ymd(rv.completedAt)})` : ''}.
          </p>
        </Notice>
      )}
      {rv.status === 'RETURNED' && rv.returned && (
        <Notice tone="bad" icon={<X className="h-4 w-4" />}>
          <p className="font-medium">반려 — {rv.returned.label} {rv.returned.byName} ({ymd(rv.returned.at)})</p>
          <p className="whitespace-pre-wrap">{rv.returned.reason}</p>
        </Notice>
      )}

      {/* 평가 참고 자료 — 점수표 위에 둔다: 육성면담서(내 평가 차례이면 펼쳐 둔다) · 근태현황(표준 평가 화면과 같은 순서) */}
      <SimpleMentoringCard
        ownerName={view.owner.name}
        state={rv.mentoring}
        form={form}
        load={formLoad}
        myTurn={rv.can.score}
      />
      <SimpleAttendanceBar year={year} attendance={attendance} load={attendanceLoad} />

      {rv.contentHidden ? (
        <div className="rounded-xl border bg-white px-6 py-12 text-center text-sm text-gray-400">
          {rv.status === 'RETURNED' ? '작성자가 고치는 중입니다.' : rv.status === 'DRAFT' ? '작성 중입니다.' : '아직 작성하지 않았습니다.'}{' '}
          제출되면 내용을 볼 수 있습니다.
        </div>
      ) : (
        <>
          <SimpleResultTable
            items={items}
            weights={view.sectionWeights}
            entries={rv.entries}
            busy={!!busy}
            scores={rv.scores.map(s => ({ key: s.orgId, label: s.label, items: s.items }))}
            myScore={rv.can.score && myStep ? { label: myStep.label, items: mine, onChange: setMine } : undefined}
          />

          {(comments.length > 0 || rv.can.score) && (
            <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
              <p className="text-sm font-medium text-gray-700">평가 의견</p>
              {comments.map(s => (
                <div key={s.orgId} className="text-sm">
                  <p className="text-xs text-gray-500">{s.label} {s.byName}{s.at ? ` · ${ymd(s.at)}` : ''}</p>
                  <p className="mt-0.5 whitespace-pre-wrap text-gray-800">{s.comment}</p>
                </div>
              ))}
              {rv.can.score && (
                <div className="space-y-1">
                  <Textarea
                    value={comment}
                    onChange={e => setComment(e.target.value)}
                    maxLength={SIMPLE_REVIEW_LIMITS.comment}
                    disabled={!!busy}
                    placeholder="평가 의견 (선택) — 본인에게는 보이지 않습니다"
                    aria-label="평가 의견"
                    className="min-h-20"
                  />
                  <p className="text-right text-xs text-gray-400">{comment.length} / {SIMPLE_REVIEW_LIMITS.comment}</p>
                </div>
              )}
            </div>
          )}
        </>
      )}

      <HistoryList history={view.sheet?.history ?? []} kind="result" />

      <Dialog open={returnOpen} onOpenChange={open => { if (!busy) setReturnOpen(open); }}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>실적 내역 반려</DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <p className="text-sm text-gray-600">
              {view.owner.name}님에게 전달할 반려 사유를 적어 주세요. 고쳐서 다시 제출하면 처음 단계부터 다시 평가합니다.
            </p>
            <Textarea
              value={reason}
              onChange={e => setReason(e.target.value)}
              maxLength={SIMPLE_REVIEW_LIMITS.reason}
              placeholder="고쳐야 할 점"
              aria-label="반려 사유"
              className="min-h-28"
            />
            <p className="text-right text-xs text-gray-400">{reason.length} / {SIMPLE_REVIEW_LIMITS.reason}</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReturnOpen(false)} disabled={!!busy}>취소</Button>
            <Button variant="destructive" onClick={handleReturn} disabled={!!busy || !reason.trim()}>반려</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

// ── 진행 이력 ─────────────────────────────────────────────
const EVENT_LABEL: Record<string, string> = {
  SUBMITTED: '승인 요청',
  APPROVED: '승인',
  REJECTED: '반려',
  WITHDRAWN: '회수',
  REOPENED: '확정 후 수정 시작',
  RESULT_SUBMITTED: '실적 내역 제출',
  RESULT_WITHDRAWN: '실적 내역 회수',
  RESULT_RETURNED: '실적 내역 반려',
  SCORED: '평가 제출',
  SCORE_REOPENED: '평가 수정 시작',
};
const RESULT_EVENTS = new Set(['RESULT_SUBMITTED', 'RESULT_WITHDRAWN', 'RESULT_RETURNED', 'SCORED', 'SCORE_REOPENED']);

/** kind: 계획서 이력만 / 연말 실적·평가 이력만 */
function HistoryList({ history, kind }: { history: NonNullable<SimplePlanView['sheet']>['history']; kind: 'plan' | 'result' }) {
  const list = history.filter(h => RESULT_EVENTS.has(h.type) === (kind === 'result'));
  if (list.length === 0) return null;
  return (
    <details className="rounded-xl border border-gray-200 bg-white">
      <summary className="px-4 py-3 text-sm font-medium text-gray-700">진행 이력 ({list.length})</summary>
      <ol className="space-y-1.5 border-t px-4 py-3 text-xs text-gray-600">
        {[...list].reverse().map((h, i) => {
          // 위 승인자가 없는 사람의 제출은 서버가 메모를 붙여 둔다 — 그 메모를 그대로 보여 준다
          const direct = h.type === 'SUBMITTED' && !!h.note;
          return (
            <li key={i} className="flex flex-wrap gap-x-2">
              <span className="tabular-nums text-gray-400">{ymd(h.at, true)}</span>
              <span className="font-medium text-gray-800">{h.byName}</span>
              <span>{direct ? '제출' : `${h.label ? `${h.label} ` : ''}${EVENT_LABEL[h.type] ?? h.type}`}</span>
              {h.note && <span className="whitespace-pre-wrap text-gray-500">— {h.note}</span>}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
