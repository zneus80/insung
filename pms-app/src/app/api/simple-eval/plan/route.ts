export const dynamic = 'force-dynamic';

/**
 * 간편평가 업무목표계획서·연말 실적 평가 — 읽기·쓰기 모두 이 서버 경로에서만 한다. (2026-12-28, 연말 실적·평가 2026-12-29)
 *
 * 왜 서버에서만: 계획서는 본인·승인 단계의 책임자·전체 열람자(HR 마스터·HR 관리자·최고관리자)만 봐야 하고, 연말에는 같은 문서에
 *   팀장·실장의 점수(본인에게 보이지 않음, 실장 점수는 팀장에게 보이지 않음)가 붙는다. 보는 사람에 따라
 *   내려줄 칸이 달라 보안 규칙만으로는 가릴 수 없으므로, 컬렉션(simpleEvalSheets)은 규칙에 열어 두지 않고
 *   (규칙에 없는 컬렉션은 화면에서 읽고 쓸 수 없다) 서버가 요청자를 확인한 뒤 필요한 칸만 내려준다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { op, year?, ... }
 *   읽기
 *     mine      { year }                 내 계획서·실적 내역과 승인(·평가) 단계
 *     get       { userId, year }         다른 사람의 계획서·실적 내역 — 승인(·평가) 단계의 책임자, 전체 열람자
 *     list      { year }                 승인·평가 목록 — 책임자는 본인이 단계에 든 대상자, 전체 열람자는 전체
 *     summary   { year }                 메뉴 배지·대시보드용 — 내 상태, 내 승인·평가 대기 건수
 *     lockInfo  { orgId }                조직 관리용 — 그 조직 범위에서 올해 승인 요청·확정된 계획서 수(HR·최고관리자)
 *   쓰기(활성 연도이면서 확정되지 않은 연도만)
 *     save      { year, items }          임시저장 — 본인, 작성 중·반려 상태
 *     submit    { year, items }          승인 요청 — 검증 통과 시. 위에 승인자가 없는 사람(지정 조직의 책임자)은 바로 확정
 *     withdraw  { year }                 회수 — 본인, 승인 요청 중 → 작성 중
 *     reopen    { year }                 수정 — 본인, 확정 → 작성 중(다시 승인받아야 한다). 실적 내역을 제출한 뒤에는 할 수 없다
 *     approve   { userId, year }         승인 — 지금 차례인 책임자만
 *     reject    { userId, year, reason } 반려 — 지금 차례인 책임자만, 사유 필수
 *   연말 실적·평가(확정된 계획서가 있어야 한다)
 *     reviewSave     { year, entries }                 실적 임시저장 — 본인, 작성 중·반려 상태
 *     reviewSubmit   { year, entries }                 실적 제출 — 평가기간 시작 뒤. 위에 평가자가 없는 사람은 제출로 끝난다
 *     reviewWithdraw { year }                          실적 회수 — 본인, 평가가 하나도 제출되기 전
 *     scoreSave      { userId, year, scores, comment } 평가 임시저장 — 지금 차례인 책임자만
 *     scoreSubmit    { userId, year, scores, comment } 평가 제출 — 지금 차례인 책임자만, 육성면담서가 제출된 뒤
 *     scoreReopen    { userId, year }                  평가 수정 — 가장 최근에 제출된 평가의 단계 책임자만(윗단계가 평가하기 전)
 *     reviewReturn   { userId, year, reason }          실적 반려 — 지금 차례인 책임자만, 사유 필수
 * 응답: { ok: true, ... } 또는 { error: '사유' }(4xx)
 *
 * 대상자·승인(·평가) 단계·검증 기준·점수 열람 범위는 lib/simple-eval.ts 한곳의 판정을 쓴다(화면과 같은 기준).
 * 전체 열람자는 HR 마스터·HR 관리자·최고관리자다(2026-12-29 개발자 결정 — lib/simple-eval.ts canViewAllSimpleEval).
 *   열람만 한다 — 승인·평가·반려는 단계의 책임자만 한다. 임원·팀장은 승인(·평가) 단계의 책임자일 때만 그 범위로 본다.
 * 작성 중·반려 상태의 내용은 본인만 본다 — 다른 사람에게는 상태만 내려준다.
 * 평가 점수·평가 의견·평가 진행 상황은 본인에게 내려주지 않는다. 윗단계의 평가는 아랫단계 평가자에게 내려주지 않는다.
 * 휴직자·하반기 입사자(lib/eval-exclusion.ts — 표준 평가와 같은 기준)는 연말 실적·평가에서 빠진다.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp, type Firestore, type DocumentData } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { isCeoWriter } from '@/lib/ceo-viewer';
import { evalExclusionReason, evalExclusionText } from '@/lib/eval-exclusion';
import {
  isSimpleEvalTarget, isSimpleEvalTop, isSimpleEvalApproverOf, leadsSimpleEvalOrg,
  simpleEvalRoot, simpleEvalSteps, simpleEvalStepStates, nextSimpleEvalStep,
  simpleEvalSectionWeights, parseSectionWeights, sanitizeSimplePlanItems, validateSimplePlan,
  sanitizeSimpleReviewEntries, validateSimpleReview, sanitizeSimpleScores, validateSimpleScores,
  alignSimpleReviewEntries, alignSimpleScores, simpleSelfTotal, simpleScoreTotal,
  simpleReviewStepStates, visibleSimpleScores, canViewAllSimpleEval,
  SIMPLE_PLAN_LIMITS, SIMPLE_REVIEW_LIMITS,
  type SimpleOrg, type SimplePerson, type SimpleEvalStep, type SectionWeights,
} from '@/lib/simple-eval';
import type { SimplePlanItem, SimplePlanStatus, SimpleReviewStatus } from '@/types';

const COL = 'simpleEvalSheets';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_HISTORY = 40;

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status });
}

/** 트랜잭션 안에서 판정한 거절 사유 — errors 는 검증에서 나온 전체 목록 */
interface Refusal { refuse: [number, string]; errors?: string[] }
const refuse = (status: number, error: string, errors?: string[]): Refusal =>
  (errors ? { refuse: [status, error], errors } : { refuse: [status, error] });
function isRefusal(v: unknown): v is Refusal {
  return !!v && typeof v === 'object' && 'refuse' in (v as Record<string, unknown>);
}
const failRefusal = (r: Refusal) => fail(r.refuse[0], r.refuse[1], r.errors ? { errors: r.errors } : {});

/** Firestore Timestamp 를 ISO 문자열로 깊은 변환(화면이 Date 로 복원) */
function serialize(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(serialize);
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = serialize(val);
    return out;
  }
  return v;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

interface Person extends SimplePerson {
  name: string;
  position: string;
  hidden: boolean; // 표시범위 잠금 대상(viewTag)
  /** 연말 평가 제외 판정용(lib/eval-exclusion) */
  hireDate: string | null;
  isOnLeave: boolean;
}
function toPerson(id: string, d: DocumentData | undefined): Person | null {
  if (!d) return null;
  return {
    id, role: d.role, organizationId: d.organizationId, isActive: d.isActive,
    name: str(d.name), position: str(d.position), hidden: d.viewTag === true,
    hireDate: typeof d.hireDate === 'string' && d.hireDate ? d.hireDate : null,
    isOnLeave: d.isOnLeave === true,
  };
}

async function loadOrgs(db: Firestore): Promise<SimpleOrg[]> {
  const snap = await db.collection('organizations').get();
  return snap.docs.map(d => {
    const o = d.data();
    return {
      id: d.id, name: o.name, type: o.type, parentId: o.parentId ?? null, leaderId: o.leaderId ?? null,
      isSimpleEval: o.isSimpleEval, simpleEvalWeights: o.simpleEvalWeights, archivedAt: o.archivedAt ?? null,
    };
  });
}

/** 사용자 이름 조회(단계 표시용) — 없는 사람은 빈 이름 */
async function loadNames(db: Firestore, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(id => ID_RE.test(id)))];
  const out = new Map<string, string>();
  if (uniq.length === 0) return out;
  const snaps = await db.getAll(...uniq.map(id => db.collection('users').doc(id)));
  snaps.forEach(s => out.set(s.id, str(s.data()?.name)));
  return out;
}

/** 평가기간 시작일 — 평가기간 관리(evaluationPeriods/{연도})에 정한 날. 없으면 null(제한 없음 — 표준 평가와 같은 기준) */
async function loadPeriodStart(db: Firestore, year: number): Promise<Date | null> {
  const snap = await db.collection('evaluationPeriods').doc(String(year)).get();
  const v: unknown = snap.exists ? snap.data()?.startDate : null;
  if (v instanceof Timestamp) return v.toDate();
  if (v instanceof Date) return v;
  return null;
}
const beforePeriod = (start: Date | null): boolean => !!start && Date.now() < start.getTime();

/** 육성면담서 제출 상태 — 내용은 읽지 않고 상태만 본다(내용 열람은 표준 경로 api/evaluation/forms 가 따로 판정한다) */
type MentoringState = 'NONE' | 'DRAFT' | 'SUBMITTED';
async function loadMentoring(db: Firestore, userIds: string[], year: number): Promise<Map<string, MentoringState>> {
  const uniq = [...new Set(userIds.filter(id => ID_RE.test(id)))];
  const out = new Map<string, MentoringState>();
  if (uniq.length === 0) return out;
  const snaps = await db.getAll(...uniq.map(id => db.collection('mentoringForms').doc(`${id}_${year}`)));
  snaps.forEach((s, i) => out.set(uniq[i], !s.exists ? 'NONE' : s.data()?.status === 'SUBMITTED' ? 'SUBMITTED' : 'DRAFT'));
  return out;
}

const STATUSES: SimplePlanStatus[] = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED'];
const statusOf = (d: DocumentData | null | undefined): SimplePlanStatus | null =>
  d && STATUSES.includes(d.status) ? (d.status as SimplePlanStatus) : null;
const approvedOrgIdsOf = (d: DocumentData | null | undefined): string[] =>
  Array.isArray(d?.approvals) ? d.approvals.map((a: { orgId?: unknown }) => str(a?.orgId)).filter(Boolean) : [];

// ── 연말 실적·평가(sheet.review) 읽기 도우미 ──
const REVIEW_STATUSES: SimpleReviewStatus[] = ['DRAFT', 'SUBMITTED', 'RETURNED', 'DONE'];
const reviewOf = (d: DocumentData | null | undefined): Record<string, unknown> | null => (isObj(d?.review) ? d.review : null);
const reviewStatusOf = (rv: Record<string, unknown> | null): SimpleReviewStatus | null =>
  rv && REVIEW_STATUSES.includes(rv.status as SimpleReviewStatus) ? (rv.status as SimpleReviewStatus) : null;
/** 계획서가 확정된 문서의 실적 상태(확정 전이면 null) */
const liveReviewStatusOf = (d: DocumentData | null | undefined): SimpleReviewStatus | null =>
  statusOf(d) === 'APPROVED' ? reviewStatusOf(reviewOf(d)) : null;

/** 저장된 평가 한 건 — at·items 는 저장된 값 그대로 들고 다닌다(다시 쓸 때 그대로 넣는다) */
interface StoredScore { orgId: string; label: string; by: string; byName: string; at: unknown; items: unknown[]; comment: string }
function storedScoresOf(rv: Record<string, unknown> | null): StoredScore[] {
  if (!Array.isArray(rv?.scores)) return [];
  return rv.scores.filter(isObj)
    .map(s => ({
      orgId: str(s.orgId), label: str(s.label), by: str(s.by), byName: str(s.byName),
      at: s.at ?? null, items: Array.isArray(s.items) ? s.items : [], comment: str(s.comment),
    }))
    .filter(s => s.orgId && s.by);
}
interface StoredDraft { by: string; items: unknown[]; comment: string; at: unknown }
function storedDraftsOf(rv: Record<string, unknown> | null): Record<string, StoredDraft> {
  const out: Record<string, StoredDraft> = {};
  if (!isObj(rv?.drafts)) return out;
  for (const [orgId, d] of Object.entries(rv.drafts)) {
    if (!isObj(d) || !str(d.by)) continue;
    out[orgId] = { by: str(d.by), items: Array.isArray(d.items) ? d.items : [], comment: str(d.comment), at: d.at ?? null };
  }
  return out;
}
/** 다시 쓸 때의 바탕 — 빠진 칸을 채운 온전한 모양 */
function reviewBase(rv: Record<string, unknown> | null) {
  return {
    status: reviewStatusOf(rv) ?? ('DRAFT' as SimpleReviewStatus),
    entries: Array.isArray(rv?.entries) ? rv.entries : [],
    submittedAt: rv?.submittedAt ?? null,
    completedAt: rv?.completedAt ?? null,
    returned: rv?.returned ?? null,
    scores: storedScoresOf(rv),
    drafts: storedDraftsOf(rv),
  };
}

/** 본인에게 내려주지 않는 진행 이력 — 평가 진행 상황은 본인에게 보이지 않는다 */
const HIDDEN_FROM_OWNER = new Set(['SCORED', 'SCORE_REOPENED']);

interface ViewCtx {
  orgs: SimpleOrg[];
  names: Map<string, string>;
  viewerUid: string;
  writable: boolean;
  /** 전체 열람자(HR 마스터·HR 관리자·최고관리자)인가 — 평가 점수 열람 판정에 쓴다 */
  allAccess: boolean;
  year: number;
  /** 평가기간 시작일(없으면 제한 없음) */
  periodStart: Date | null;
  /** 육성면담서 제출 상태(사용자 id 별) */
  mentoring: Map<string, MentoringState>;
}

/** 한 사람의 연말 실적·평가를 보는 사람에 맞춰 내려줄 모양으로 만든다 */
function buildReview(owner: Person, sheet: DocumentData | null, c: ViewCtx, steps: SimpleEvalStep[], target: boolean, top: boolean) {
  const isOwner = owner.id === c.viewerUid;
  const planApproved = statusOf(sheet) === 'APPROVED';
  const items: SimplePlanItem[] = planApproved && Array.isArray(sheet?.items) ? sheet.items : [];
  const rv = reviewOf(sheet);
  const status = reviewStatusOf(rv);
  const scores = storedScoresOf(rv);
  const scoredOrgIds = scores.map(s => s.orgId);
  const states = simpleReviewStepStates(planApproved ? status : null, steps, scoredOrgIds);
  const next = planApproved && status === 'SUBMITTED' ? nextSimpleEvalStep(steps, scoredOrgIds) : null;
  const exclusion = target ? evalExclusionReason(owner, c.year) : null;
  const periodOpen = !beforePeriod(c.periodStart);
  const submitted = status === 'SUBMITTED' || status === 'DONE';
  // 작성 중·반려 상태의 내용은 본인만 본다
  const contentHidden = !isOwner && !submitted;
  const showContent = planApproved && !contentHidden;
  const entries = showContent ? alignSimpleReviewEntries(rv?.entries, items) : [];
  const visible = planApproved
    ? visibleSimpleScores(scores, { uid: c.viewerUid, isOwner, allAccess: c.allAccess }, steps)
    : [];
  const myTurn = !isOwner && !!next && next.leaderId === c.viewerUid;
  const draft = myTurn && next ? storedDraftsOf(rv)[next.orgId] : undefined;
  const last = scores[scores.length - 1];
  const lastStep = last ? steps.find(s => s.orgId === last.orgId) : undefined;
  const canEdit = isOwner && target && c.writable && planApproved && !exclusion
    && (status === null || status === 'DRAFT' || status === 'RETURNED');

  return {
    planApproved,
    periodOpen,
    periodStart: c.periodStart ? c.periodStart.toISOString() : null,
    excluded: exclusion ? { reason: exclusion, text: evalExclusionText(exclusion, c.year) } : null,
    // 평가가 끝났는지는 본인에게 알려 주지 않는다 — 본인에게는 '제출 완료'까지만
    status: isOwner && status === 'DONE' ? 'SUBMITTED' : status,
    contentHidden,
    entries,
    selfTotal: showContent ? simpleSelfTotal(entries) : null,
    submittedAt: submitted ? serialize(rv?.submittedAt ?? null) : null,
    completedAt: !isOwner && status === 'DONE' ? serialize(rv?.completedAt ?? null) : null,
    returned: status === 'RETURNED' && isObj(rv?.returned) ? serialize({
      label: str(rv.returned.label), byName: str(rv.returned.byName), at: rv.returned.at ?? null, reason: str(rv.returned.reason),
    }) : null,
    steps: steps.map((s, i) => ({
      orgId: s.orgId, orgName: s.orgName, label: s.label,
      leaderId: s.leaderId, leaderName: c.names.get(s.leaderId) ?? '',
      // 평가 진행 상황은 본인에게 보이지 않는다
      state: isOwner ? 'todo' : states[i],
    })),
    scores: visible.map(s => {
      const its = alignSimpleScores(s.items, items);
      return {
        orgId: s.orgId, label: s.label, by: s.by, byName: s.byName, at: serialize(s.at),
        items: its, total: simpleScoreTotal(its), comment: s.comment,
      };
    }),
    myDraft: draft && draft.by === c.viewerUid
      ? { items: alignSimpleScores(draft.items, items), comment: draft.comment }
      : null,
    mentoring: c.mentoring.get(owner.id) ?? 'NONE',
    can: {
      edit: canEdit,
      submit: canEdit && periodOpen && (steps.length > 0 || top),
      withdraw: isOwner && target && c.writable && planApproved && submitted && scores.length === 0,
      score: myTurn && c.writable && target && !exclusion,
      return: myTurn && c.writable && target,
      reopenScore: !isOwner && c.writable && target && planApproved && submitted && !!lastStep && lastStep.leaderId === c.viewerUid,
    },
  };
}

/** 한 사람의 계획서를 보는 사람에 맞춰 내려줄 모양으로 만든다 */
function buildView(owner: Person, sheet: DocumentData | null, c: ViewCtx) {
  const isOwner = owner.id === c.viewerUid;
  const target = isSimpleEvalTarget(owner, c.orgs);
  const root = simpleEvalRoot(owner.organizationId, c.orgs);
  const steps = target ? simpleEvalSteps(owner, c.orgs) : [];
  const top = target && isSimpleEvalTop(owner, c.orgs);
  const status = statusOf(sheet);
  const approved = approvedOrgIdsOf(sheet);
  const states = simpleEvalStepStates(status, steps, approved);
  const next = status === 'PENDING' ? nextSimpleEvalStep(steps, approved) : null;
  const ownOrg = c.orgs.find(o => o.id === owner.organizationId);
  // 구분별 가중치 — 승인 요청·확정된 계획서는 그때 값, 작성 중·반려는 지금 조직 설정
  const frozen = status === 'PENDING' || status === 'APPROVED' ? parseSectionWeights(sheet?.sectionWeights) : null;
  const sectionWeights: SectionWeights = frozen ?? simpleEvalSectionWeights(root);
  // 작성 중·반려 상태의 내용은 본인만 본다
  const contentHidden = !isOwner && (status === 'DRAFT' || status === 'REJECTED');
  const editable = isOwner && target && c.writable && (status === null || status === 'DRAFT' || status === 'REJECTED');
  // 실적 내역을 제출한 뒤에는 계획서를 고칠 수 없다(실적을 회수하거나 반려받은 뒤에 고친다)
  const reviewStatus = liveReviewStatusOf(sheet);
  const reviewLocked = reviewStatus === 'SUBMITTED' || reviewStatus === 'DONE';
  const history = (Array.isArray(sheet?.history) ? sheet.history : [])
    .filter((h: unknown) => !(isOwner && isObj(h) && HIDDEN_FROM_OWNER.has(str(h.type))));

  return {
    owner: {
      id: owner.id, name: owner.name, position: owner.position, role: str(owner.role),
      orgId: str(owner.organizationId), orgName: str(ownOrg?.name),
    },
    target,
    top,
    rootOrgId: root?.id ?? null,
    rootOrgName: str(root?.name),
    sectionWeights,
    steps: steps.map((s, i) => ({
      orgId: s.orgId, orgName: s.orgName, label: s.label,
      leaderId: s.leaderId, leaderName: c.names.get(s.leaderId) ?? '', state: states[i],
    })),
    nextApproverId: next?.leaderId ?? null,
    writable: c.writable,
    contentHidden,
    sheet: sheet ? serialize({
      id: `${owner.id}_${sheet.cycleYear}`,
      userId: owner.id,
      cycleYear: sheet.cycleYear,
      status,
      items: contentHidden ? [] : (Array.isArray(sheet.items) ? sheet.items : []),
      approvals: Array.isArray(sheet.approvals) ? sheet.approvals : [],
      rejection: sheet.rejection ?? null,
      submittedAt: sheet.submittedAt ?? null,
      approvedAt: sheet.approvedAt ?? null,
      history,
      // 문서의 마지막 수정 시각은 평가자가 점수를 저장·제출할 때도 바뀐다 — 본인에게 내려주면 평가가 진행됐다는 것을 알 수 있다
      updatedAt: isOwner ? null : (sheet.updatedAt ?? null),
    }) : null,
    can: {
      edit: editable,
      withdraw: isOwner && target && c.writable && status === 'PENDING',
      reopen: isOwner && target && c.writable && status === 'APPROVED' && !reviewLocked,
      decide: !isOwner && c.writable && status === 'PENDING' && !!next && next.leaderId === c.viewerUid,
    },
    review: buildReview(owner, sheet, c, steps, target, top),
  };
}

type NotifyType =
  | 'SIMPLE_PLAN_SUBMITTED' | 'SIMPLE_PLAN_APPROVED' | 'SIMPLE_PLAN_REJECTED'
  | 'SIMPLE_RESULT_SUBMITTED' | 'SIMPLE_RESULT_RETURNED';
interface Notify { userId: string; type: NotifyType; title: string; message: string; link: string; category?: 'EVALUATION' }

function pushHistory(prev: unknown, ev: Record<string, unknown>): unknown[] {
  const list = Array.isArray(prev) ? prev : [];
  return [...list, ev].slice(-MAX_HISTORY);
}

const ymd = (d: Date): string => `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;

export async function POST(req: NextRequest) {
  try {
    const app = getAdminApp();
    const db: Firestore = getFirestore(app);

    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return fail(401, 'unauthorized');
    let uid: string;
    try { uid = (await getAuth(app).verifyIdToken(token)).uid; }
    catch { return fail(401, 'invalid token'); }

    const [meSnap, settingsSnap] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('systemSettings').doc('global').get(),
    ]);
    const meData = meSnap.data();
    const me = toPerson(uid, meData);
    if (!me || !meData || meData.isActive === false) return fail(403, '권한이 없습니다.');

    const settings = settingsSnap.data() ?? {};
    const activeYear: number = typeof settings.activeYear === 'number' ? settings.activeYear : new Date().getFullYear();
    const lockedYears: number[] = Array.isArray(settings.lockedYears) ? settings.lockedYears : [];
    const viewScopeLocked = settings.viewScopeLocked === true;

    const body = await req.json().catch(() => ({}));
    const op: string = typeof body?.op === 'string' ? body.op : '';
    const year = body?.year === undefined ? activeYear : Number(body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, '연도가 올바르지 않습니다.');
    const writable = year === activeYear && !lockedYears.includes(year);

    // 전체 열람: HR 마스터·HR 관리자·최고관리자(읽기만). 그 밖의 사람은 승인(·평가) 단계의 책임자일 때만 그 범위로 본다.
    const allAccess = canViewAllSimpleEval(meData);
    const orgs = await loadOrgs(db);
    const sheetRef = (userId: string) => db.collection(COL).doc(`${userId}_${year}`);
    const ctxFor = async (owner: Person): Promise<ViewCtx> => {
      const [names, periodStart, mentoring] = await Promise.all([
        loadNames(db, simpleEvalSteps(owner, orgs).map(s => s.leaderId)),
        loadPeriodStart(db, year),
        loadMentoring(db, [owner.id], year),
      ]);
      return { orgs, names, viewerUid: uid, writable, allAccess, year, periodStart, mentoring };
    };

    // ───────── 읽기 ─────────
    if (op === 'mine') {
      const snap = await sheetRef(uid).get();
      return NextResponse.json({ ok: true, activeYear, view: buildView(me, snap.exists ? snap.data()! : null, await ctxFor(me)) });
    }

    if (op === 'get') {
      const userId = str(body?.userId);
      if (!ID_RE.test(userId)) return fail(400, '잘못된 요청입니다.');
      const owner = userId === uid ? me : toPerson(userId, (await db.collection('users').doc(userId).get()).data());
      if (!owner) return fail(404, '사용자를 찾을 수 없습니다.');
      if (owner.id !== uid) {
        if (viewScopeLocked && owner.hidden) return fail(404, '사용자를 찾을 수 없습니다.');
        if (!allAccess && !isSimpleEvalApproverOf(uid, owner, orgs)) return fail(403, '이 계획서를 볼 권한이 없습니다.');
      }
      const snap = await sheetRef(owner.id).get();
      return NextResponse.json({ ok: true, activeYear, view: buildView(owner, snap.exists ? snap.data()! : null, await ctxFor(owner)) });
    }

    if (op === 'list') {
      const leads = leadsSimpleEvalOrg(uid, orgs);
      if (!allAccess && !leads) return NextResponse.json({ ok: true, activeYear, scope: 'NONE', rows: [] });
      const [usersSnap, sheetsSnap, periodStart] = await Promise.all([
        db.collection('users').get(),
        db.collection(COL).where('cycleYear', '==', year).get(),
        loadPeriodStart(db, year),
      ]);
      const people = usersSnap.docs.map(d => toPerson(d.id, d.data())).filter((p): p is Person => !!p);
      const names = new Map(people.map(p => [p.id, p.name]));
      const sheets = new Map(sheetsSnap.docs.map(d => [str(d.data().userId), d.data()]));
      const orgName = new Map(orgs.map(o => [o.id, str(o.name)]));
      const listed = people
        .filter(p => isSimpleEvalTarget(p, orgs) && !(viewScopeLocked && p.hidden))
        .filter(p => allAccess || (p.id !== uid && isSimpleEvalApproverOf(uid, p, orgs)));
      const mentoring = await loadMentoring(db, listed.map(p => p.id), year);
      const ctx: ViewCtx = { orgs, names, viewerUid: uid, writable, allAccess, year, periodStart, mentoring };
      const rows = listed
        .map(p => {
          const sheet = sheets.get(p.id) ?? null;
          const status = statusOf(sheet);
          const steps = simpleEvalSteps(p, orgs);
          const top = isSimpleEvalTop(p, orgs);
          const approved = approvedOrgIdsOf(sheet);
          const states = simpleEvalStepStates(status, steps, approved);
          const next = status === 'PENDING' ? nextSimpleEvalStep(steps, approved) : null;
          // 연말 실적·평가 — 한 사람 화면과 같은 판정(buildReview)을 써서, 보는 사람이 볼 수 있는 점수만 싣는다
          const rv = buildReview(p, sheet, ctx, steps, true, top);
          return {
            userId: p.id, name: p.name, position: p.position, role: str(p.role),
            orgId: str(p.organizationId), orgName: orgName.get(str(p.organizationId)) ?? '',
            top,
            status: status ?? 'NONE',
            submittedAt: serialize(sheet?.submittedAt ?? null),
            approvedAt: serialize(sheet?.approvedAt ?? null),
            steps: steps.map((s, i) => ({ label: s.label, leaderName: names.get(s.leaderId) ?? '', state: states[i] })),
            nextLabel: next?.label ?? null,
            nextApproverName: next ? (names.get(next.leaderId) ?? '') : null,
            awaitingMe: writable && !!next && next.leaderId === uid,
            review: {
              status: rv.planApproved ? (rv.status ?? 'NONE') : 'NONE',
              submittedAt: rv.submittedAt,
              steps: rv.steps.map(s => ({ label: s.label, leaderName: s.leaderName, state: s.state })),
              awaitingMyScore: rv.can.score,
              selfTotal: rv.selfTotal,
              totals: rv.scores.map(s => ({ label: s.label, total: s.total })),
              excluded: rv.excluded?.text ?? null,
              mentoring: rv.mentoring,
            },
          };
        })
        .sort((a, b) =>
          a.orgName.localeCompare(b.orgName, 'ko')
          || Number(b.role === 'TEAM_LEAD') - Number(a.role === 'TEAM_LEAD')
          || a.name.localeCompare(b.name, 'ko'));
      return NextResponse.json({
        ok: true, activeYear, scope: allAccess ? 'ALL' : 'LED', rows,
        reviewOpen: !beforePeriod(periodStart), periodStart: periodStart ? periodStart.toISOString() : null,
      });
    }

    if (op === 'summary') {
      const target = isSimpleEvalTarget(me, orgs);
      const leads = leadsSimpleEvalOrg(uid, orgs);
      const periodStart = await loadPeriodStart(db, year);
      let myStatus: string | null = null;
      let myReviewStatus: string | null = null;
      let myReviewExcluded: string | null = null;
      if (target) {
        const mineData = (await sheetRef(uid).get()).data();
        myStatus = statusOf(mineData) ?? 'NONE';
        // 평가가 끝났는지는 본인에게 알려 주지 않는다
        const rs = liveReviewStatusOf(mineData);
        myReviewStatus = rs === 'DONE' ? 'SUBMITTED' : (rs ?? 'NONE');
        const exclusion = evalExclusionReason(me, year);
        myReviewExcluded = exclusion ? evalExclusionText(exclusion, year) : null;
      }
      let pendingMine = 0;
      let pendingScoreMine = 0;
      if (leads && writable) {
        const cand = (await db.collection(COL).where('cycleYear', '==', year).get()).docs
          .map(d => d.data())
          .filter(d => ID_RE.test(str(d.userId)) && d.userId !== uid)
          .filter(d => d.status === 'PENDING' || liveReviewStatusOf(d) === 'SUBMITTED');
        if (cand.length > 0) {
          const ownerSnaps = await db.getAll(...cand.map(d => db.collection('users').doc(str(d.userId))));
          const scoreMine: string[] = [];
          cand.forEach((d, i) => {
            const owner = toPerson(ownerSnaps[i].id, ownerSnaps[i].data());
            if (!owner || !isSimpleEvalTarget(owner, orgs) || (viewScopeLocked && owner.hidden)) return;
            const steps = simpleEvalSteps(owner, orgs);
            if (d.status === 'PENDING') {
              if (nextSimpleEvalStep(steps, approvedOrgIdsOf(d))?.leaderId === uid) pendingMine++;
              return;
            }
            if (evalExclusionReason(owner, year)) return;
            const scored = storedScoresOf(reviewOf(d)).map(s => s.orgId);
            if (nextSimpleEvalStep(steps, scored)?.leaderId === uid) scoreMine.push(owner.id);
          });
          // 육성면담서까지 제출되어 지금 평가할 수 있는 건만 센다
          if (scoreMine.length > 0) {
            const mentoring = await loadMentoring(db, scoreMine, year);
            pendingScoreMine = scoreMine.filter(id => mentoring.get(id) === 'SUBMITTED').length;
          }
        }
      }
      return NextResponse.json({
        ok: true, activeYear, target, leads, myStatus, pendingMine,
        myReviewStatus, myReviewExcluded, pendingScoreMine, reviewOpen: !beforePeriod(periodStart),
      });
    }

    if (op === 'lockInfo') {
      // 조직 관리에서 간편평가 체크·가중치를 바꿔도 되는지 — 건수만 돌려준다
      const canManageOrgs = meData.isHrAdmin === true || meData.isHrMaster === true || isCeoWriter(meData);
      if (!canManageOrgs) return fail(403, '권한이 없습니다.');
      const orgId = str(body?.orgId);
      if (!ID_RE.test(orgId)) return fail(400, '잘못된 요청입니다.');
      const subtree = new Set<string>();
      const walk = (id: string, depth: number) => {
        if (subtree.has(id) || depth > 12) return;
        subtree.add(id);
        orgs.filter(o => o.parentId === id).forEach(c => walk(c.id, depth + 1));
      };
      walk(orgId, 0);
      const docs = (await db.collection(COL).where('cycleYear', '==', activeYear).get()).docs.map(d => d.data());
      const submitted = docs.filter(d =>
        (d.status === 'PENDING' || d.status === 'APPROVED')
        && (subtree.has(str(d.organizationId)) || d.rootOrgId === orgId)).length;
      return NextResponse.json({ ok: true, year: activeYear, submitted });
    }

    // ───────── 쓰기 ─────────
    const PLAN_OWNER_OPS = ['save', 'submit', 'withdraw', 'reopen'];
    const PLAN_DECIDE_OPS = ['approve', 'reject'];
    const REVIEW_OWNER_OPS = ['reviewSave', 'reviewSubmit', 'reviewWithdraw'];
    const REVIEW_SCORE_OPS = ['scoreSave', 'scoreSubmit', 'scoreReopen', 'reviewReturn'];
    if (![...PLAN_OWNER_OPS, ...PLAN_DECIDE_OPS, ...REVIEW_OWNER_OPS, ...REVIEW_SCORE_OPS].includes(op)) return fail(400, '잘못된 요청입니다.');
    const isReviewOp = REVIEW_OWNER_OPS.includes(op) || REVIEW_SCORE_OPS.includes(op);
    if (lockedYears.includes(year)) {
      return fail(409, `${year}년은 확정된 연도입니다. ${isReviewOp ? '실적 내역·평가를' : '계획서를'} 바꿀 수 없습니다.`);
    }
    if (year !== activeYear) {
      return fail(409, `지금은 ${activeYear}년 ${isReviewOp ? '실적 내역만 작성·평가' : '계획서만 작성·승인'}할 수 있습니다.`);
    }

    const now = FieldValue.serverTimestamp();
    const stamp = Timestamp.now(); // 배열 안에는 서버 시각 표시를 넣을 수 없어 요청 처리 시각을 쓴다
    const notify: Notify[] = [];

    // ── 본인 작업 ──
    if (PLAN_OWNER_OPS.includes(op)) {
      if (!isSimpleEvalTarget(me, orgs)) return fail(403, '간편평가 대상이 아닙니다.');
      const root = simpleEvalRoot(me.organizationId, orgs)!;
      const weights = simpleEvalSectionWeights(root);
      const ref = sheetRef(uid);
      const actor = { by: uid, byName: me.name, at: stamp };

      let items: SimplePlanItem[] = [];
      let steps: SimpleEvalStep[] = [];
      if (op === 'save' || op === 'submit') {
        const clean = sanitizeSimplePlanItems(body?.items);
        if (!clean) return fail(400, '계획서 내용이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
        items = clean;
      }
      if (op === 'submit') {
        const errors = validateSimplePlan(items, weights);
        if (errors.length > 0) return fail(400, errors[0], { errors });
        steps = simpleEvalSteps(me, orgs);
        if (steps.length === 0 && !isSimpleEvalTop(me, orgs)) {
          return fail(409, '승인할 책임자가 지정되어 있지 않습니다. 인사팀에 조직 책임자 지정을 요청해 주세요.');
        }
      }

      const result = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data()! : null;
        const status = statusOf(cur) ?? 'DRAFT';
        const base = {
          userId: uid, cycleYear: year,
          organizationId: str(me.organizationId), rootOrgId: root.id,
          updatedAt: now,
        };

        if (op === 'save' || op === 'submit') {
          if (status !== 'DRAFT' && status !== 'REJECTED') {
            return refuse(409, '승인 요청 중이거나 확정된 계획서는 바로 고칠 수 없습니다. 회수하거나 수정으로 되돌린 뒤 고쳐 주세요.');
          }
          const content = { ...base, sectionWeights: weights, items };
          if (op === 'save') {
            if (cur) tx.update(ref, content);
            else tx.set(ref, { ...content, status: 'DRAFT', approvals: [], rejection: null, history: [], createdAt: now });
            return {};
          }
          // submit — 위에 승인자가 없는 사람(지정 조직의 책임자)은 제출로 확정
          const direct = steps.length === 0;
          const next = {
            ...content,
            status: direct ? 'APPROVED' : 'PENDING',
            approvals: [],
            rejection: null,
            submittedAt: now,
            approvedAt: direct ? now : null,
            history: pushHistory(cur?.history, { type: 'SUBMITTED', ...actor, ...(direct ? { note: '위 승인자가 없어 바로 확정' } : {}) }),
          };
          if (cur) tx.update(ref, next);
          else tx.set(ref, { ...next, createdAt: now });
          return {};
        }

        if (!cur) return refuse(404, '계획서가 없습니다.');
        if (op === 'withdraw') {
          if (status !== 'PENDING') return refuse(409, '승인 요청 중인 계획서만 회수할 수 있습니다.');
          tx.update(ref, {
            ...base, status: 'DRAFT', approvals: [], submittedAt: null,
            history: pushHistory(cur.history, { type: 'WITHDRAWN', ...actor }),
          });
          return {};
        }
        // reopen
        if (status !== 'APPROVED') return refuse(409, '확정된 계획서만 수정으로 되돌릴 수 있습니다.');
        const rs = reviewStatusOf(reviewOf(cur));
        if (rs === 'SUBMITTED' || rs === 'DONE') {
          return refuse(409, '실적 내역을 제출한 뒤에는 계획서를 고칠 수 없습니다. 실적 내역을 회수한 뒤에 고쳐 주세요.');
        }
        tx.update(ref, {
          ...base, status: 'DRAFT', approvals: [], submittedAt: null, approvedAt: null,
          history: pushHistory(cur.history, { type: 'REOPENED', ...actor }),
        });
        return {};
      });
      if (isRefusal(result)) return failRefusal(result);

      if (op === 'submit' && steps.length > 0) {
        notify.push({
          userId: steps[0].leaderId, type: 'SIMPLE_PLAN_SUBMITTED',
          title: '업무목표계획서 승인 요청',
          message: `${me.name}님이 ${year}년 업무목표계획서 승인을 요청했습니다.`,
          link: `/simple-plan?user=${uid}`,
        });
      }
      const fresh = await ref.get();
      return NextResponse.json({ ok: true, activeYear, notify, view: buildView(me, fresh.exists ? fresh.data()! : null, await ctxFor(me)) });
    }

    // ── 연말 실적 — 본인 작업 ──
    if (REVIEW_OWNER_OPS.includes(op)) {
      if (!isSimpleEvalTarget(me, orgs)) return fail(403, '간편평가 대상이 아닙니다.');
      const exclusion = evalExclusionReason(me, year);
      if (exclusion && op !== 'reviewWithdraw') {
        return fail(409, `올해 평가 대상이 아닙니다(${evalExclusionText(exclusion, year)}).`);
      }
      const steps = simpleEvalSteps(me, orgs);
      if (op === 'reviewSubmit') {
        const periodStart = await loadPeriodStart(db, year);
        if (periodStart && beforePeriod(periodStart)) {
          return fail(409, `아직 평가기간이 아닙니다. ${ymd(periodStart)}부터 제출할 수 있습니다(그 전에는 임시저장만 됩니다).`);
        }
        if (steps.length === 0 && !isSimpleEvalTop(me, orgs)) {
          return fail(409, '평가할 책임자가 지정되어 있지 않습니다. 인사팀에 조직 책임자 지정을 요청해 주세요.');
        }
      }
      const ref = sheetRef(uid);
      const actor = { by: uid, byName: me.name, at: stamp };

      const result = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data()! : null;
        if (!cur || statusOf(cur) !== 'APPROVED') {
          return refuse(409, '확정된 업무목표계획서가 있어야 실적 내역을 작성할 수 있습니다.');
        }
        const items: SimplePlanItem[] = Array.isArray(cur.items) ? cur.items : [];
        const rv = reviewOf(cur);
        const rstatus = reviewStatusOf(rv);
        const base = reviewBase(rv);

        if (op === 'reviewSave' || op === 'reviewSubmit') {
          if (rstatus === 'SUBMITTED' || rstatus === 'DONE') {
            return refuse(409, '제출한 실적 내역은 바로 고칠 수 없습니다. 회수한 뒤 고쳐 주세요.');
          }
          const entries = sanitizeSimpleReviewEntries(body?.entries, items);
          if (!entries) return refuse(400, '실적 내역이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
          if (op === 'reviewSave') {
            // 반려된 것을 고치는 중이면 반려 상태(사유 표시)를 그대로 둔다
            tx.update(ref, { review: { ...base, entries }, updatedAt: now });
            return {};
          }
          const errors = validateSimpleReview(entries, items);
          if (errors.length > 0) return refuse(400, errors[0], errors);
          // 위에 평가자가 없는 사람(지정 조직의 책임자)은 제출로 끝난다
          const direct = steps.length === 0;
          tx.update(ref, {
            review: {
              ...base, entries, status: direct ? 'DONE' : 'SUBMITTED',
              submittedAt: now, completedAt: direct ? now : null, returned: null, scores: [],
            },
            updatedAt: now,
            history: pushHistory(cur.history, { type: 'RESULT_SUBMITTED', ...actor, ...(direct ? { note: '위 평가자가 없어 제출로 끝남' } : {}) }),
          });
          return {};
        }

        // reviewWithdraw
        if (rstatus !== 'SUBMITTED' && rstatus !== 'DONE') return refuse(409, '제출한 실적 내역만 회수할 수 있습니다.');
        if (base.scores.length > 0) {
          return refuse(409, '평가가 진행되어 회수할 수 없습니다. 고쳐야 하면 평가자에게 반려를 요청해 주세요.');
        }
        tx.update(ref, {
          review: { ...base, status: 'DRAFT', submittedAt: null, completedAt: null },
          updatedAt: now,
          history: pushHistory(cur.history, { type: 'RESULT_WITHDRAWN', ...actor }),
        });
        return {};
      });
      if (isRefusal(result)) return failRefusal(result);

      if (op === 'reviewSubmit' && steps.length > 0) {
        notify.push({
          userId: steps[0].leaderId, type: 'SIMPLE_RESULT_SUBMITTED', category: 'EVALUATION',
          title: '실적 내역 평가 요청',
          message: `${me.name}님이 ${year}년 세부 실적 내역을 제출했습니다. 평가해 주세요.`,
          link: `/simple-plan?user=${uid}&view=result`,
        });
      }
      const fresh = await ref.get();
      return NextResponse.json({ ok: true, activeYear, notify, view: buildView(me, fresh.exists ? fresh.data()! : null, await ctxFor(me)) });
    }

    // ── 다른 사람의 문서에 하는 작업(승인·반려, 평가) — 대상자 확인 ──
    const userId = str(body?.userId);
    if (!ID_RE.test(userId)) return fail(400, '잘못된 요청입니다.');
    const scoring = REVIEW_SCORE_OPS.includes(op);
    if (userId === uid) {
      return fail(403, scoring ? '본인의 실적 내역은 직접 평가할 수 없습니다.' : '본인의 계획서는 직접 승인·반려할 수 없습니다.');
    }
    const owner = toPerson(userId, (await db.collection('users').doc(userId).get()).data());
    if (!owner || (viewScopeLocked && owner.hidden)) return fail(404, '사용자를 찾을 수 없습니다.');
    if (!isSimpleEvalTarget(owner, orgs)) return fail(409, '간편평가 대상이 아닌 사람의 계획서입니다.');
    const steps = simpleEvalSteps(owner, orgs);
    if (!steps.some(s => s.leaderId === uid)) {
      return fail(403, scoring ? '이 사람의 평가자가 아닙니다.' : '이 계획서의 승인자가 아닙니다.');
    }
    const ref = sheetRef(userId);

    // ── 연말 평가 — 평가자 작업 ──
    if (scoring) {
      const exclusion = evalExclusionReason(owner, year);
      if (exclusion && (op === 'scoreSave' || op === 'scoreSubmit')) {
        return fail(409, `평가 제외 대상입니다(${evalExclusionText(exclusion, year)}).`);
      }
      let reason = '';
      if (op === 'reviewReturn') {
        reason = str(body?.reason).trim();
        if (!reason) return fail(400, '반려 사유를 적어 주세요.');
        if (reason.length > SIMPLE_REVIEW_LIMITS.reason) return fail(400, `반려 사유는 ${SIMPLE_REVIEW_LIMITS.reason}자까지 적을 수 있습니다.`);
      }
      const comment = op === 'scoreSave' || op === 'scoreSubmit' ? str(body?.comment).trim() : '';
      if (comment.length > SIMPLE_REVIEW_LIMITS.comment) return fail(400, `평가 의견은 ${SIMPLE_REVIEW_LIMITS.comment}자까지 적을 수 있습니다.`);
      if (op === 'scoreSubmit') {
        // 표준 평가와 같은 기준 — 본인이 낼 것(실적 내역·육성면담서)이 모두 제출된 뒤에 평가한다
        const mentoring = await loadMentoring(db, [userId], year);
        if (mentoring.get(userId) !== 'SUBMITTED') {
          return fail(409, '육성면담서가 아직 제출되지 않았습니다. 육성면담서가 제출된 뒤에 평가를 제출할 수 있습니다.');
        }
      }
      const actor = { by: uid, byName: me.name, at: stamp };

      const result = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data()! : null;
        const rv = reviewOf(cur);
        const rstatus = reviewStatusOf(rv);
        if (!cur || statusOf(cur) !== 'APPROVED' || !rv || (rstatus !== 'SUBMITTED' && rstatus !== 'DONE')) {
          return refuse(409, '제출된 실적 내역이 없습니다. 화면을 새로 고쳐 주세요.');
        }
        const items: SimplePlanItem[] = Array.isArray(cur.items) ? cur.items : [];
        const base = reviewBase(rv);
        const scored = base.scores.map(s => s.orgId);

        if (op === 'scoreReopen') {
          const last = base.scores[base.scores.length - 1];
          const lastStep = last ? steps.find(s => s.orgId === last.orgId) : undefined;
          if (!last || !lastStep || lastStep.leaderId !== uid) {
            const mine = base.scores.some(s => steps.find(st => st.orgId === s.orgId)?.leaderId === uid);
            return refuse(409, mine
              ? '윗단계 평가가 제출되어 고칠 수 없습니다. 윗단계 평가자가 평가를 되돌린 뒤에 고칠 수 있습니다.'
              : '제출한 평가가 없습니다. 화면을 새로 고쳐 주세요.');
          }
          tx.update(ref, {
            review: {
              ...base, status: 'SUBMITTED', completedAt: null,
              scores: base.scores.slice(0, -1),
              drafts: { ...base.drafts, [last.orgId]: { by: last.by, items: last.items, comment: last.comment, at: stamp } },
            },
            updatedAt: now,
            history: pushHistory(cur.history, { type: 'SCORE_REOPENED', ...actor, label: lastStep.label }),
          });
          return { after: null as SimpleEvalStep | null, step: lastStep };
        }

        if (rstatus !== 'SUBMITTED') return refuse(409, '이미 평가가 끝났습니다. 화면을 새로 고쳐 주세요.');
        const step = nextSimpleEvalStep(steps, scored);
        if (!step || step.leaderId !== uid) return refuse(409, '지금은 평가할 차례가 아닙니다. 화면을 새로 고쳐 주세요.');

        if (op === 'reviewReturn') {
          // 그때까지 제출된 평가는 임시저장으로 옮겨 둔다 — 본인이 고쳐 다시 내면 처음 단계부터 다시 평가한다
          const drafts = { ...base.drafts };
          for (const s of base.scores) drafts[s.orgId] = { by: s.by, items: s.items, comment: s.comment, at: stamp };
          tx.update(ref, {
            review: {
              ...base, status: 'RETURNED', completedAt: null, scores: [], drafts,
              returned: { orgId: step.orgId, label: step.label, ...actor, reason },
            },
            updatedAt: now,
            history: pushHistory(cur.history, { type: 'RESULT_RETURNED', ...actor, label: step.label, note: reason }),
          });
          return { after: null as SimpleEvalStep | null, step };
        }

        const clean = sanitizeSimpleScores(body?.scores, items);
        if (!clean) return refuse(400, '평가 점수가 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
        if (op === 'scoreSave') {
          tx.update(ref, {
            review: { ...base, drafts: { ...base.drafts, [step.orgId]: { by: uid, items: clean, comment, at: stamp } } },
            updatedAt: now,
          });
          return { after: null as SimpleEvalStep | null, step };
        }
        // scoreSubmit
        const errors = validateSimpleScores(clean, items);
        if (errors.length > 0) return refuse(400, errors[0], errors);
        const drafts = { ...base.drafts };
        delete drafts[step.orgId];
        const after = nextSimpleEvalStep(steps, [...scored, step.orgId]);
        tx.update(ref, {
          review: {
            ...base, status: after ? 'SUBMITTED' : 'DONE', completedAt: after ? null : now, drafts,
            scores: [...base.scores, { orgId: step.orgId, label: step.label, ...actor, items: clean, comment }],
          },
          updatedAt: now,
          history: pushHistory(cur.history, { type: 'SCORED', ...actor, label: step.label }),
        });
        return { after, step };
      });
      if (isRefusal(result)) return failRefusal(result);

      if (op === 'reviewReturn') {
        const short = reason.length > 200 ? `${reason.slice(0, 200)}…` : reason;
        notify.push({
          userId, type: 'SIMPLE_RESULT_RETURNED', category: 'EVALUATION',
          title: '실적 내역 반려',
          message: `${year}년 세부 실적 내역이 반려되었습니다. 사유: ${short}`,
          link: '/simple-plan?tab=result',
        });
      } else if (op === 'scoreSubmit' && result.after) {
        notify.push({
          userId: result.after.leaderId, type: 'SIMPLE_RESULT_SUBMITTED', category: 'EVALUATION',
          title: '실적 내역 평가 요청',
          message: `${owner.name}님의 ${year}년 세부 실적 내역이 ${result.step.label} 평가를 거쳐 올라왔습니다. 평가해 주세요.`,
          link: `/simple-plan?user=${userId}&view=result`,
        });
      }
      // 평가가 끝나도 본인에게는 알리지 않는다(평가 결과를 돌려주지 않는 방식)
      const fresh = await ref.get();
      return NextResponse.json({ ok: true, activeYear, notify, view: buildView(owner, fresh.exists ? fresh.data()! : null, await ctxFor(owner)) });
    }

    // ── 승인·반려 ──
    let reason = '';
    if (op === 'reject') {
      reason = str(body?.reason).trim();
      if (!reason) return fail(400, '반려 사유를 적어 주세요.');
      if (reason.length > SIMPLE_PLAN_LIMITS.reason) return fail(400, `반려 사유는 ${SIMPLE_PLAN_LIMITS.reason}자까지 적을 수 있습니다.`);
    }

    const result = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data()! : null;
      if (!cur || statusOf(cur) !== 'PENDING') return refuse(409, '승인 요청 중인 계획서가 아닙니다. 화면을 새로 고쳐 주세요.');
      const approved = approvedOrgIdsOf(cur);
      const step = nextSimpleEvalStep(steps, approved);
      if (!step || step.leaderId !== uid) return refuse(409, '지금은 승인할 차례가 아닙니다. 화면을 새로 고쳐 주세요.');
      const actor = { by: uid, byName: me.name, at: stamp };

      if (op === 'reject') {
        tx.update(ref, {
          status: 'REJECTED', approvals: [],
          rejection: { orgId: step.orgId, label: step.label, ...actor, reason },
          updatedAt: now,
          history: pushHistory(cur.history, { type: 'REJECTED', ...actor, label: step.label, note: reason }),
        });
        return { after: null as SimpleEvalStep | null, step };
      }
      const approvals = [...(Array.isArray(cur.approvals) ? cur.approvals : []), { orgId: step.orgId, label: step.label, ...actor }];
      const after = nextSimpleEvalStep(steps, [...approved, step.orgId]);
      tx.update(ref, {
        approvals,
        ...(after ? {} : { status: 'APPROVED', approvedAt: now }),
        updatedAt: now,
        history: pushHistory(cur.history, { type: 'APPROVED', ...actor, label: step.label }),
      });
      return { after, step };
    });
    if (isRefusal(result)) return failRefusal(result);

    if (op === 'reject') {
      const short = reason.length > 200 ? `${reason.slice(0, 200)}…` : reason;
      notify.push({
        userId, type: 'SIMPLE_PLAN_REJECTED',
        title: '업무목표계획서 반려',
        message: `${year}년 업무목표계획서가 반려되었습니다. 사유: ${short}`,
        link: '/simple-plan',
      });
    } else if (result.after) {
      notify.push({
        userId: result.after.leaderId, type: 'SIMPLE_PLAN_SUBMITTED',
        title: '업무목표계획서 승인 요청',
        message: `${owner.name}님의 ${year}년 업무목표계획서가 ${result.step.label} 승인을 거쳐 올라왔습니다.`,
        link: `/simple-plan?user=${userId}`,
      });
    } else {
      notify.push({
        userId, type: 'SIMPLE_PLAN_APPROVED',
        title: '업무목표계획서 확정',
        message: `${year}년 업무목표계획서가 확정되었습니다.`,
        link: '/simple-plan',
      });
    }
    const fresh = await ref.get();
    return NextResponse.json({ ok: true, activeYear, notify, view: buildView(owner, fresh.exists ? fresh.data()! : null, await ctxFor(owner)) });
  } catch (e) {
    console.error('[simple-eval/plan] 실패', e);
    return fail(500, '처리 중 오류가 발생했습니다.');
  }
}
