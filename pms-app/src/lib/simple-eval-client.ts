/**
 * 간편평가 업무목표계획서·연말 실적 평가 — 화면에서 서버(/api/simple-eval/plan)를 부르는 함수 모음. (2026-12-28)
 * 계획서 문서는 서버만 읽고 쓴다(화면은 Firestore 에서 직접 읽지 않는다).
 * 평가 점수는 서버가 보는 사람에 맞춰 내려준 것만 받는다 — 화면에서 가리는 것이 아니다.
 */
import { auth } from './firebase';
import { createNotification } from './firestore';
import type { SectionWeights, SimpleStepState } from './simple-eval';
import type {
  NotificationCategory, NotificationType, SimplePlanItem, SimplePlanStatus,
  SimpleReviewEntry, SimpleReviewStatus, SimpleScoreItem,
} from '@/types';

export interface SimplePlanStepView {
  orgId: string;
  orgName: string;
  /** 팀장·실장 등 */
  label: string;
  leaderId: string;
  leaderName: string;
  state: SimpleStepState;
}

export interface SimplePlanSheetView {
  id: string;
  userId: string;
  cycleYear: number;
  status: SimplePlanStatus | null;
  items: SimplePlanItem[];
  approvals: { orgId: string; label: string; by: string; byName: string; at: string }[];
  rejection: { orgId: string; label: string; by: string; byName: string; at: string; reason: string } | null;
  submittedAt: string | null;
  approvedAt: string | null;
  history: { type: string; by: string; byName: string; at: string; label?: string; note?: string }[];
  updatedAt: string | null;
}

/** 평가자 한 사람이 제출한 평가 — 볼 수 있는 것만 내려온다 */
export interface SimpleReviewScoreView {
  orgId: string;
  /** 팀장·실장 등 */
  label: string;
  by: string;
  byName: string;
  at: string | null;
  items: SimpleScoreItem[];
  total: number;
  comment: string;
}

export type SimpleMentoringState = 'NONE' | 'DRAFT' | 'SUBMITTED';

/** 한 사람의 연말 실적·평가 — 서버가 보는 사람에 맞춰 내려준 모양 */
export interface SimpleReviewView {
  /** 계획서가 확정되어 실적 내역을 쓸 수 있는 상태인가 */
  planApproved: boolean;
  /** 평가기간이 시작되었는가(제출 가능) */
  periodOpen: boolean;
  periodStart: string | null;
  /** 평가 제외 대상(휴직·하반기 입사)이면 사유 */
  excluded: { reason: string; text: string } | null;
  /** 본인에게는 평가가 끝나도 '제출 완료'(SUBMITTED)까지만 내려온다 */
  status: SimpleReviewStatus | null;
  /** 작성 중·반려 상태라 내용을 내려받지 못함(본인이 아닌 경우) */
  contentHidden: boolean;
  entries: SimpleReviewEntry[];
  selfTotal: number | null;
  submittedAt: string | null;
  completedAt: string | null;
  returned: { label: string; byName: string; at: string | null; reason: string } | null;
  /** 평가 단계 — 본인에게는 진행 상태가 내려오지 않는다(모두 todo) */
  steps: SimplePlanStepView[];
  scores: SimpleReviewScoreView[];
  /** 지금 내 차례일 때 내가 임시저장해 둔 점수 */
  myDraft: { items: SimpleScoreItem[]; comment: string } | null;
  /** 육성면담서 제출 상태 */
  mentoring: SimpleMentoringState;
  can: { edit: boolean; submit: boolean; withdraw: boolean; score: boolean; return: boolean; reopenScore: boolean };
}

/** 한 사람의 계획서 — 서버가 보는 사람에 맞춰 내려준 모양 */
export interface SimplePlanView {
  owner: { id: string; name: string; position: string; role: string; orgId: string; orgName: string };
  /** 간편평가 대상자인가 */
  target: boolean;
  /** 위에 승인자가 없는 사람(지정 조직의 책임자) — 제출하면 바로 확정 */
  top: boolean;
  rootOrgId: string | null;
  rootOrgName: string;
  sectionWeights: SectionWeights;
  steps: SimplePlanStepView[];
  nextApproverId: string | null;
  /** 지금 작성·승인할 수 있는 연도인가(활성 연도이면서 확정 전) */
  writable: boolean;
  /** 작성 중·반려 상태라 내용을 내려받지 못함(본인이 아닌 경우) */
  contentHidden: boolean;
  sheet: SimplePlanSheetView | null;
  can: { edit: boolean; withdraw: boolean; reopen: boolean; decide: boolean };
  /** 연말 실적·평가 */
  review: SimpleReviewView;
}

export interface SimplePlanRow {
  userId: string;
  name: string;
  position: string;
  role: string;
  orgId: string;
  orgName: string;
  top: boolean;
  status: SimplePlanStatus | 'NONE';
  submittedAt: string | null;
  approvedAt: string | null;
  steps: { label: string; leaderName: string; state: SimpleStepState }[];
  nextLabel: string | null;
  nextApproverName: string | null;
  awaitingMe: boolean;
  /** 연말 실적·평가 요약 — 점수는 보는 사람이 볼 수 있는 것만 */
  review: {
    status: SimpleReviewStatus | 'NONE';
    submittedAt: string | null;
    steps: { label: string; leaderName: string; state: SimpleStepState }[];
    /** 지금 내가 평가할 차례인가 */
    awaitingMyScore: boolean;
    selfTotal: number | null;
    totals: { label: string; total: number }[];
    /** 평가 제외 사유(대상이면 null) */
    excluded: string | null;
    mentoring: SimpleMentoringState;
  };
}

interface NotifyPayload { userId: string; type: NotificationType; title: string; message: string; link: string; category?: NotificationCategory }
interface ViewResponse { ok: true; activeYear: number; view: SimplePlanView; notify?: NotifyPayload[] }

/** 서버가 알려 준 거절 사유를 담는다 — errors 는 계획서 검증에서 나온 전체 목록 */
export class SimplePlanError extends Error {
  errors: string[];
  constructor(message: string, errors: string[] = []) {
    super(message);
    this.name = 'SimplePlanError';
    this.errors = errors;
  }
}

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const fbUser = auth.currentUser;
  if (!fbUser) throw new SimplePlanError('로그인이 필요합니다.');
  const idToken = await fbUser.getIdToken();
  const res = await fetch('/api/simple-eval/plan', {
    method: 'POST',
    headers: { Authorization: `Bearer ${idToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = typeof data?.error === 'string' && data.error ? data.error : '처리에 실패했습니다.';
    throw new SimplePlanError(msg, Array.isArray(data?.errors) ? data.errors : []);
  }
  return data as T;
}

/** 서버가 정해 준 알림을 보낸다(인앱 + 이메일 수신 설정자에게 메일). 실패해도 본 작업에는 영향이 없다 */
function sendNotifications(list: NotifyPayload[] | undefined) {
  for (const n of list ?? []) {
    createNotification({ ...n, category: n.category ?? 'GOAL', read: false }).catch(() => { /* 무시 */ });
  }
}

async function write(body: Record<string, unknown>): Promise<SimplePlanView> {
  const r = await call<ViewResponse>(body);
  sendNotifications(r.notify);
  return r.view;
}

export async function getMySimplePlan(year: number): Promise<SimplePlanView> {
  return (await call<ViewResponse>({ op: 'mine', year })).view;
}

export async function getSimplePlanOf(userId: string, year: number): Promise<SimplePlanView> {
  return (await call<ViewResponse>({ op: 'get', userId, year })).view;
}

export interface SimplePlanListResult {
  scope: 'ALL' | 'LED' | 'NONE';
  rows: SimplePlanRow[];
  /** 평가기간이 시작되었는가 */
  reviewOpen?: boolean;
  periodStart?: string | null;
}

export async function listSimplePlans(year: number): Promise<SimplePlanListResult> {
  return call({ op: 'list', year });
}

export interface SimplePlanSummary {
  target: boolean;
  leads: boolean;
  myStatus: SimplePlanStatus | 'NONE' | null;
  /** 내가 승인할 계획서 수 */
  pendingMine: number;
  /** 내 실적 내역 상태 — 평가가 끝나도 본인에게는 SUBMITTED 까지만 */
  myReviewStatus: SimpleReviewStatus | 'NONE' | null;
  /** 내가 올해 평가 제외 대상(휴직·하반기 입사)이면 그 사유 */
  myReviewExcluded: string | null;
  /** 내가 지금 평가할 수 있는 실적 내역 수(육성면담서까지 제출된 건) */
  pendingScoreMine: number;
  /** 평가기간이 시작되었는가 */
  reviewOpen: boolean;
}

export async function getSimplePlanSummary(year: number): Promise<SimplePlanSummary> {
  return call({ op: 'summary', year });
}

/** 조직 관리 — 그 조직 범위에서 올해 승인 요청·확정된 계획서 수 */
export async function getSimpleEvalLockInfo(orgId: string): Promise<{ year: number; submitted: number }> {
  return call({ op: 'lockInfo', orgId });
}

export const saveSimplePlan = (year: number, items: SimplePlanItem[]) => write({ op: 'save', year, items });
export const submitSimplePlan = (year: number, items: SimplePlanItem[]) => write({ op: 'submit', year, items });
export const withdrawSimplePlan = (year: number) => write({ op: 'withdraw', year });
export const reopenSimplePlan = (year: number) => write({ op: 'reopen', year });
export const approveSimplePlan = (userId: string, year: number) => write({ op: 'approve', userId, year });
export const rejectSimplePlan = (userId: string, year: number, reason: string) => write({ op: 'reject', userId, year, reason });

// ── 연말 실적·평가 ──
export const saveSimpleReview = (year: number, entries: SimpleReviewEntry[]) => write({ op: 'reviewSave', year, entries });
export const submitSimpleReview = (year: number, entries: SimpleReviewEntry[]) => write({ op: 'reviewSubmit', year, entries });
export const withdrawSimpleReview = (year: number) => write({ op: 'reviewWithdraw', year });
export const saveSimpleScore = (userId: string, year: number, scores: SimpleScoreItem[], comment: string) =>
  write({ op: 'scoreSave', userId, year, scores, comment });
export const submitSimpleScore = (userId: string, year: number, scores: SimpleScoreItem[], comment: string) =>
  write({ op: 'scoreSubmit', userId, year, scores, comment });
export const reopenSimpleScore = (userId: string, year: number) => write({ op: 'scoreReopen', userId, year });
export const returnSimpleReview = (userId: string, year: number, reason: string) => write({ op: 'reviewReturn', userId, year, reason });
