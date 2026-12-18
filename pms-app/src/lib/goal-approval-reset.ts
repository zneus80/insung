// 목표 결재 기록 초기화·원복 헬퍼.
//  - 반려·재상신 시 이전 사이클의 승인 기록이 남아 결재 단계를 건너뛰는 문제 방지
//  - 수정요청 반려·회수 시 요청 직전 상태(가중치·KPI·공동수행자·승인 기록)로 원복

import { deleteField, type FieldValue } from 'firebase/firestore';
import type { Goal } from '@/types';

const APPROVAL_KEYS = [
  'leadApprovedBy', 'leadApprovedAt',
  'hqApprovedBy', 'hqApprovedAt',
  'approvedBy', 'approvedAt',
  'topApprovedBy', 'topApprovedAt',
] as const;

const COMPLETION_KEYS = [
  'completionLeadApprovedBy', 'completionLeadApprovedAt',
  'completionHqApprovedBy', 'completionHqApprovedAt',
  'completionExecApprovedBy', 'completionExecApprovedAt',
  'completionTopApprovedBy', 'completionTopApprovedAt',
] as const;

const ABANDON_KEYS = [
  'abandonLeadApprovedBy', 'abandonLeadApprovedAt',
  'abandonExecApprovedBy', 'abandonExecApprovedAt',
  'abandonTopApprovedBy', 'abandonTopApprovedAt',
] as const;

function cleared(keys: readonly string[]): Record<string, FieldValue> {
  const out: Record<string, FieldValue> = {};
  for (const k of keys) out[k] = deleteField();
  return out;
}

/** 신규 승인 결재 기록(팀장·본부장·임원·상위임원) 삭제 필드 */
export function clearedApprovalFields(): Record<string, FieldValue> { return cleared(APPROVAL_KEYS); }
/** 완료 확인 결재 기록 삭제 필드 */
export function clearedCompletionFields(): Record<string, FieldValue> { return cleared(COMPLETION_KEYS); }
/** 포기 결재 기록 삭제 필드 */
export function clearedAbandonFields(): Record<string, FieldValue> { return cleared(ABANDON_KEYS); }

/** 수정요청 시점의 승인 기록 스냅샷 (값이 있는 것만) — modifySnapshot.approval 로 저장 */
export function snapshotApprovalFields(goal: Goal): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const src = goal as unknown as Record<string, unknown>;
  for (const k of APPROVAL_KEYS) {
    if (src[k] !== undefined && src[k] !== null) out[k] = src[k];
  }
  return out;
}

/**
 * 수정요청 반려·회수 시 원복 필드.
 *  - 가중치·KPI·공동수행자·관련조직: 스냅샷에 있으면 요청 전 값으로
 *  - 승인 기록: 스냅샷(approval)에 있으면 복원, 없으면(구버전 요청) 삭제
 */
export function modifyRestoreFields(snap: Goal['modifySnapshot'] | undefined): Record<string, unknown> {
  const s = (snap ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if ('weight' in s) out.weight = typeof s.weight === 'number' ? s.weight : deleteField();
  if (Array.isArray(s.kpis)) out.kpis = s.kpis;
  if (Array.isArray(s.collaboratorIds)) out.collaboratorIds = s.collaboratorIds;
  if (Array.isArray(s.relatedOrgIds) && s.relatedOrgIds.length > 0) out.relatedOrgIds = s.relatedOrgIds;
  const approval = (s.approval && typeof s.approval === 'object') ? s.approval as Record<string, unknown> : null;
  for (const k of APPROVAL_KEYS) {
    out[k] = approval && approval[k] !== undefined && approval[k] !== null ? approval[k] : deleteField();
  }
  return out;
}
