/**
 * 간편평가 업무목표계획서 — 화면에서 서버(/api/simple-eval/plan)를 부르는 함수 모음. (2026-12-28)
 * 계획서 문서는 서버만 읽고 쓴다(화면은 Firestore 에서 직접 읽지 않는다).
 */
import { auth } from './firebase';
import { createNotification } from './firestore';
import type { SectionWeights, SimpleStepState } from './simple-eval';
import type { NotificationType, SimplePlanItem, SimplePlanStatus } from '@/types';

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
}

interface NotifyPayload { userId: string; type: NotificationType; title: string; message: string; link: string }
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
    createNotification({ ...n, category: 'GOAL', read: false }).catch(() => { /* 무시 */ });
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

export async function listSimplePlans(year: number): Promise<{ scope: 'ALL' | 'LED' | 'NONE'; rows: SimplePlanRow[] }> {
  return call({ op: 'list', year });
}

export async function getSimplePlanSummary(year: number): Promise<{
  target: boolean; leads: boolean; myStatus: SimplePlanStatus | 'NONE' | null; pendingMine: number;
}> {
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
