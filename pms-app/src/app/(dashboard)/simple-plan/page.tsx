'use client';

/**
 * 업무목표계획서 — 간편평가 조직 전용. (2026-12-28)
 *
 *  · 내 계획서: 대상자(간편평가 조직의 팀원·팀장)가 작성 → 승인 요청 → 팀장 → 실장 승인 → 확정
 *      지정 조직의 책임자(실장)는 위에 승인자가 없어 제출하면 바로 확정된다.
 *  · 승인·조회: 책임자는 본인이 승인 단계에 든 사람의 계획서를 보고 승인·반려한다.
 *      HR 마스터·최고관리자는 전체를 조회만 한다.
 *
 * 계획서 자료는 서버(/api/simple-eval/plan)만 읽고 쓴다 — 누가 무엇을 볼 수 있는지는 서버가 정한다.
 * 화면의 탭·버튼 노출은 서버가 내려준 값(view.can)을 그대로 따른다.
 */

import { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Printer, Save, Send, Undo2, Pencil, Check, X, Info, AlertTriangle, CheckCircle2, Clock, ChevronRight } from 'lucide-react';
import { toast } from 'sonner';
import Header from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import SimplePlanTable, { newSimplePlanItem } from '@/components/simple-eval/SimplePlanTable';
import SimplePlanSteps from '@/components/simple-eval/SimplePlanSteps';
import { SimplePlanPrintPortal } from '@/components/simple-eval/SimplePlanPrint';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { cn } from '@/lib/utils';
import {
  SIMPLE_PLAN_LIMITS, SIMPLE_PLAN_SECTIONS, SIMPLE_PLAN_STATUS_LABEL, validateSimplePlan,
} from '@/lib/simple-eval';
import {
  getMySimplePlan, getSimplePlanOf, listSimplePlans,
  saveSimplePlan, submitSimplePlan, withdrawSimplePlan, reopenSimplePlan,
  approveSimplePlan, rejectSimplePlan,
  type SimplePlanView, type SimplePlanRow, type SimplePlanError,
} from '@/lib/simple-eval-client';
import type { SimplePlanItem, SimplePlanStatus } from '@/types';

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** 메뉴 배지가 다시 세도록 알린다(승인·반려·제출 뒤) */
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
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium', s.cls)}>{s.label}</span>;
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

// ── 화면 진입 ─────────────────────────────────────────────
export default function SimplePlanPage() {
  const { userProfile, simpleEval } = useAuth();
  const { activeYear } = useActiveYear();
  const params = useSearchParams();
  const router = useRouter();

  if (!userProfile || !simpleEval.ready) {
    return (
      <div className="flex h-full flex-col">
        <Header title="업무목표계획서" />
        <Spinner />
      </div>
    );
  }

  // 전체 조회: HR 마스터·최고관리자(읽기만) — 서버도 같은 기준으로 따진다
  const seesAll = userProfile.isHrMaster === true || userProfile.role === 'CEO';
  const hasMine = simpleEval.isTarget;
  const hasList = simpleEval.leadsScope || seesAll;

  const rawUser = params.get('user') ?? '';
  const selectedUser = hasList && ID_RE.test(rawUser) && rawUser !== userProfile.id ? rawUser : null;
  const tab: 'mine' | 'list' = hasList && (selectedUser || params.get('tab') === 'list' || !hasMine) ? 'list' : 'mine';

  if (!hasMine && !hasList) {
    return (
      <div className="flex h-full flex-col">
        <Header title="업무목표계획서" />
        <div className="flex-1 overflow-y-auto p-6">
          <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
            <p>업무목표계획서는 간편평가로 지정된 조직에서 사용합니다. 지금 소속 조직은 대상이 아닙니다.</p>
          </Notice>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <Header title="업무목표계획서" />
      {hasMine && hasList && (
        <div className="flex shrink-0 border-b bg-white px-6">
          {(['mine', 'list'] as const).map(t => (
            <button
              key={t}
              onClick={() => router.push(t === 'mine' ? '/simple-plan' : '/simple-plan?tab=list')}
              className={cn(
                'mr-6 -mb-px border-b-2 py-3 text-sm font-medium transition-colors',
                tab === t ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700',
              )}
            >
              {t === 'mine' ? '내 계획서' : (simpleEval.leadsScope ? '승인·조회' : '전체 조회')}
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-6xl space-y-4">
          {tab === 'mine' && <MyPlan year={activeYear} />}
          {tab === 'list' && !selectedUser && (
            <PlanList
              year={activeYear}
              canApprove={simpleEval.leadsScope}
              onOpen={uid => router.push(`/simple-plan?user=${encodeURIComponent(uid)}`)}
            />
          )}
          {tab === 'list' && selectedUser && (
            <PlanDetail
              key={selectedUser}
              userId={selectedUser}
              year={activeYear}
              onBack={() => router.push('/simple-plan?tab=list')}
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
    const line = view.steps.map(s => `${s.label} ${s.leaderName}`.trim()).join(' → ');
    const message = view.top
      ? '업무목표계획서를 제출하시겠습니까?\n위 승인자가 없어 제출하면 바로 확정됩니다.'
      : `업무목표계획서 승인을 요청하시겠습니까?\n${line} 순서로 승인합니다.`;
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
            {view.top ? '연말에 이 항목들을 기준으로 본인 의견을 작성합니다.' : '연말에 이 항목들을 기준으로 평가합니다.'}
          </p>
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

      <HistoryList history={view.sheet?.history ?? []} />

      {printing && <SimplePlanPrintPortal view={printing} year={year} onDone={() => setPrinting(null)} />}
    </>
  );
}

// ── 승인·조회 목록 ─────────────────────────────────────────
function PlanList({ year, canApprove, onOpen }: { year: number; canApprove: boolean; onOpen: (userId: string) => void }) {
  const [data, setData] = useState<{ scope: 'ALL' | 'LED' | 'NONE'; rows: SimplePlanRow[] } | null>(null);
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

  // 내 승인 차례인 건을 위로
  const rows = [...data.rows].sort((a, b) => Number(b.awaitingMe) - Number(a.awaitingMe));
  const count = (s: SimplePlanRow['status']) => rows.filter(r => r.status === s).length;
  const waiting = rows.filter(r => r.awaitingMe).length;

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-lg font-semibold text-gray-900">{year}년 업무목표계획서 {canApprove ? '승인·조회' : '조회'}</h3>
          <p className="text-sm text-gray-500">
            {data.scope === 'ALL'
              ? '간편평가 대상자 전체입니다. 승인은 대상자의 팀장·실장이 합니다.'
              : '본인이 승인 단계에 들어 있는 대상자입니다.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-700">대상 {rows.length}명</span>
          <span className="rounded-full bg-green-100 px-2.5 py-1 font-medium text-green-700">확정 {count('APPROVED')}</span>
          <span className="rounded-full bg-amber-100 px-2.5 py-1 font-medium text-amber-800">승인 요청 중 {count('PENDING')}</span>
          <span className="rounded-full bg-gray-100 px-2.5 py-1 font-medium text-gray-600">
            작성 전·작성 중 {count('NONE') + count('DRAFT') + count('REJECTED')}
          </span>
          {waiting > 0 && <span className="rounded-full bg-red-500 px-2.5 py-1 font-semibold text-white">내 승인 차례 {waiting}</span>}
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
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b bg-gray-50 text-left text-xs font-medium text-gray-500">
                <th className="px-4 py-2.5">소속</th>
                <th className="px-4 py-2.5">이름</th>
                <th className="px-4 py-2.5">상태</th>
                <th className="px-4 py-2.5">승인 단계</th>
                <th className="px-4 py-2.5">요청일</th>
                <th className="px-4 py-2.5"><span className="sr-only">보기</span></th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.map(r => (
                <tr
                  key={r.userId}
                  onClick={() => onOpen(r.userId)}
                  className={cn('cursor-pointer transition-colors hover:bg-gray-50', r.awaitingMe && 'bg-amber-50/60 hover:bg-amber-50')}
                >
                  <td className="px-4 py-3 text-gray-600">{r.orgName}</td>
                  <td className="px-4 py-3">
                    <span className="font-medium text-gray-900">{r.name}</span>
                    {r.position && <span className="ml-1.5 text-xs text-gray-500">{r.position}</span>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusChip status={r.status} />
                      {r.awaitingMe && <span className="rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white">승인 필요</span>}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {r.steps.length > 0
                      ? <SimplePlanSteps ownerName={r.name} status={r.status} steps={r.steps} compact />
                      : <span className="text-xs text-gray-400">{r.top ? '승인 단계 없음(제출하면 확정)' : '승인자 미지정'}</span>}
                  </td>
                  <td className="px-4 py-3 text-xs text-gray-500">{ymd(r.submittedAt) || '-'}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={e => { e.stopPropagation(); onOpen(r.userId); }}
                      className="inline-flex items-center gap-0.5 text-xs font-medium text-blue-600 hover:underline"
                    >
                      보기 <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

// ── 다른 사람의 계획서(승인·조회) ───────────────────────────
function PlanDetail({ userId, year, onBack }: { userId: string; year: number; onBack: () => void }) {
  const [view, setView] = useState<SimplePlanView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState('');
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [printing, setPrinting] = useState<SimplePlanView | null>(null);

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
            <h3 className="text-lg font-semibold text-gray-900">{view.owner.name}님의 {year}년 업무목표계획서</h3>
            <StatusChip status={status} />
          </div>
          <p className="text-sm text-gray-500">{[view.owner.orgName, view.owner.position].filter(Boolean).join(' · ')}</p>
          <SimplePlanSteps ownerName={view.owner.name} status={status} steps={view.steps} />
        </div>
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
      </div>

      {!view.target && (
        <Notice tone="muted" icon={<Info className="h-4 w-4" />}>
          <p>지금은 간편평가 대상이 아닌 사람입니다(소속 변경·퇴직 등). 남아 있는 계획서만 보여 줍니다.</p>
        </Notice>
      )}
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

      <HistoryList history={sheet?.history ?? []} />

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

      {printing && <SimplePlanPrintPortal view={printing} year={year} onDone={() => setPrinting(null)} />}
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
};

function HistoryList({ history }: { history: NonNullable<SimplePlanView['sheet']>['history'] }) {
  if (history.length === 0) return null;
  return (
    <details className="rounded-xl border border-gray-200 bg-white">
      <summary className="px-4 py-3 text-sm font-medium text-gray-700">진행 이력 ({history.length})</summary>
      <ol className="space-y-1.5 border-t px-4 py-3 text-xs text-gray-600">
        {[...history].reverse().map((h, i) => {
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
