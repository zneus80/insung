'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { format } from 'date-fns';
import { ko } from 'date-fns/locale';
import { ArrowLeft, Calendar, Weight, Send, XCircle, CheckCircle2, Flag, CheckCheck, Pencil, Trash2, RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import {
  updateGoal,
  addGoalHistory,
  getGoalHistories,
  addProgressUpdate,
  updateProgressUpdate,
  deleteProgressUpdate,
  getProgressUpdates,
  getUser,
  getAllUsers,
  getOrganizations,
  createNotification,
  COLLECTIONS,
} from '@/lib/firestore';
import { notifyNextApprover, notifyAllChainParties, type GoalBroadcastEvent } from '@/lib/goal-notifications';
import {
  approverTitle, approvalStepName, topExecOrgOf, computeDirectSubmitApproval, stageLabel,
  holdsSeveralSeats, combineMyApproval, awaitsTopCompletion,
} from '@/lib/approval-filters';
import TaskGoalForm from '@/components/goals/TaskGoalForm';
import MemberInfoModal from '@/components/members/MemberInfoModal';
import GeneralGoalForm from '@/components/goals/GeneralGoalForm';
import { db } from '@/lib/firebase';
import { doc, getDoc } from 'firebase/firestore';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Progress } from '@/components/ui/progress';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import Header from '@/components/layout/Header';
import GoalStatusBadge from '@/components/goals/GoalStatusBadge';
import { toast } from 'sonner';
import type { Goal, GoalHistory, GoalFieldChanges, ProgressUpdate, User, Organization } from '@/types';
import { fromTimestamp } from '@/lib/firestore';
import { Timestamp } from 'firebase/firestore';
import { clearedApprovalFields, clearedCompletionFields, clearedAbandonFields, modifyRestoreFields } from '@/lib/goal-approval-reset';
import { cn, shiftEnterSubmit } from '@/lib/utils';

// ── 변경 항목 diff 표시 컴포넌트 ──
function FieldChangesView({ changes, usersMap }: { changes: GoalFieldChanges; usersMap: Record<string, User> }) {
  const userName = (id: string) => usersMap[id]?.name ?? id;
  const collabsToText = (ids: string[]) => ids.length === 0 ? '없음' : ids.map(userName).join(', ');
  type Row = { label: string; from: string; to: string; multiline?: boolean };
  const rows: Row[] = [];
  if (changes.title)        rows.push({ label: '제목',       from: changes.title.from || '—',                        to: changes.title.to || '—' });
  if (changes.description)  rows.push({ label: '세부내용',   from: changes.description.from || '—',                  to: changes.description.to || '—', multiline: true });
  if (changes.dueDate)      rows.push({ label: '추진기한',   from: changes.dueDate.from || '—',                      to: changes.dueDate.to || '—' });
  if (changes.progress)     rows.push({ label: '진행률',     from: `${changes.progress.from}%`,                      to: `${changes.progress.to}%` });
  if (changes.ownerId)      rows.push({ label: '수행자',     from: userName(changes.ownerId.from),                   to: userName(changes.ownerId.to) });
  if (changes.collaboratorIds) rows.push({ label: '공동수행자', from: collabsToText(changes.collaboratorIds.from),  to: collabsToText(changes.collaboratorIds.to) });
  if (changes.isConfidential) rows.push({ label: '대내외비',     from: changes.isConfidential.from ? '설정' : '해제', to: changes.isConfidential.to ? '설정' : '해제' });

  if (rows.length === 0) return null;

  return (
    <div className="mt-2 rounded-md border border-amber-200 bg-amber-50/40 px-3 py-2">
      <div className="text-[11px] font-semibold text-amber-700 mb-1.5">변경 사항</div>
      <div className="space-y-1.5">
        {rows.map(r => (
          <div key={r.label} className="grid grid-cols-[5rem_1fr_auto_1fr] gap-2 text-xs items-start">
            <div className="text-gray-600 font-medium pt-0.5">{r.label}</div>
            <div className={cn('text-gray-500 line-through pt-0.5 break-words', r.multiline && 'whitespace-pre-wrap')}>{r.from}</div>
            <div className="text-gray-400 pt-0.5">→</div>
            <div className={cn(
              'pt-0.5 break-words font-semibold text-gray-900 bg-yellow-200/70 rounded px-1.5 -mx-1.5 py-0.5',
              r.multiline && 'whitespace-pre-wrap',
            )}>{r.to}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

const GOAL_TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  'TASK': { label: '과제업무', cls: 'bg-blue-100 text-blue-700' },
  'MAJOR': { label: '주요업무', cls: 'bg-green-100 text-green-700' },
  'OTHER': { label: '기타업무', cls: 'bg-gray-100 text-gray-600' },
  'COLLAB': { label: '공동과제업무', cls: 'bg-purple-100 text-purple-700' },
  'TRANSFERRED': { label: '이관업무', cls: 'bg-amber-100 text-amber-700' },
};

// v0.76: 이관·공동 분류 우선, 없으면 일반 유형 표시.
// 공동과제업무는 owner/collaborator 누가 보든 동일하게 표시 (collaboratorIds 비어있지 않으면).
function getGoalTypeBadge(goal: Goal, _viewerId?: string) {
  if (goal.previousOwnerId) return GOAL_TYPE_BADGE['TRANSFERRED'];
  if ((goal.collaboratorIds ?? []).length > 0) return GOAL_TYPE_BADGE['COLLAB'];
  if (goal.goalType === 'TASK') return GOAL_TYPE_BADGE['TASK'];
  if (goal.goalType === 'GENERAL') {
    return goal.generalType === 'MAJOR' ? GOAL_TYPE_BADGE['MAJOR'] : GOAL_TYPE_BADGE['OTHER'];
  }
  return null;
}

const IMPORTANCE_LABEL: Record<string, string> = {
  HIGH: '높음',
  MEDIUM: '보통',
  LOW: '낮음',
};

export default function GoalDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { userProfile } = useAuth();
  const { isYearLocked } = useActiveYear();
  const router = useRouter();

  const [goal, setGoal] = useState<Goal | null>(null);
  const [goalOwner, setGoalOwner] = useState<User | null>(null);
  // 확정(잠금) 연도 목표는 모든 변경(상신·진행·완료·포기·회수·삭제·승인) 차단 — 읽기 전용
  const goalLocked = !!goal && isYearLocked(goal.cycleYear);
  function blockIfLocked(): boolean {
    if (goalLocked) { toast.error(`${goal?.cycleYear}년은 확정된 연도입니다. 변경할 수 없습니다.`); return true; }
    return false;
  }
  const [allOrgs, setAllOrgs] = useState<Organization[]>([]);
  const [histories, setHistories] = useState<GoalHistory[]>([]);
  const [updates, setUpdates] = useState<ProgressUpdate[]>([]);
  const [usersMap, setUsersMap] = useState<Record<string, User>>({});
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'progress' | 'history'>('progress');
  const [tabInitialized, setTabInitialized] = useState(false);

  // 초기 탭 결정 — 진입 경로(소스) 기준:
  //  - 승인대기함에서 열림(?from=approvals) → '변경 이력' 기본 (결재자가 변경 내용·요청 의견 즉시 확인)
  //  - 그 외(핵심목표 관리·진행현황 등) → '진행상황' 기본
  useEffect(() => {
    if (loading || !goal || tabInitialized) return;
    let fromApprovals = false;
    try { fromApprovals = new URLSearchParams(window.location.search).get('from') === 'approvals'; } catch { /* 무시 */ }
    if (fromApprovals) setActiveTab('history');
    setTabInitialized(true);
  }, [loading, goal, tabInitialized]);

  const [newProgress, setNewProgress] = useState(0);
  const [progressComment, setProgressComment] = useState('');
  // 수동 진행기록 인라인 수정 (작성 1주일 이내·본인만)
  const [editingUpdateId, setEditingUpdateId] = useState<string | null>(null);
  const [editUpdateText, setEditUpdateText] = useState('');
  // 반려 의견
  const [rejectComment, setRejectComment] = useState('');
  const [showRejectInput, setShowRejectInput] = useState(false);
  // 승인 의견 (E1)
  const [approveComment, setApproveComment] = useState('');
  const [showApproveInput, setShowApproveInput] = useState(false);
  // 승인요청 의견 (요청자)
  const [approvalRequestComment, setApprovalRequestComment] = useState('');
  const [showApprovalRequestInput, setShowApprovalRequestInput] = useState(false);
  // 포기요청 의견 (E3)
  const [abandonComment, setAbandonComment] = useState('');
  const [showAbandonInput, setShowAbandonInput] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);

  async function load() {
    try {
      const snap = await getDoc(doc(db, COLLECTIONS.GOALS, id));
      if (!snap.exists()) { router.push('/goals'); return; }
      const data = snap.data();
      const loadedGoal: Goal = {
        ...data,
        id: snap.id,
        dueDate: fromTimestamp(data.dueDate as Timestamp) ?? new Date(),
        createdAt: fromTimestamp(data.createdAt as Timestamp) ?? new Date(),
        updatedAt: fromTimestamp(data.updatedAt as Timestamp) ?? new Date(),
        approvedAt: fromTimestamp(data.approvedAt as Timestamp),
        leadApprovedAt: fromTimestamp(data.leadApprovedAt as Timestamp),
        abandonLeadApprovedAt: fromTimestamp(data.abandonLeadApprovedAt as Timestamp),
      } as Goal;

      const [owner, h, u, orgs, allUsers] = await Promise.all([
        getUser(loadedGoal.userId),
        getGoalHistories(id),
        getProgressUpdates(id),
        getOrganizations(),
        getAllUsers(),
      ]);
      setGoal(loadedGoal);
      setGoalOwner(owner);
      setAllOrgs(orgs);
      setNewProgress(loadedGoal.progress);
      setHistories(h);
      setUpdates(u);
      setUsersMap(Object.fromEntries(allUsers.map(usr => [usr.id, usr])));
    } catch (e: any) {
      toast.error(`목표를 불러오지 못했습니다: ${e?.code ?? e?.message ?? ''}`);
      router.push('/goals');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!id) return;
    load();
  }, [id]);

  // ── 팀원 액션 ──────────────────────────────────────────
  async function requestApproval() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    setActionLoading(true);
    try {
      // 상신자가 이 목표의 결재자인 단계는 자동 승인 — 폼 상신과 같은 계산(computeDirectSubmitApproval).
      //  팀장 역할 본부장이 산하 팀에 등록한 본인 목표는 결재선 첫 단계가 본인이라,
      //  '승인요청'으로만 올리면 본인도 임원도 승인할 수 없어 결재가 멈춘다. 그 외에는 종전대로 '승인요청'.
      const auto = computeDirectSubmitApproval({
        goal,
        ownerRole: goalOwner?.role ?? usersMap[goal.userId]?.role,
        allOrgs,
        submitterId: userProfile.id,
        submitterRole: userProfile.role,
        submitterOrgId: userProfile.organizationId,
      });
      // 재상신은 결재를 처음부터 다시 — 이전 사이클(반려 전)의 승인 기록이 남으면 단계를 건너뛴다.
      //  (자동 승인 기록은 비운 뒤에 덮어쓴다)
      await updateGoal(id, { status: auto.status, ...clearedApprovalFields(), ...auto.fields } as unknown as Partial<Goal>);
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: goal.status, newStatus: auto.status,
        comment: '승인 요청' + (auto.stageRole ? ` (${stageLabel(auto.stageRole)} 단계 자동 승인)` : ''),
        ...(approvalRequestComment.trim() ? { submitComment: approvalRequestComment.trim() } : {}),
      });
      // 알림 기준 목표 = 저장 직후 상태(지난 승인 기록은 비우고 자동 승인 기록만 반영)
      const submittedGoal = {
        ...goal, status: auto.status,
        leadApprovedBy: undefined, hqApprovedBy: undefined, approvedBy: undefined, topApprovedBy: undefined,
        ...auto.fields,
      } as Goal;
      // ── 결재자 알림 (다음 단계) ──
      await notifyNextApprover({
        goal: submittedGoal,
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        action: 'SUBMIT',
      });
      // ── F7: 체인 전원 broadcast (수행자·공동수행자·체인 담당자) ──
      await notifyAllChainParties({
        goal: submittedGoal,
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        event: 'SUBMITTED',
      });
      setApprovalRequestComment('');
      setShowApprovalRequestInput(false);
      toast.success('승인 요청을 보냈습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  async function requestCompletion() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    setActionLoading(true);
    try {
      // 새 완료요청은 완료 결재 체인을 처음부터 다시 태운다 — 과거 완료 사이클에서 남은
      // 완료 승인 플래그(회수·재개 후 잔존)를 반드시 초기화해야 결재가 상위로 올라간다.
      const { deleteField } = await import('firebase/firestore');
      await updateGoal(id, {
        status: 'COMPLETED', progress: 100,
        completedAt: new Date(),   // 전사 '완료 항목' 신규 배지 판정 기준
        completionLeadApprovedBy: deleteField(), completionLeadApprovedAt: deleteField(),
        completionHqApprovedBy: deleteField(), completionHqApprovedAt: deleteField(),
        completionExecApprovedBy: deleteField(), completionExecApprovedAt: deleteField(),
        completionTopApprovedBy: deleteField(), completionTopApprovedAt: deleteField(),
      } as unknown as Partial<Goal>);
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: goal.status, newStatus: 'COMPLETED',
        comment: '완료 요청',
      });
      // ── 결재자 알림 (다음 단계) ──
      await notifyNextApprover({
        goal: { ...goal, status: 'COMPLETED', progress: 100 },
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        action: 'REQUEST_COMPLETION',
      });
      // ── F7: 체인 전원 broadcast ──
      await notifyAllChainParties({
        goal: { ...goal, status: 'COMPLETED', progress: 100 },
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        event: 'COMPLETION_REQUESTED',
      });
      toast.success('완료 확인 요청을 보냈습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  async function requestAbandon() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    setActionLoading(true);
    try {
      // 새 포기요청은 포기 결재 체인을 처음부터 다시 — 과거 사이클의 잔존 승인 플래그 초기화.
      const { deleteField } = await import('firebase/firestore');
      await updateGoal(id, {
        status: 'PENDING_ABANDON',
        abandonLeadApprovedBy: deleteField(), abandonLeadApprovedAt: deleteField(),
        abandonExecApprovedBy: deleteField(), abandonExecApprovedAt: deleteField(),
        abandonTopApprovedBy: deleteField(), abandonTopApprovedAt: deleteField(),
      } as unknown as Partial<Goal>);
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: goal.status, newStatus: 'PENDING_ABANDON',
        comment: '포기 요청',
        ...(abandonComment.trim() ? { submitComment: abandonComment.trim() } : {}),
      });
      // ── 결재자 알림 (다음 단계) ──
      await notifyNextApprover({
        goal: { ...goal, status: 'PENDING_ABANDON' },
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        action: 'REQUEST_ABANDON',
      });
      // ── F7: 체인 전원 broadcast ──
      await notifyAllChainParties({
        goal: { ...goal, status: 'PENDING_ABANDON' },
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        event: 'ABANDON_REQUESTED',
      });
      setAbandonComment('');
      setShowAbandonInput(false);
      toast.success('포기 요청을 보냈습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  async function withdrawApproval() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    if (!confirm('승인 요청을 회수하시겠습니까? 임시저장 상태로 돌아갑니다.')) return;
    setActionLoading(true);
    try {
      await updateGoal(id, { status: 'DRAFT' });
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: 'PENDING_APPROVAL', newStatus: 'DRAFT',
        comment: '승인 요청 회수',
      });
      toast.success('승인 요청을 회수했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  // 수정 요청 회수 — deferred ownership: userId/collaboratorIds 는 변하지 않은 상태이므로
  // 콘텐츠(modifySnapshot)만 원복하고 pending* 필드 제거.
  // 구버전 reassignFromId 데이터도 호환: 있으면 userId/collabs 원복까지 수행.
  async function withdrawModifyRequest() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    const isOwnerChangePending = !!goal.pendingOwnerId;
    const isLegacyReassign = !!goal.reassignFromId;
    const msg = (isOwnerChangePending || isLegacyReassign)
      ? `수행자 변경 요청을 회수하시겠습니까? 변경이 취소됩니다.`
      : '수정 요청을 회수하시겠습니까? 이전 승인 상태로 돌아갑니다.';
    if (!confirm(msg)) return;
    setActionLoading(true);
    try {
      const { doc: fsDoc, updateDoc: rawUpdate, serverTimestamp: sts, Timestamp: FsTimestamp, deleteField } = await import('firebase/firestore');
      const revertStatus: Goal['status'] = (goal.progress ?? 0) > 0 ? 'IN_PROGRESS' : 'APPROVED';
      function toDate(v: any): Date | null {
        if (!v) return null;
        if (typeof v?.toDate === 'function') return v.toDate();
        if (v instanceof Date) return v;
        const d = new Date(v);
        return isNaN(d.getTime()) ? null : d;
      }
      const snap = goal.modifySnapshot;
      const snapDue = snap ? toDate(snap.dueDate) : null;
      // 구버전 호환: reassignFromId 있으면 userId 도 원복 (snapshot/swap 폴백)
      let legacyOwnerRestore: any = {};
      if (isLegacyReassign) {
        legacyOwnerRestore.userId = goal.reassignFromId;
        legacyOwnerRestore.organizationId = goal.reassignFromOrgId ?? goal.organizationId;
        if (snap?.collaboratorIds) {
          legacyOwnerRestore.collaboratorIds = snap.collaboratorIds;
        } else {
          // 폴백: 새 수행자(현 userId)를 collab 로 강등, 기존 수행자(reassignFromId)는 제외
          const currentCollabs = goal.collaboratorIds ?? [];
          legacyOwnerRestore.collaboratorIds = Array.from(new Set([
            goal.userId,
            ...currentCollabs.filter(id => id !== goal.reassignFromId && id !== goal.userId),
          ]));
        }
      }
      const restoreContent: any = {
        ...(snap?.title !== undefined ? { title: snap.title } : {}),
        ...(snap?.description !== undefined ? { description: snap.description } : {}),
        ...(snapDue ? { dueDate: FsTimestamp.fromDate(snapDue) } : {}),
        ...(typeof snap?.isConfidential === 'boolean' ? { isConfidential: snap.isConfidential } : {}),
      };
      await rawUpdate(fsDoc(db, COLLECTIONS.GOALS, id), {
        status: revertStatus,
        ...restoreContent,
        ...modifyRestoreFields(snap),
        ...legacyOwnerRestore,
        modifyRequestedBy: deleteField(),
        modifySnapshot: deleteField(),
        pendingOwnerId: deleteField(),
        pendingOwnerName: deleteField(),
        pendingOwnerOrgId: deleteField(),
        pendingCollaboratorIds: deleteField(),
        reassignFromId: deleteField(),
        reassignFromName: deleteField(),
        reassignFromOrgId: deleteField(),
        updatedAt: sts(),
      });
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: goal.status, newStatus: revertStatus,
        comment: (isOwnerChangePending || isLegacyReassign)
          ? '수행자 변경 요청 회수'
          : '수정 요청 회수',
      });
      toast.success((isOwnerChangePending || isLegacyReassign) ? '수행자 변경 요청을 회수했습니다.' : '수정 요청을 회수했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  // 완료 요청 회수 — COMPLETED → IN_PROGRESS/APPROVED 복귀 (팀장 1차 승인 전에만 가능)
  async function withdrawCompletion() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    if (!confirm('완료 요청을 회수하시겠습니까? 이전 진행 상태로 돌아갑니다.')) return;
    setActionLoading(true);
    try {
      const revertStatus: Goal['status'] = (goal.progress ?? 0) > 0 ? 'IN_PROGRESS' : 'APPROVED';
      // 회수 시 완료 승인 플래그를 모두 비워, 재요청이 깨끗한 결재 체인으로 다시 올라가게 한다.
      const { deleteField } = await import('firebase/firestore');
      await updateGoal(id, {
        status: revertStatus, progress: goal.progress,
        completionLeadApprovedBy: deleteField(), completionLeadApprovedAt: deleteField(),
        completionHqApprovedBy: deleteField(), completionHqApprovedAt: deleteField(),
        completionExecApprovedBy: deleteField(), completionExecApprovedAt: deleteField(),
        completionTopApprovedBy: deleteField(), completionTopApprovedAt: deleteField(),
      } as unknown as Partial<Goal>);
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: 'COMPLETED', newStatus: revertStatus,
        comment: '완료 요청 회수',
      });
      toast.success('완료 요청을 회수했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  // 포기 요청 회수 — PENDING_ABANDON → IN_PROGRESS/APPROVED 복귀 (팀장 1차 승인 전에만 가능)
  async function withdrawAbandon() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    if (!confirm('포기 요청을 회수하시겠습니까? 이전 진행 상태로 돌아갑니다.')) return;
    setActionLoading(true);
    try {
      const revertStatus: Goal['status'] = (goal.progress ?? 0) > 0 ? 'IN_PROGRESS' : 'APPROVED';
      // 회수 시 포기 승인 플래그를 모두 비워 재요청이 깨끗한 결재 체인으로 올라가게 한다.
      const { deleteField } = await import('firebase/firestore');
      await updateGoal(id, {
        status: revertStatus,
        abandonLeadApprovedBy: deleteField(), abandonLeadApprovedAt: deleteField(),
        abandonExecApprovedBy: deleteField(), abandonExecApprovedAt: deleteField(),
        abandonTopApprovedBy: deleteField(), abandonTopApprovedAt: deleteField(),
      } as unknown as Partial<Goal>);
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'STATUS_CHANGED',
        previousStatus: 'PENDING_ABANDON', newStatus: revertStatus,
        comment: '포기 요청 회수',
      });
      toast.success('포기 요청을 회수했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  async function handleDelete() {
    if (!goal || !userProfile) return;
    if (blockIfLocked()) return;
    if (!confirm('이 목표를 휴지통으로 이동하시겠습니까?')) return;
    setActionLoading(true);
    try {
      // 반려 전 승인 기록이 남아 있으면 '포기 확정'(ABANDONED + approvedBy)으로 오인되므로 함께 비운다.
      await updateGoal(id, { status: 'ABANDONED', ...clearedApprovalFields() } as unknown as Partial<Goal>);
      toast.success('휴지통으로 이동했습니다.');
      router.push('/goals');
    } catch {
      toast.error('오류가 발생했습니다.');
      setActionLoading(false);
    }
  }

  async function submitProgress() {
    if (!goal || !userProfile || !progressComment.trim()) return;
    if (blockIfLocked()) return;
    setActionLoading(true);
    try {
      // 본인 또는 공동수행자는 진행률 + 코멘트, 그 외(팀장·본부장·임원) 결재자는 코멘트만 저장
      const isGoalOwner = goal.userId === userProfile.id;
      const isGoalCollab = (goal.collaboratorIds ?? []).includes(userProfile.id);
      const canSetProgress = isGoalOwner || isGoalCollab;
      await addProgressUpdate({
        goalId: id, userId: userProfile.id,
        progress: canSetProgress ? newProgress : goal.progress,
        comment: progressComment,
      });
      if (canSetProgress) {
        await updateGoal(id, {
          progress: newProgress,
          status: goal.status === 'APPROVED' ? 'IN_PROGRESS' : goal.status,
        });
      }
      // 결재자가 코멘트 단 경우 → 목표 owner 에게 알림
      if (!canSetProgress && goal.userId !== userProfile.id) {
        try {
          await createNotification({
            userId: goal.userId,
            type: 'GOAL_COMMENT',
            category: 'GOAL',
            title: goal.title,
            message: `${userProfile.name}님이 코멘트를 남겼습니다: ${progressComment.slice(0, 60)}${progressComment.length > 60 ? '…' : ''}`,
            link: `/goals/${id}`,
            read: false,
          });
        } catch { /* 알림 실패 무시 */ }
      }
      setProgressComment('');
      toast.success(canSetProgress ? '진행상황이 업데이트되었습니다.' : '코멘트를 등록했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  // 수동 진행기록 수정 가능 여부 — 주간보고 연동(weekNumber) 아님 + 본인 작성 + 작성 1주일 이내 + 확정연도 아님
  const PROGRESS_EDIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  function canEditUpdate(u: ProgressUpdate): boolean {
    return !u.weekNumber
      && !!userProfile && u.userId === userProfile.id
      && !goalLocked
      && (Date.now() - u.createdAt.getTime()) <= PROGRESS_EDIT_WINDOW_MS;
  }
  function startEditUpdate(u: ProgressUpdate) {
    setEditingUpdateId(u.id);
    setEditUpdateText(u.comment ?? '');
  }
  async function saveEditedUpdate(u: ProgressUpdate) {
    if (!canEditUpdate(u) || !editUpdateText.trim()) return;
    setActionLoading(true);
    try {
      await updateProgressUpdate(u.id, { comment: editUpdateText.trim() });
      setEditingUpdateId(null);
      toast.success('진행사항을 수정했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }
  async function removeUpdate(u: ProgressUpdate) {
    if (!canEditUpdate(u)) return;
    if (!confirm('이 진행사항을 삭제하시겠습니까?')) return;
    setActionLoading(true);
    try {
      await deleteProgressUpdate(u.id);
      toast.success('진행사항을 삭제했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  // ── 승인 액션 ──────────────────────────────────────────
  async function approveGoal() {
    if (!goal || !userProfile || !goalOwner) return;
    if (isYearLocked(goal.cycleYear)) { toast.error(`${goal.cycleYear}년은 확정된 연도입니다. 승인 처리가 불가합니다.`); return; }
    setActionLoading(true);
    try {
      let updateData: Parameters<typeof updateGoal>[1] = {};
      let newStatus: Goal['status'] = goal.status;
      let successMsg = '';
      // 승인자 직책 라벨 — 본인 직책(position) 우선
      const usersArr = Object.values(usersMap);
      const teamLeadTitle = approverTitle(teamOrg?.leaderId, usersArr, '팀장');
      const hqTitle = approverTitle(hqOrg?.leaderId, usersArr, '본부장');
      const execTitle = approverTitle(divOrg?.leaderId ?? hqOrg?.leaderId, usersArr, '임원');

      if (severalSeats) {
        // 결재선의 자리를 둘 이상 맡은 책임자 — 지금 차례부터 이어진 내 단계를 한 번에 처리한다(판정은 lib/approval-filters)
        const mine = combineMyApproval(goal, allOrgs, ownerRole, userProfile);
        if (mine) {
          newStatus = mine.status;
          updateData = mine.update;
          const isRequest = goal.status === 'COMPLETED' || goal.status === 'PENDING_ABANDON';   // 완료·포기 요청
          successMsg = (mine.stages[0].proxyUserId === userProfile.id ? '팀장 부재로 1차를 대행했습니다. ' : '')
            + `${mine.label}${isRequest ? '' : ' 완료'}.`
            + (mine.next ? ` ${approverTitle(mine.next.stage.userId, usersArr, stageLabel(mine.next.stage.role))}의 ${mine.next.step} ${goal.status === 'COMPLETED' ? '확인' : '승인'}을 기다립니다.` : '');
        }
      } else if (iAmTeamLead && ownerIsMemberLike) {
        if (goal.status === 'PENDING_APPROVAL') {
          // 과제업무: 1차 승인 → LEAD_APPROVED (본부/임원 추가 승인 대기)
          // 주요업무: 팀장이 최종 승인 → APPROVED
          // 모든 목표 유형: 팀장 1차 승인 → LEAD_APPROVED → 임원 최종 승인 필요
          newStatus = 'LEAD_APPROVED';
          updateData = { status: 'LEAD_APPROVED', leadApprovedBy: userProfile.id, leadApprovedAt: new Date() };
          if (goal.goalType === 'TASK') {
            successMsg = hasHQInChain
              ? `과제업무 1차 승인. ${hqTitle} 2차 승인을 기다립니다.`
              : `과제업무 1차 승인. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
          } else {
            successMsg = hasHQInChain
              ? `주요업무 1차 승인. ${hqTitle} 2차 승인을 기다립니다.`
              : `주요업무 1차 승인. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
          }
        } else if (goal.status === 'COMPLETED' && !goal.completionLeadApprovedBy) {
          updateData = { completionLeadApprovedBy: userProfile.id, completionLeadApprovedAt: new Date() };
          successMsg = hasHQInChain ? `완료 1차 확인. ${hqTitle} 2차 확인 대기 중.` : `완료 1차 확인. ${execTitle} ${execStep} 확인 대기 중.`;
        } else if (goal.status === 'PENDING_ABANDON' && !goal.abandonLeadApprovedBy) {
          // 팀장 포기 1차 승인: 별도 필드 기록, 상태는 PENDING_ABANDON 유지
          updateData = { abandonLeadApprovedBy: userProfile.id, abandonLeadApprovedAt: new Date() };
          successMsg = `포기 1차 승인. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
        }
      } else if (iAmHQHead) {
        // 본부장 2차 승인: 상태 변경 없이 hqApprovedBy만 기록
        if (goal.status === 'LEAD_APPROVED' && !goal.hqApprovedBy) {
          updateData = { hqApprovedBy: userProfile.id, hqApprovedAt: new Date() };
          successMsg = `${hqTitle} 2차 승인 완료. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
        } else if (goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD') {
          // 팀장 신규 목표 — 본부장이 1차 승인 (LEAD_APPROVED + hqApprovedBy 동시 기록)
          newStatus = 'LEAD_APPROVED';
          updateData = {
            status: 'LEAD_APPROVED',
            hqApprovedBy: userProfile.id, hqApprovedAt: new Date(),
          };
          successMsg = `${hqTitle} 1차 승인 완료. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
        } else if (goal.status === 'COMPLETED' && ownerIsMemberLike && !!goal.completionLeadApprovedBy && !goal.completionHqApprovedBy) {
          // 팀원 목표: 팀장 1차 → 본부장 2차
          updateData = { completionHqApprovedBy: userProfile.id, completionHqApprovedAt: new Date() };
          successMsg = `완료 2차 확인. ${execTitle} ${execStep} 확인 대기 중.`;
        } else if (goal.status === 'COMPLETED' && ownerRole === 'TEAM_LEAD' && !goal.completionHqApprovedBy) {
          // 팀장 목표: 본부장이 1차 (팀장 본인 단계는 건너뜀)
          updateData = { completionHqApprovedBy: userProfile.id, completionHqApprovedAt: new Date() };
          successMsg = `완료 1차 확인. ${execTitle} ${execStep} 확인 대기 중.`;
        } else if (teamHasNoLead && ownerIsMemberLike && goal.status === 'PENDING_APPROVAL') {
          // 팀장 부재 — 본부장이 1차 승인 대행 (LEAD_APPROVED 로 진행)
          newStatus = 'LEAD_APPROVED';
          updateData = { status: 'LEAD_APPROVED', leadApprovedBy: userProfile.id, leadApprovedAt: new Date() };
          successMsg = `팀장 부재로 ${hqTitle}이 1차 승인을 대행했습니다. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
        } else if (teamHasNoLead && ownerIsMemberLike && goal.status === 'COMPLETED' && !goal.completionLeadApprovedBy && !goal.completionHqApprovedBy) {
          // 팀장 부재 — 본부장이 완료 1차 대행 (LeadApprovedBy 와 HqApprovedBy 동시 기록)
          updateData = {
            completionLeadApprovedBy: userProfile.id, completionLeadApprovedAt: new Date(),
            completionHqApprovedBy: userProfile.id, completionHqApprovedAt: new Date(),
          };
          successMsg = `팀장 부재로 ${hqTitle}이 완료 1차 확인을 대행했습니다. ${execTitle} ${execStep} 확인 대기 중.`;
        } else if (teamHasNoLead && ownerIsMemberLike && goal.status === 'PENDING_ABANDON' && !goal.abandonLeadApprovedBy) {
          // 팀장 부재 — 본부장이 포기 1차 대행
          updateData = { abandonLeadApprovedBy: userProfile.id, abandonLeadApprovedAt: new Date() };
          successMsg = `팀장 부재로 ${hqTitle}이 포기 1차 승인을 대행했습니다. ${execTitle}의 ${execStep} 승인을 기다립니다.`;
        }
      } else if (iAmExec) {
        // 상위조직(상위임원)이 있으면 임원(부문)은 '중간' 단계 — 상태는 유지하고 승인 플래그만 기록, 최종은 상위임원.
        const topTitle = approverTitle(topOrg?.leaderId, usersArr, '상위임원');
        if (goal.status === 'LEAD_APPROVED') {
          if (hasTopExec) {
            updateData = { approvedBy: userProfile.id, approvedAt: new Date() }; // 상태 LEAD_APPROVED 유지
            successMsg = `부문 승인 완료. ${topTitle}의 최종 승인을 기다립니다.`;
          } else {
            newStatus = 'APPROVED';
            updateData = { status: 'APPROVED', approvedBy: userProfile.id, approvedAt: new Date() };
            successMsg = '최종 승인 완료.';
          }
        } else if (goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD') {
          if (hasTopExec) {
            newStatus = 'LEAD_APPROVED';
            updateData = { status: 'LEAD_APPROVED', approvedBy: userProfile.id, approvedAt: new Date() };
            successMsg = `부문 승인 완료. ${topTitle}의 최종 승인을 기다립니다.`;
          } else {
            newStatus = 'APPROVED';
            updateData = { status: 'APPROVED', approvedBy: userProfile.id, approvedAt: new Date() };
            successMsg = '승인 완료.';
          }
        } else if (goal.status === 'COMPLETED') {
          updateData = { completionExecApprovedBy: userProfile.id, completionExecApprovedAt: new Date() };
          successMsg = hasTopExec ? `완료 부문 확인. ${topTitle} 최종 확인 대기 중.` : '완료 최종 확인.';
        } else if (goal.status === 'PENDING_ABANDON') {
          // 팀원 목표: 팀장 포기 1차 승인 후에만 임원 가능 / 팀장 목표: 바로
          const abandonReady = ownerRole === 'TEAM_LEAD' || (ownerIsMemberLike && !!goal.abandonLeadApprovedBy);
          if (abandonReady) {
            if (hasTopExec) {
              // 부문 임원 포기 승인 — 중간 단계. 상태 PENDING_ABANDON 유지, 상위임원이 최종 확정.
              updateData = { abandonExecApprovedBy: userProfile.id, abandonExecApprovedAt: new Date() };
              successMsg = `포기 부문 승인. ${topTitle}의 최종 승인을 기다립니다.`;
            } else {
              newStatus = 'ABANDONED';
              updateData = { status: 'ABANDONED', approvedBy: userProfile.id, approvedAt: new Date() };
              successMsg = '포기 최종 승인.';
            }
          }
        }
      } else if (iAmTopExec) {
        // 상위임원 — 부문 임원 승인 후 최종 확정
        if (goal.status === 'LEAD_APPROVED' && goal.approvedBy) {
          newStatus = 'APPROVED';
          updateData = { status: 'APPROVED', topApprovedBy: userProfile.id, topApprovedAt: new Date() };
          successMsg = '상위임원 최종 승인 완료.';
        } else if (goal.status === 'COMPLETED' && goal.completionExecApprovedBy && !goal.completionTopApprovedBy) {
          updateData = { completionTopApprovedBy: userProfile.id, completionTopApprovedAt: new Date() };
          successMsg = '완료 최종 확인.';
        } else if (goal.status === 'PENDING_ABANDON' && goal.abandonExecApprovedBy && !goal.abandonTopApprovedBy) {
          newStatus = 'ABANDONED';
          // approvedBy 도 함께 기록 — 다운스트림이 '포기 확정'을 (status===ABANDONED && approvedBy) 로 판별하므로 필수.
          updateData = { status: 'ABANDONED', approvedBy: userProfile.id, approvedAt: new Date(), topApprovedBy: userProfile.id, topApprovedAt: new Date(), abandonTopApprovedBy: userProfile.id, abandonTopApprovedAt: new Date() };
          successMsg = '포기 최종 승인.';
        }
      }

      if (Object.keys(updateData).length === 0) return;
      await updateGoal(id, updateData);

      // ── 수행자 변경 최종 확정 (deferred ownership) ──
      // pendingOwnerId 있으면: userId/organizationId/collaboratorIds 를 새 값으로 적용 + previousOwnerId 설정.
      // 구버전 reassignFromId 호환: 있으면 그쪽 데이터 사용.
      if (newStatus === 'APPROVED' && (goal.pendingOwnerId || goal.reassignFromId)) {
        try {
          const { doc: fsDoc, updateDoc: rawUpdate, serverTimestamp: sts, deleteField } = await import('firebase/firestore');
          let newOwnerId: string;
          let newOwnerOrgId: string;
          let newCollabs: string[];
          let prevOwnerIdForBadge: string;
          let prevOwnerNameForBadge: string;
          if (goal.pendingOwnerId) {
            // 신규(deferred) 방식 — userId 는 아직 기존 수행자. 이제 pending 으로 전환.
            newOwnerId = goal.pendingOwnerId;
            newOwnerOrgId = goal.pendingOwnerOrgId ?? goal.organizationId;
            newCollabs = goal.pendingCollaboratorIds ?? (goal.collaboratorIds ?? []);
            prevOwnerIdForBadge = goal.userId;
            prevOwnerNameForBadge = goalOwner.name;
          } else {
            // 구버전(즉시전환) 방식 — userId 가 이미 새 수행자. reassignFromId 가 기존.
            newOwnerId = goal.userId;
            newOwnerOrgId = goal.organizationId;
            newCollabs = goal.collaboratorIds ?? [];
            prevOwnerIdForBadge = goal.reassignFromId!;
            prevOwnerNameForBadge = goal.reassignFromName ?? '';
          }
          // 안전: 새 수행자가 공동수행자 목록에 중복으로 남지 않도록 제거(수행자 ≠ 공동수행자)
          newCollabs = (newCollabs ?? []).filter(uid => uid && uid !== newOwnerId);
          // relatedOrgIds 재계산 — 새 owner org + collab들의 org. usersMap 활용.
          const collabOrgIds = newCollabs
            .map(uid => usersMap[uid]?.organizationId)
            .filter((v): v is string => !!v);
          const newRelatedOrgIds = Array.from(new Set([newOwnerOrgId, ...collabOrgIds]));
          // 스왑 판별: 새 책임자(newOwnerId) 가 변경 전 collaborator 였고, 변경 후 collaborator 목록에 이전 책임자(prevOwnerIdForBadge) 가 포함 → 단순 역할 교체이므로 이관업무 분류 X.
          // 변경 전 collaboratorIds: pending 방식이면 goal.collaboratorIds (그대로), 구버전이면 modifySnapshot.collaboratorIds 가 있을 때만 정확.
          const prevCollabs: string[] = goal.pendingOwnerId
            ? (goal.collaboratorIds ?? [])
            : ((goal.modifySnapshot?.collaboratorIds as string[] | undefined) ?? []);
          const isSwap = prevCollabs.includes(newOwnerId) && newCollabs.includes(prevOwnerIdForBadge);
          await rawUpdate(fsDoc(db, COLLECTIONS.GOALS, id), {
            userId: newOwnerId,
            organizationId: newOwnerOrgId,
            collaboratorIds: newCollabs,
            relatedOrgIds: newRelatedOrgIds,
            // 이관 시 이전 수행자의 가중치 슬롯 제거(스왑이 아니고, 이전 수행자가 더 이상 참여자가 아닐 때)
            ...(!isSwap && prevOwnerIdForBadge && !newCollabs.includes(prevOwnerIdForBadge)
              ? { [`weights.${prevOwnerIdForBadge}`]: deleteField() }
              : {}),
            // 스왑이 아닌 진짜 이관일 때만 previousOwnerId/transferredAt 설정
            ...(isSwap ? {
              previousOwnerId: deleteField(),
              previousOwnerName: deleteField(),
              transferredAt: deleteField(),
            } : {
              previousOwnerId: prevOwnerIdForBadge,
              previousOwnerName: prevOwnerNameForBadge,
              transferredAt: sts(),
            }),
            pendingOwnerId: deleteField(),
            pendingOwnerName: deleteField(),
            pendingOwnerOrgId: deleteField(),
            pendingCollaboratorIds: deleteField(),
            reassignFromId: deleteField(),
            reassignFromName: deleteField(),
            reassignFromOrgId: deleteField(),
            modifyRequestedBy: deleteField(),
            modifySnapshot: deleteField(),
            updatedAt: sts(),
          });
          await addGoalHistory({
            goalId: id, changedBy: userProfile.id,
            changeType: 'OWNER_REASSIGNED',
            previousStatus: goal.status, newStatus: 'APPROVED',
            comment: isSwap
              ? `최종 승인으로 수행자/공동수행자 스왑 확정: ${prevOwnerNameForBadge} ↔ ${goal.pendingOwnerName ?? goalOwner.name}`
              : `최종 승인으로 수행자 변경 확정: ${prevOwnerNameForBadge} → ${goal.pendingOwnerName ?? goalOwner.name}`,
          });
          // 새 수행자에게 확정 알림
          try {
            await createNotification({
              userId: newOwnerId,
              goalId: id,
              goalTitle: goal.title,
              type: 'GOAL_APPROVED',
              message: `'${goal.title}' 핵심목표 수행자 변경이 최종 승인되어 귀하가 수행자로 확정되었습니다.`,
              read: false,
            });
          } catch { /* 알림 실패 무시 */ }
        } catch (err) {
          console.error('[이관] 최종 승인 시 수행자 변경 확정 실패:', err);
        }
      } else if (newStatus === 'APPROVED' && goal.modifyRequestedBy) {
        // 콘텐츠 수정요청만 — modifySnapshot/modifyRequestedBy 정리
        try {
          const { doc: fsDoc, updateDoc: rawUpdate, serverTimestamp: sts, deleteField } = await import('firebase/firestore');
          await rawUpdate(fsDoc(db, COLLECTIONS.GOALS, id), {
            modifyRequestedBy: deleteField(),
            modifySnapshot: deleteField(),
            updatedAt: sts(),
          });
        } catch (err) { console.error('[수정요청] 최종 승인 후 스냅샷 정리 실패:', err); }
      }

      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'APPROVED',
        previousStatus: goal.status, newStatus,
        comment: successMsg,
        ...(approveComment.trim() ? { submitComment: approveComment.trim() } : {}),
      });

      // ── 결재 체인 알림: 승인 후 다음 결재자에게 알림 발송 ──
      // approval-filters 의 buildApprovalChain + currentPendingStageIdx 를 사용해
      // 모든 케이스(신규/완료/포기 × 팀장/본부장 승인) 를 일관되게 처리한다.
      const isCompletionApproval =
        'completionLeadApprovedBy' in updateData ||
        'completionHqApprovedBy' in updateData ||
        'completionExecApprovedBy' in updateData ||
        'completionTopApprovedBy' in updateData;
      const isAbandonApproval = 'abandonLeadApprovedBy' in updateData
        || 'abandonExecApprovedBy' in updateData || 'abandonTopApprovedBy' in updateData;
      const chainAction = isCompletionApproval ? 'APPROVE_COMPLETION'
        : isAbandonApproval ? 'APPROVE_ABANDON'
        : 'APPROVE';
      // updateData 를 반영한 post-update 목표 객체 (status + 결재 필드 모두 반영)
      const updatedGoal: Goal = { ...goal, ...updateData, status: newStatus } as Goal;
      await notifyNextApprover({
        goal: updatedGoal,
        allOrgs, allUsers: Object.values(usersMap),
        fromUserId: userProfile.id, fromUserName: userProfile.name,
        action: chainAction,
      });

      // ── F7: 결재 체인 전원 broadcast ──
      // 어떤 단계 승인이든 수행자·공동수행자·팀장·본부장·임원 모두에게 동일 알림.
      // 다음 단계 결재자에게는 위 notifyNextApprover 에서 별도로 "확인 필요" 알림이 가고,
      // broadcast 는 "어떤 결정이 일어났는지" 를 모두에게 알리는 용도.
      const broadcastEvent: GoalBroadcastEvent | null =
        isCompletionApproval
          // 완료 최종 확정 시에만 broadcast — 상위조직 있으면 top 확인, 없으면 부문(exec) 확인
          ? (('completionTopApprovedBy' in updateData || ('completionExecApprovedBy' in updateData && !hasTopExec)) ? 'COMPLETION_APPROVED' : null)
          : isAbandonApproval || newStatus === 'ABANDONED'
            ? (newStatus === 'ABANDONED' ? 'ABANDON_APPROVED' : null)
            : newStatus === 'APPROVED'
              ? 'EXEC_APPROVED'
              // 1차·2차를 함께 승인한 경우(겸직)는 더 나아간 2차 승인으로 알린다
              : 'hqApprovedBy' in updateData
                ? 'HQ_APPROVED'
                : 'leadApprovedBy' in updateData
                  ? 'LEAD_APPROVED'
                  : null;
      if (broadcastEvent) {
        await notifyAllChainParties({
          goal: updatedGoal,
          allOrgs, allUsers: Object.values(usersMap),
          fromUserId: userProfile.id, fromUserName: userProfile.name,
          event: broadcastEvent,
        });
      }

      // ── 목표 소유자 알림: 임원/상위임원 최종 결정(승인·포기·완료확인) 시 ──
      // 상위조직이 있으면 부문 임원 승인은 '중간'이므로 최종 메시지를 보내지 않는다(최종은 상위임원 단계에서).
      if ((severalSeats || iAmExec || iAmTopExec) && goal.userId !== userProfile.id) {
        try {
          let ownerMsg = '';
          if (newStatus === 'APPROVED') {
            ownerMsg = `${userProfile.name}님이 '${goal.title}' 핵심목표를 최종 승인했습니다.`;
          } else if (newStatus === 'ABANDONED') {
            ownerMsg = `${userProfile.name}님이 '${goal.title}' 핵심목표 포기를 최종 승인했습니다.`;
          } else if ('completionTopApprovedBy' in updateData || ('completionExecApprovedBy' in updateData && !hasTopExec)) {
            ownerMsg = `${userProfile.name}님이 '${goal.title}' 핵심목표 완료를 최종 확인했습니다.`;
          }
          if (ownerMsg) {
            await createNotification({
              userId: goal.userId,
              goalId: id,
              goalTitle: goal.title,
              type: 'GOAL_APPROVED',
              message: ownerMsg,
              read: false,
            });
          }
        } catch (err) {
          console.error('[알림] 목표 소유자(임원 최종 결정) 알림 발송 실패:', err);
        }
      }

      setApproveComment('');
      setShowApproveInput(false);
      toast.success(successMsg);
      await load();
    } finally { setActionLoading(false); }
  }

  async function rejectGoal() {
    if (goal && isYearLocked(goal.cycleYear)) { toast.error(`${goal.cycleYear}년은 확정된 연도입니다. 반려 처리가 불가합니다.`); return; }
    if (!goal || !userProfile || !rejectComment.trim()) {
      toast.error('반려 사유를 입력해주세요.');
      return;
    }
    setActionLoading(true);
    try {
      // 수정요청(modifyRequestedBy) 반려: 원본은 이미 승인됐던 목표 → 수정만 거부하고 이전 승인 상태로 복귀.
      //   수행자 변경이면 reassignFromId 로 userId/organizationId 원복.
      const isModifyReject = !!goal.modifyRequestedBy && ['PENDING_APPROVAL', 'LEAD_APPROVED'].includes(goal.status);

      let newStatus: Goal['status'];
      if (isModifyReject) {
        newStatus = (goal.progress ?? 0) > 0 ? 'IN_PROGRESS' : 'APPROVED';
      } else if (goal.status === 'COMPLETED') {
        newStatus = 'IN_PROGRESS';
      } else if (goal.status === 'PENDING_ABANDON') {
        // 포기 요청 반려 — 이미 승인된 목표이므로 '반려'가 아니라 이전 진행 상태로 복귀
        newStatus = (goal.progress ?? 0) > 0 ? 'IN_PROGRESS' : 'APPROVED';
      } else {
        newStatus = 'REJECTED';
      }

      if (isModifyReject) {
        const { doc: fsDoc, updateDoc: rawUpdate, serverTimestamp: sts, Timestamp: FsTimestamp, deleteField } = await import('firebase/firestore');
        function toDate(v: any): Date | null {
          if (!v) return null;
          if (typeof v?.toDate === 'function') return v.toDate();
          if (v instanceof Date) return v;
          const d = new Date(v);
          return isNaN(d.getTime()) ? null : d;
        }
        const snap = goal.modifySnapshot;
        const snapDue = snap ? toDate(snap.dueDate) : null;
        // 구버전 호환: reassignFromId 있으면 userId/collabs 원복
        let legacyOwnerRestore: any = {};
        if (goal.reassignFromId) {
          legacyOwnerRestore.userId = goal.reassignFromId;
          legacyOwnerRestore.organizationId = goal.reassignFromOrgId ?? goal.organizationId;
          if (snap?.collaboratorIds) {
            legacyOwnerRestore.collaboratorIds = snap.collaboratorIds;
          } else {
            const currentCollabs = goal.collaboratorIds ?? [];
            legacyOwnerRestore.collaboratorIds = Array.from(new Set([
              goal.userId,
              ...currentCollabs.filter(id => id !== goal.reassignFromId && id !== goal.userId),
            ]));
          }
        }
        const restoreContent: any = {
          ...(snap?.title !== undefined ? { title: snap.title } : {}),
          ...(snap?.description !== undefined ? { description: snap.description } : {}),
          ...(snapDue ? { dueDate: FsTimestamp.fromDate(snapDue) } : {}),
          ...(typeof snap?.isConfidential === 'boolean' ? { isConfidential: snap.isConfidential } : {}),
        };
        await rawUpdate(fsDoc(db, COLLECTIONS.GOALS, id), {
          status: newStatus,
          ...restoreContent,
          ...modifyRestoreFields(snap),
          ...legacyOwnerRestore,
          modifyRequestedBy: deleteField(),
          modifySnapshot: deleteField(),
          pendingOwnerId: deleteField(),
          pendingOwnerName: deleteField(),
          pendingOwnerOrgId: deleteField(),
          pendingCollaboratorIds: deleteField(),
          reassignFromId: deleteField(),
          reassignFromName: deleteField(),
          reassignFromOrgId: deleteField(),
          updatedAt: sts(),
        });
      } else {
        await updateGoal(id, {
          status: newStatus,
          ...(newStatus === 'REJECTED' ? { rejectedReason: rejectComment, ...clearedApprovalFields() } : {}),
          // 완료·포기 요청 반려 — 해당 결재 기록을 비워 재요청이 처음부터 올라가게 한다.
          ...(goal.status === 'COMPLETED' ? clearedCompletionFields() : {}),
          ...(goal.status === 'PENDING_ABANDON' ? clearedAbandonFields() : {}),
        } as unknown as Partial<Goal>);
      }
      await addGoalHistory({
        goalId: id, changedBy: userProfile.id,
        changeType: 'REJECTED',
        previousStatus: goal.status, newStatus,
        comment: isModifyReject
          ? (goal.reassignFromId ? `수행자 변경 반려 (${goal.reassignFromName ?? '기존 수행자'}에게 원복)` : '수정 요청 반려')
          : goal.status === 'PENDING_ABANDON' ? '포기 요청 반려' : '반려',
        submitComment: rejectComment,
      });

      // ── F7: 반려 시 체인 전원 broadcast ──
      try {
        await notifyAllChainParties({
          goal: { ...goal, status: newStatus } as Goal,
          allOrgs, allUsers: Object.values(usersMap),
          fromUserId: userProfile.id, fromUserName: userProfile.name,
          event: 'REJECTED',
        });
      } catch (err) {
        console.error('[알림] 반려 broadcast 실패:', err);
      }

      setRejectComment('');
      setShowRejectInput(false);
      toast.success(goal.status === 'COMPLETED' ? '완료 요청을 반려했습니다.' : goal.status === 'PENDING_ABANDON' ? '포기 요청을 반려했습니다.' : '반려 처리했습니다.');
      await load();
    } finally { setActionLoading(false); }
  }

  if (loading || !goal || !userProfile) {
    return (
      <div className="flex flex-col h-full">
        <Header title="목표 상세" showBack />
        <div className="flex flex-1 items-center justify-center">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
        </div>
      </div>
    );
  }

  const isOwner = goal.userId === userProfile.id;
  // 공동 수행자 — F4: 진행률 입력 가능 + 코멘트 권한
  const isCollaborator = (goal.collaboratorIds ?? []).includes(userProfile.id);
  const isOwnerOrCollab = isOwner || isCollaborator;
  const ownerRole = goalOwner?.role;
  // goalOwner가 로드되었고 팀장/임원 역할이 아니면 팀원으로 취급 (role 미설정 포함)
  const ownerIsMemberLike = !!goalOwner &&
    ownerRole !== 'TEAM_LEAD' &&
    ownerRole !== 'EXECUTIVE' &&
    ownerRole !== 'CEO';

  // ── 조직 체인 기반 결재 역할 판단 ──────────────────────────
  function getOrgChain(orgId: string): Organization[] {
    const chain: Organization[] = [];
    let current = allOrgs.find(o => o.id === orgId);
    while (current) {
      chain.push(current);
      current = current.parentId ? allOrgs.find(o => o.id === current!.parentId) : undefined;
    }
    return chain;
  }

  const goalOrgChain = getOrgChain(goal.organizationId);
  const teamOrg = goalOrgChain.find(o => o.type === 'TEAM');
  const hqOrg   = goalOrgChain.find(o => o.type === 'HEADQUARTERS');
  const divOrg  = goalOrgChain.find(o => o.type === 'DIVISION');
  // 상위임원 단계 조직 — 부문(DIVISION) 위 상위조직(DIVISION). 현 조직엔 없음(재배치 후만).
  const topOrg  = topExecOrgOf(goalOrgChain);

  // ── 조직 체인 기반 역할 판단 (우선순위: 팀장 > 본부장 > 임원) ──
  // 팀장: teamOrg leaderId 일치 또는 leaderId 미설정 시 role+조직 fallback
  const iAmTeamLead = teamOrg?.leaderId === userProfile.id ||
    (!teamOrg?.leaderId && userProfile.role === 'TEAM_LEAD' && teamOrg?.id === userProfile.organizationId);

  // 본부장(중간 승인자): DIVISION이 있을 때만 의미 있음, 팀장인 경우 제외
  //   DIVISION 없는 HQ head(e.g. COMPANY→HQ→TEAM)는 최종 승인자(iAmExec)로 처리
  //   leaderId 미설정 시: 사용자가 본부 조직에 속한 TEAM_LEAD/EXECUTIVE role 이면 본부장으로 추론
  const iAmHQHead = !iAmTeamLead && !!divOrg && (
    hqOrg?.leaderId === userProfile.id ||
    (!hqOrg?.leaderId && userProfile.role === 'TEAM_LEAD' && hqOrg?.id === userProfile.organizationId) ||
    // EXECUTIVE role 본부장 — leaderId 미지정 + 본인 소속이 해당 본부
    (userProfile.role === 'EXECUTIVE' && hqOrg?.id === userProfile.organizationId)
  );

  // 본부장이 1차 승인 대행 가능한지 (팀장 leaderId 미설정 환경)
  const teamHasNoLead = !!teamOrg && !teamOrg.leaderId;

  // 최종 승인자: 팀장·본부장이 아닌 경우에만 (CEO는 승인 권한 없음)
  //   1) DIVISION leaderId 일치
  //   2) HQ leaderId 일치 + DIVISION 없음 (HQ가 최종 레벨인 구조)
  //   3) role 기반 fallback (EXECUTIVE만) — leaderId 미설정 환경
  // 상위임원(TOP_EXEC) — 부문 위 상위조직 리더 (부문 임원 본인과 다를 때만). 부문임원/EXEC 판정보다 우선.
  const iAmTopExec = !iAmTeamLead && !iAmHQHead && !!topOrg
    && topOrg.leaderId === userProfile.id && divOrg?.leaderId !== userProfile.id;

  const iAmExec = !iAmTeamLead && !iAmHQHead && !iAmTopExec && userProfile.role !== 'CEO' && (
    divOrg?.leaderId === userProfile.id ||
    (!divOrg && hqOrg?.leaderId === userProfile.id) ||
    // role 기반 인정은 결재선 안에서만 — 임원 단계 조직의 책임자가 미지정이거나(대행),
    // 본인이 그 조직 소속 임원(부부문장·부공장장)일 때. 다른 부문 임원은 승인·반려 불가.
    (userProfile.role === 'EXECUTIVE' && (
      !(divOrg ?? hqOrg)?.leaderId || (divOrg ?? hqOrg)?.id === userProfile.organizationId
    ))
  );

  // 실질적 HQ 중간 승인 단계: HQ와 DIVISION 모두 존재할 때만
  // 본부장 미지정(leaderId 없음) 본부는 결재 단계로 보지 않는다 — 팀장 다음 바로 부문 임원.
  const hasHQInChain = !!hqOrg && !!divOrg && !!hqOrg.leaderId;
  // 본부장 단계의 책임자가 수행자 본인(팀장 역할 본부장이 산하 팀에 둔 본인 목표 등).
  // 본인은 자기 목표를 확인할 수 없으므로, 완료 확인은 본부장 단계를 건너뛰고 임원이 바로 확인한다
  // — 대기 단계 계산(approval-filters currentPendingStageIdx)과 같은 기준.
  const hqHeadIsOwner = hasHQInChain && hqOrg?.leaderId === goal.userId;
  // 상위임원 단계 존재 — 임원 승인이 최종이 아니라 중간이 됨
  const hasTopExec = !!topOrg;
  const execStep = approvalStepName('EXEC', hasTopExec);   // 임원 단계 문구 — '최종', 상위임원이 있으면 '부문'

  // 결재선의 자리를 둘 이상 맡은 책임자(팀장 겸 본부장 · 본부장 겸 부문장 · 부문장 겸 상위임원 · 팀장이 빈 팀의 본부장) (2026-12-31)
  //  위의 iAm… 은 한 사람에게 자리 하나만 인정하므로, 이들은 목표의 결재 차례로 판정한다: 지금부터 이어진 내 단계를 한 번에 승인하고,
  //  사이에 다른 사람의 단계가 있으면 그 뒤에 다시 내 차례가 된다.
  const severalSeats = holdsSeveralSeats(goal.organizationId, allOrgs, userProfile.id);
  const myCombined = goalOwner && !goalLocked ? combineMyApproval(goal, allOrgs, ownerRole, userProfile) : null;

  const canEdit = isOwner && ['DRAFT', 'REJECTED'].includes(goal.status);
  const canDelete = isOwner && ['DRAFT', 'REJECTED'].includes(goal.status);
  const canRequestApproval = isOwner && ['DRAFT', 'REJECTED'].includes(goal.status);
  // 수정 요청 회수: modifyRequestedBy 있고 최종 승인 전.
  // 회수 권한: 현 owner (=A, deferred 방식이므로 항상 기존 수행자) 또는 요청자.
  // (구버전 reassignFromId 잔여 데이터도 호환을 위해 owner 권한으로 처리됨)
  const isModifyPending = !!goal.modifyRequestedBy && ['PENDING_APPROVAL', 'LEAD_APPROVED'].includes(goal.status);
  const canWithdrawModifyRequest = isModifyPending && (
    isOwner || goal.modifyRequestedBy === userProfile.id
  );
  // 일반 승인요청 회수(DRAFT 복귀)는 신규 상신일 때만 — 수정요청(modifyRequestedBy)이 아닐 때
  const canWithdraw = isOwner && goal.status === 'PENDING_APPROVAL' && !goal.modifyRequestedBy;
  // 완료 요청 회수: 결재가 한 단계라도 진행되기 전에만 가능.
  // 팀장 본인 목표는 Lead 단계 없이 HQ/임원 필드부터 기록되므로 세 단계 모두 검사해야
  // 임원 최종 승인 후 회수 버튼이 남는 문제가 없다.
  const canWithdrawCompletion = isOwner && goal.status === 'COMPLETED'
    && !goal.completionLeadApprovedBy && !goal.completionHqApprovedBy && !goal.completionExecApprovedBy;
  // 포기 요청 회수: 팀장 1차 승인(abandonLeadApprovedBy) 전에만 가능
  const canWithdrawAbandon = isOwner && goal.status === 'PENDING_ABANDON' && !goal.abandonLeadApprovedBy;
  const canRequestCompletion = isOwner && ['APPROVED', 'IN_PROGRESS'].includes(goal.status);
  const canRequestAbandon = isOwner && ['APPROVED', 'IN_PROGRESS'].includes(goal.status) && !showAbandonInput;
  const canRequestModify = isOwner && ['APPROVED', 'IN_PROGRESS'].includes(goal.status);
  const canUpdateProgress = isOwnerOrCollab && ['APPROVED', 'IN_PROGRESS'].includes(goal.status);
  // 진행 중 목표에 한해 조직 체인 상의 결재자(팀장·본부장·임원) 및 공동 수행자도 코멘트 작성 가능 (v0.75)
  const canComment = !goalLocked && (
    canUpdateProgress ||
    (['APPROVED', 'IN_PROGRESS', 'COMPLETED'].includes(goal.status) &&
      // 코멘트는 기존대로 임원 role 이면 가능(승인 권한과 별개) — 승인만 결재선으로 제한
      (iAmTeamLead || iAmHQHead || iAmExec || isCollaborator || (userProfile.role === 'EXECUTIVE' && !iAmTopExec))));

  // 팀장: PENDING_APPROVAL 목표 (팀원 것). 본인 목표는 자기가 승인 불가
  const canLeadApprove = iAmTeamLead && ownerIsMemberLike && !isOwner && (
    (goal.status === 'PENDING_APPROVAL') ||
    (goal.status === 'COMPLETED' && !goal.completionLeadApprovedBy) ||
    (goal.status === 'PENDING_ABANDON' && !goal.abandonLeadApprovedBy)  // 아직 포기 1차 미승인인 것만
  );

  // 본부장: LEAD_APPROVED 목표 중 hqApprovedBy 없는 것
  // 완료 확인: 팀원 목표는 팀장 1차 → 본부장 2차, 팀장 목표는 본부장 1차 (직접)
  // 신규 목표: 팀장 owner 의 PENDING_APPROVAL 본부장 1차 승인
  // 팀장 부재 시(teamHasNoLead): 본부장이 1차 승인·완료확인·포기 모두 대행
  const canHQApprove = iAmHQHead && !isOwner && (
    (goal.status === 'LEAD_APPROVED' && !goal.hqApprovedBy) ||
    (goal.status === 'COMPLETED' && ownerIsMemberLike && !!goal.completionLeadApprovedBy && !goal.completionHqApprovedBy) ||
    (goal.status === 'COMPLETED' && ownerRole === 'TEAM_LEAD' && !goal.completionHqApprovedBy) ||
    // 팀장의 신규 목표 1차 승인 (본부장 거쳐 임원에게)
    (goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD') ||
    // 팀장 부재 시 본부장이 팀원 목표 1차 대행
    (teamHasNoLead && ownerIsMemberLike && goal.status === 'PENDING_APPROVAL') ||
    (teamHasNoLead && ownerIsMemberLike && goal.status === 'COMPLETED' && !goal.completionLeadApprovedBy && !goal.completionHqApprovedBy) ||
    (teamHasNoLead && ownerIsMemberLike && goal.status === 'PENDING_ABANDON' && !goal.abandonLeadApprovedBy)
  );

  // 임원: 팀장 목표(PENDING_APPROVAL) 또는 최종 승인 대기(LEAD_APPROVED)
  // 신규/완료/포기 모두: 팀장 목표도 본부 있으면 본부장 확인 후 → 임원 최종
  // 단, owner가 본부 직속(HEADQUARTERS) = 본부장 본인 목표 → 본부 단계 건너뜀
  const ownerOrgForExec = allOrgs.find(o => o.id === goal.organizationId);
  const ownerOrgIsHQ = ownerOrgForExec?.type === 'HEADQUARTERS';
  const canExecApprove = iAmExec && !isOwner && (
    // 팀장 신규 목표: 본부 없거나 본부장 확인 후, 또는 본부장 본인 목표
    (goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD' && (!hasHQInChain || !!goal.hqApprovedBy || ownerOrgIsHQ)) ||
    // EXECUTIVE owner (본부장이 임원 role): 부문장이 직접 최종
    (goal.status === 'PENDING_APPROVAL' && ownerRole === 'EXECUTIVE') ||
    // 임원(부문) 단계 — 아직 부문 승인 전(approvedBy 없음)일 때만. 상위조직 있으면 이후 상위임원이 최종.
    (goal.status === 'LEAD_APPROVED' && !goal.approvedBy && (!hasHQInChain || !!goal.hqApprovedBy)) ||
    // 완료 확인: 본부장 단계가 있으면 본부장 확인 후. 단 그 본부장이 수행자 본인이면(hqHeadIsOwner) 임원이 바로 확인.
    (goal.status === 'COMPLETED' && ownerRole === 'TEAM_LEAD' && !goal.completionExecApprovedBy && (!hasHQInChain || !!goal.completionHqApprovedBy || ownerOrgIsHQ || hqHeadIsOwner)) ||
    (goal.status === 'COMPLETED' && ownerRole === 'EXECUTIVE' && !goal.completionExecApprovedBy) ||
    (goal.status === 'COMPLETED' && ownerIsMemberLike && !!goal.completionLeadApprovedBy && !goal.completionExecApprovedBy && (!hasHQInChain || !!goal.completionHqApprovedBy || hqHeadIsOwner)) ||
    (goal.status === 'PENDING_ABANDON' && ownerRole === 'TEAM_LEAD' && !goal.abandonExecApprovedBy) ||
    (goal.status === 'PENDING_ABANDON' && ownerRole === 'EXECUTIVE' && !goal.abandonExecApprovedBy) ||
    (goal.status === 'PENDING_ABANDON' && ownerIsMemberLike && !!goal.abandonLeadApprovedBy && !goal.abandonExecApprovedBy)
  );

  // 상위임원 — 부문 임원 승인 후 최종 단계 (재배치 후만 활성)
  const canTopApprove = iAmTopExec && !isOwner && (
    (goal.status === 'LEAD_APPROVED' && !!goal.approvedBy && !goal.topApprovedBy) ||
    (goal.status === 'COMPLETED' && !!goal.completionExecApprovedBy && !goal.completionTopApprovedBy) ||
    (goal.status === 'PENDING_ABANDON' && !!goal.abandonExecApprovedBy && !goal.abandonTopApprovedBy)
  );

  const canApprove = severalSeats ? !!myCombined
    : !goalLocked && (canLeadApprove || canHQApprove || canExecApprove || canTopApprove);

  // 완료 확인이 끝난 목표는 아래 단계에서 반려할 수 없다(2026-12-24).
  //  '완료 요청 중'과 '완료 확인 끝'이 같은 COMPLETED 상태라 확인 기록으로 구분한다(규칙 gNotFinalDone 과 동일).
  //  · 임원(또는 상위임원)이 확인한 뒤 → 팀장·본부장 반려 불가
  //  · 상위임원이 확인한 뒤 → 부문 임원 반려 불가 (상위임원 단계는 재배치 후에만 생긴다)
  //  임원 단계 조직(부문, 또는 부문 없는 본부)의 책임자는 화면에서 팀장·본부장으로 잡히더라도 그 조직의 최종 결재자이므로
  //  종전대로 둔다(규칙 gLeadsExecStage 와 동일).
  const completionExecDone = goal.status === 'COMPLETED' && (!!goal.completionExecApprovedBy || !!goal.completionTopApprovedBy);
  const completionTopDone = goal.status === 'COMPLETED' && !!goal.completionTopApprovedBy;
  const iLeadExecStageOrg = (divOrg ?? hqOrg)?.leaderId === userProfile.id;
  const lowerStageLocked = completionExecDone && !iLeadExecStageOrg;
  // 자리를 둘 이상 맡은 책임자는 본인 차례이면 반려할 수 있다
  const canReject = severalSeats ? !!myCombined : !goalLocked && ((iAmTeamLead && !lowerStageLocked && ['PENDING_APPROVAL', 'COMPLETED', 'PENDING_ABANDON'].includes(goal.status) && ownerIsMemberLike) ||
    (iAmHQHead && !lowerStageLocked && (
      ['LEAD_APPROVED', 'COMPLETED'].includes(goal.status) ||
      // 팀장 신규 목표(PENDING_APPROVAL) 도 본부장이 반려 가능
      (goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD') ||
      // 팀장 부재 — 본부장이 포기 1차 대행이므로 반려도 가능
      (teamHasNoLead && ownerIsMemberLike && goal.status === 'PENDING_ABANDON')
    )) ||
    (iAmExec && !completionTopDone && ['LEAD_APPROVED', 'PENDING_APPROVAL', 'COMPLETED', 'PENDING_ABANDON'].includes(goal.status)) ||
    (iAmTopExec && ['LEAD_APPROVED', 'COMPLETED', 'PENDING_ABANDON'].includes(goal.status)));

  function getApproveLabel() {
    if (myCombined) return myCombined.label;
    if (iAmTopExec) {
      if (goal!.status === 'COMPLETED') return '완료 최종 확인';
      if (goal!.status === 'PENDING_ABANDON') return '포기 최종 승인';
      return '최종 승인';
    }
    if (iAmTeamLead) {
      if (goal!.status === 'PENDING_APPROVAL') return '1차 승인';
      if (goal!.status === 'COMPLETED') return '완료 1차 확인';
      if (goal!.status === 'PENDING_ABANDON') return '포기 1차 승인';
    }
    if (iAmHQHead) {
      // 본인 직책(position) 우선, 없으면 "본부"
      const myTitle = userProfile?.position || '본부';
      if (goal!.status === 'LEAD_APPROVED') return `2차 승인 (${myTitle})`;
      if (goal!.status === 'COMPLETED') return '완료 2차 확인';
    }
    if (iAmExec) {
      const myTitle = userProfile?.position || '임원';
      if (goal!.status === 'LEAD_APPROVED') return `${execStep} 승인 (${myTitle})`;
      if (goal!.status === 'COMPLETED') return `완료 ${execStep} 확인 (${myTitle})`;
      if (goal!.status === 'PENDING_ABANDON') return `포기 ${execStep} 승인 (${myTitle})`;
      return `승인 (${myTitle})`;
    }
    if (iAmTeamLead) {
      // 팀장 라벨도 본인 직책 표시 가능
      const myTitle = userProfile?.position || '팀장';
      if (goal!.status === 'PENDING_APPROVAL') return `1차 승인 (${myTitle})`;
      if (goal!.status === 'COMPLETED') return `완료 1차 확인 (${myTitle})`;
      if (goal!.status === 'PENDING_ABANDON') return `포기 1차 승인 (${myTitle})`;
    }
    return '승인';
  }

  // 임원 단계부터 남은 확인 — 상위임원이 있으면 임원(부문) 확인 다음에 상위임원의 최종 확인이 남는다.
  //  확정된 연도는 뺀다 — 그 뒤 조직 개편으로 상위 부문이 생기면 이미 확인이 끝난 지난 해 목표까지 대기로 보인다.
  const execCompletionWait = !goal.completionExecApprovedBy ? `임원 ${execStep} 확인 대기`
    : hasTopExec && !goal.completionTopApprovedBy && !goalLocked ? '상위임원 최종 확인 대기' : null;
  const completionStep = goal.status === 'COMPLETED'
    ? (
        // 팀원 목표: 팀장 1차 → (본부장 2차) → 임원 최종
        ownerIsMemberLike
          ? (!goal.completionLeadApprovedBy
              ? '팀장 1차 확인 대기'
              : hasHQInChain && !hqHeadIsOwner && !goal.completionHqApprovedBy
                ? '본부장 2차 확인 대기'
                : execCompletionWait)
          // 팀장 목표: (본부장 1차) → 임원 최종. 본부장 본인 목표(hqHeadIsOwner)는 본부장 단계 없이 임원 최종.
          : ownerRole === 'TEAM_LEAD'
            ? (hasHQInChain && !hqHeadIsOwner && !goal.completionHqApprovedBy
                ? '본부장 1차 확인 대기'
                : execCompletionWait)
            : null
      )
    : null;

  const goalTypeBadge = getGoalTypeBadge(goal, userProfile?.id);

  return (
    <>
    <div className="flex flex-col h-full">
      <Header title="목표 상세" showBack />
      <div className="flex-1 overflow-y-auto p-6">
        <div className="mx-auto max-w-3xl space-y-6">

          <button
            onClick={() => router.back()}
            className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700"
          >
            <ArrowLeft className="h-4 w-4" /> 목록으로
          </button>


          <div className="rounded-xl border bg-white p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap min-w-0">
                {goalTypeBadge && (
                  <span className={`shrink-0 text-xs font-medium rounded-full px-2.5 py-0.5 ${goalTypeBadge.cls}`}>
                    {goalTypeBadge.label}
                  </span>
                )}
                <h2 className="text-xl font-bold text-gray-900">{goal.title}</h2>
                {goal.requestPromotion && (
                  <span className="shrink-0 text-xs font-medium rounded-full px-2.5 py-0.5 bg-amber-50 text-amber-700">
                    과제 반영 요청 중
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <GoalStatusBadge goal={goal} awaitingTop={!goalLocked && awaitsTopCompletion(goal, allOrgs)} />
                {completionStep && (
                  <span className="text-xs text-purple-600 bg-purple-50 rounded-full px-2.5 py-0.5">
                    {completionStep}
                  </span>
                )}
              </div>
            </div>

            <p className="text-gray-600 whitespace-pre-wrap">{goal.description}</p>

            {(goal.kpis?.length ?? 0) > 0 && (
              <div className="rounded-lg border border-indigo-100 bg-indigo-50/30 px-4 py-3">
                <p className="text-xs font-semibold text-indigo-600 mb-1.5">성과지표 (KPI)</p>
                <ul className="space-y-1">
                  {goal.kpis!.map((k, i) => (
                    <li key={i} className="flex gap-2 text-sm text-gray-700">
                      <span className="text-indigo-400 shrink-0">{i + 1}.</span>
                      <span>{k}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-5 text-sm text-gray-500 border-t pt-4">
              {goal.approvedAt && (
                <span className="flex items-center gap-1.5">
                  <Calendar className="h-4 w-4" />
                  업무 시작일: {format(goal.approvedAt, 'yyyy년 MM월 dd일', { locale: ko })}
                </span>
              )}
              <span className="flex items-center gap-1.5">
                <Calendar className="h-4 w-4" />
                추진기한: {format(goal.dueDate, 'yyyy년 MM월 dd일', { locale: ko })}
              </span>
              {goal.goalType === 'TASK' && (
                <span className="flex items-center gap-1.5">
                  <Weight className="h-4 w-4" />
                  가중치: {goal.weight}%
                </span>
              )}
              {goal.goalType === 'GENERAL' && goal.generalType === 'OTHER' && goal.importance && (
                <span className="flex items-center gap-1.5">
                  중요도: {IMPORTANCE_LABEL[goal.importance] ?? goal.importance}
                </span>
              )}
              {goal.taskCategory === 'TEAM_LINKED' && (
                <span className="flex items-center gap-1.5 text-blue-600">
                  연동 목표
                </span>
              )}
            </div>

            {/* 공동 수행자 — 임원 승인 후 collaborator 들도 본인 목표로 보임 + 코멘트 가능 */}
            {(goal.collaboratorIds?.length ?? 0) > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-sm text-gray-500 border-t pt-3">
                <span className="text-xs font-semibold text-gray-500">공동 수행자</span>
                <div className="flex flex-wrap gap-1.5">
                  {(goal.collaboratorIds ?? []).map(id => {
                    const u = usersMap[id];
                    if (!u) return null;
                    const orgName = allOrgs.find(o => o.id === u.organizationId)?.name;
                    return (
                      <span key={id} className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-xs text-blue-700">
                        <MemberInfoModal userId={u.id} userName={u.name} targetRole={u.role} />
                        {orgName && <span className="text-blue-400">· {orgName}</span>}
                        {u.position && <span className="text-blue-400">· {u.position}</span>}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}

            {goal.status === 'REJECTED' && goal.rejectedReason && (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700">
                <strong>반려 사유:</strong> {goal.rejectedReason}
              </div>
            )}

            <div className="space-y-2">
              <div className="flex justify-between text-sm">
                <span className="text-gray-500">진행률</span>
                <span className="font-semibold text-gray-900">{goal.progress}%</span>
              </div>
              <Progress value={goal.progress} className="h-2" />
            </div>

            {!goalLocked && (canEdit || canDelete || canRequestApproval || canWithdraw || canWithdrawModifyRequest || canWithdrawCompletion || canWithdrawAbandon || canRequestCompletion || canRequestAbandon || canRequestModify) && (
              <div className="space-y-3 pt-2 border-t">
                <div className="flex gap-2 flex-wrap">
                  {canEdit && (
                    <Button
                      onClick={() => setShowEditForm(true)} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5"
                    >
                      <Pencil className="h-4 w-4" /> 수정
                    </Button>
                  )}
                  {canRequestModify && (
                    <Button
                      onClick={() => setShowEditForm(true)} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5"
                    >
                      <Pencil className="h-4 w-4" /> 수정 요청
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      onClick={handleDelete} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5 text-red-600 border-red-300 hover:bg-red-50"
                    >
                      <Trash2 className="h-4 w-4" /> 삭제
                    </Button>
                  )}
                  {canRequestApproval && (
                    <Button
                      onClick={() => setShowApprovalRequestInput(v => !v)}
                      disabled={actionLoading} size="sm" className="gap-1.5"
                    >
                      {goal.status === 'REJECTED'
                        ? <><RefreshCw className="h-4 w-4" /> 재 승인요청</>
                        : <><Send className="h-4 w-4" /> 승인 요청</>
                      }
                    </Button>
                  )}
                  {canWithdraw && (
                    <Button
                      onClick={withdrawApproval} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50"
                    >
                      <XCircle className="h-4 w-4" /> 승인 요청 회수
                    </Button>
                  )}
                  {canWithdrawModifyRequest && (
                    <Button
                      onClick={withdrawModifyRequest} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50"
                    >
                      <XCircle className="h-4 w-4" />
                      {goal.reassignFromId ? '수행자 변경 요청 회수' : '수정 요청 회수'}
                    </Button>
                  )}
                  {canWithdrawCompletion && (
                    <Button
                      onClick={withdrawCompletion} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50"
                    >
                      <XCircle className="h-4 w-4" /> 완료 요청 회수
                    </Button>
                  )}
                  {canWithdrawAbandon && (
                    <Button
                      onClick={withdrawAbandon} disabled={actionLoading} size="sm" variant="outline"
                      className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50"
                    >
                      <XCircle className="h-4 w-4" /> 포기 요청 회수
                    </Button>
                  )}
                  {canRequestCompletion && (
                    <Button
                      onClick={requestCompletion} disabled={actionLoading} size="sm"
                      className="gap-1.5 bg-purple-600 hover:bg-purple-700"
                    >
                      <Flag className="h-4 w-4" /> 완료 요청
                    </Button>
                  )}
                  {canRequestAbandon && (
                    <Button
                      onClick={() => setShowAbandonInput(v => !v)}
                      disabled={actionLoading} variant="outline" size="sm"
                      className="gap-1.5 text-orange-600 border-orange-300 hover:bg-orange-50"
                    >
                      <XCircle className="h-4 w-4" /> 포기 요청
                    </Button>
                  )}
                </div>

                {/* 승인요청 의견 입력 */}
                {showApprovalRequestInput && (
                  <div className="space-y-2 rounded-lg bg-gray-50 p-3">
                    <p className="text-xs font-medium text-gray-600">승인 요청 의견 <span className="text-gray-400">(선택)</span></p>
                    <Textarea
                      placeholder="승인 요청 시 전달할 의견을 입력하세요 (Shift+Enter 제출)"
                      value={approvalRequestComment}
                      onChange={e => setApprovalRequestComment(e.target.value)}
                      onKeyDown={shiftEnterSubmit(requestApproval, !actionLoading)}
                      rows={2}
                    />
                    <div className="flex gap-2">
                      <Button onClick={requestApproval} disabled={actionLoading} size="sm" className="gap-1.5">
                        <Send className="h-4 w-4" /> 요청 확정
                      </Button>
                      <Button onClick={() => { setShowApprovalRequestInput(false); setApprovalRequestComment(''); }} variant="outline" size="sm">취소</Button>
                    </div>
                  </div>
                )}

                {/* 포기요청 의견 입력 */}
                {showAbandonInput && (
                  <div className="space-y-2 rounded-lg bg-orange-50 border border-orange-200 p-3">
                    <p className="text-xs font-medium text-orange-700">포기 요청 의견 <span className="text-orange-400">(선택)</span></p>
                    <Textarea
                      placeholder="포기 요청 사유를 입력하세요 (Shift+Enter 제출)"
                      value={abandonComment}
                      onChange={e => setAbandonComment(e.target.value)}
                      onKeyDown={shiftEnterSubmit(requestAbandon, !actionLoading)}
                      rows={2}
                    />
                    <div className="flex gap-2">
                      <Button onClick={requestAbandon} disabled={actionLoading} size="sm"
                        className="gap-1.5 bg-orange-500 hover:bg-orange-600">
                        <XCircle className="h-4 w-4" /> 포기 요청 확정
                      </Button>
                      <Button onClick={() => { setShowAbandonInput(false); setAbandonComment(''); }} variant="outline" size="sm">취소</Button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {canApprove && (
              <div className="space-y-3 pt-2 border-t">
                {/* 승인 단계 레이블 */}
                <div className="flex items-center gap-2 flex-wrap">
                  {myCombined ? (
                    <>
                      <span className="text-xs text-indigo-600 bg-indigo-50 rounded px-2 py-1">{myCombined.label} 단계</span>
                      {myCombined.stages.length > 1 && (
                        <span className="text-xs text-gray-500">이어진 단계를 모두 맡고 있어 한 번에 함께 처리됩니다.</span>
                      )}
                    </>
                  ) : (
                    <>
                      {iAmTeamLead && goal.status === 'PENDING_APPROVAL' && (
                        <span className="text-xs text-indigo-600 bg-indigo-50 rounded px-2 py-1">1차 승인 단계</span>
                      )}
                      {iAmHQHead && goal.status === 'LEAD_APPROVED' && (
                        <span className="text-xs text-purple-600 bg-purple-50 rounded px-2 py-1">2차 승인 단계</span>
                      )}
                      {iAmExec && goal.status === 'LEAD_APPROVED' && (
                        <span className="text-xs text-blue-600 bg-blue-50 rounded px-2 py-1">{execStep} 승인 단계</span>
                      )}
                      {iAmExec && goal.status === 'PENDING_APPROVAL' && ownerRole === 'TEAM_LEAD' && (
                        <span className="text-xs text-blue-600 bg-blue-50 rounded px-2 py-1">팀장 목표 승인</span>
                      )}
                    </>
                  )}
                </div>

                {/* 승인 의견 입력 (E1) */}
                {showApproveInput ? (
                  <div className="space-y-2 rounded-lg bg-green-50 border border-green-200 p-3">
                    <p className="text-xs font-medium text-green-700">
                      승인 의견 <span className="text-green-500">(선택)</span>
                    </p>
                    <Textarea
                      placeholder="승인 의견을 입력하세요 (Shift+Enter 제출)"
                      value={approveComment}
                      onChange={e => setApproveComment(e.target.value)}
                      onKeyDown={shiftEnterSubmit(approveGoal, !actionLoading)}
                      rows={2}
                    />
                    <div className="flex gap-2">
                      <Button
                        onClick={approveGoal} disabled={actionLoading} size="sm"
                        className="gap-1.5 bg-green-600 hover:bg-green-700"
                      >
                        <CheckCircle2 className="h-4 w-4" /> {getApproveLabel()} 확정
                      </Button>
                      <Button onClick={() => { setShowApproveInput(false); setApproveComment(''); }} variant="outline" size="sm">취소</Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Button
                      onClick={() => setShowApproveInput(true)} disabled={actionLoading} size="sm"
                      className="gap-1.5 bg-green-600 hover:bg-green-700"
                    >
                      <CheckCircle2 className="h-4 w-4" />
                      {getApproveLabel()}
                    </Button>
                    {canReject && (
                      <Button
                        onClick={() => setShowRejectInput(v => !v)} disabled={actionLoading}
                        variant="outline" size="sm"
                        className="gap-1.5 text-red-600 border-red-300 hover:bg-red-50"
                      >
                        <XCircle className="h-4 w-4" /> 반려
                      </Button>
                    )}
                  </div>
                )}

                {/* 반려 의견 입력 (E2) */}
                {showRejectInput && (
                  <div className="space-y-2 rounded-lg bg-red-50 border border-red-200 p-3">
                    <p className="text-xs font-medium text-red-700">
                      {myCombined ? `${myCombined.steps} 반려 의견`
                        : iAmTeamLead ? '1차 반려 의견' : iAmHQHead ? '2차 반려 의견' : '최종 반려 의견'}
                      <span className="text-red-400 ml-1">(필수)</span>
                    </p>
                    <Textarea
                      placeholder="반려 사유를 입력하세요 (Shift+Enter 제출)"
                      value={rejectComment}
                      onChange={e => setRejectComment(e.target.value)}
                      onKeyDown={shiftEnterSubmit(rejectGoal, !actionLoading && !!rejectComment.trim())}
                      rows={3}
                    />
                    <div className="flex gap-2">
                      <Button onClick={rejectGoal} disabled={actionLoading} size="sm" variant="destructive">
                        반려 확정
                      </Button>
                      <Button onClick={() => { setShowRejectInput(false); setRejectComment(''); }} variant="outline" size="sm">취소</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'progress' | 'history')}>
            <TabsList>
              <TabsTrigger value="progress">진행상황 ({updates.length})</TabsTrigger>
              <TabsTrigger value="history" className="relative gap-1.5">
                변경 이력 ({histories.length})
                {histories.some(h => h.fieldChanges) && (
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full bg-red-500"
                    title="변경 항목이 포함된 이력이 있습니다"
                  />
                )}
              </TabsTrigger>
            </TabsList>

            <TabsContent value="progress" className="mt-4 space-y-4">
              {canComment && (
                <div className="rounded-xl border bg-white p-5 space-y-4">
                  <h4 className="font-medium text-gray-900">
                    {canUpdateProgress ? '진행상황 업데이트' : '코멘트 작성'}
                  </h4>
                  {canUpdateProgress && (
                    <div className="space-y-1.5">
                      <Label>진행률: {newProgress}%</Label>
                      <input
                        type="range" min={0} max={100} step={5}
                        value={newProgress}
                        onChange={e => setNewProgress(Number(e.target.value))}
                        className="w-full"
                      />
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label>코멘트 *</Label>
                    <Textarea
                      placeholder={canUpdateProgress
                        ? "진행 내용을 기록하세요 (Shift+Enter 제출)"
                        : "조직 체인 상의 결재자로서 코멘트를 작성하세요 (Shift+Enter 제출)"}
                      value={progressComment}
                      onChange={e => setProgressComment(e.target.value)}
                      onKeyDown={shiftEnterSubmit(submitProgress, !actionLoading && !!progressComment.trim())}
                      rows={3}
                    />
                  </div>
                  <Button onClick={submitProgress} disabled={actionLoading || !progressComment.trim()} size="sm">
                    {canUpdateProgress ? '업데이트' : '코멘트 등록'}
                  </Button>
                </div>
              )}
              {updates.length === 0 ? (
                <p className="text-center text-sm text-gray-400 py-8">진행상황 기록이 없습니다.</p>
              ) : (
                <div className="space-y-3">
                  {updates.map(u => {
                    const author = usersMap[u.userId];
                    const isOwnerUpdate = u.userId === goal.userId;
                    return (
                      <div key={u.id} className="rounded-xl border bg-white p-4 space-y-2">
                        <div className="flex items-center justify-between text-xs">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-gray-700">
                              {author ? <MemberInfoModal userId={author.id} userName={author.name} targetRole={author.role} /> : '알 수 없음'}
                            </span>
                            {!isOwnerUpdate && (
                              <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-600">코멘트</span>
                            )}
                            {u.weekNumber && (
                              <span className="rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-medium text-green-600">
                                주간보고 {u.weekNumber}주차
                              </span>
                            )}
                            <span className="text-gray-400">
                              {format(u.createdAt, 'yyyy.MM.dd HH:mm', { locale: ko })}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            {isOwnerUpdate && (
                              <span className="font-medium text-blue-600">{u.progress}%</span>
                            )}
                            {canEditUpdate(u) && editingUpdateId !== u.id && (
                              <>
                                <button onClick={() => startEditUpdate(u)} className="p-1 text-gray-400 hover:text-blue-600" title="수정 (작성 1주일 이내)">
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
                                <button onClick={() => removeUpdate(u)} className="p-1 text-gray-400 hover:text-red-500" title="삭제 (작성 1주일 이내)">
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        {editingUpdateId === u.id ? (
                          <div className="space-y-2">
                            <textarea
                              value={editUpdateText}
                              onChange={e => setEditUpdateText(e.target.value)}
                              rows={2}
                              className="w-full resize-none rounded-lg border border-gray-200 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                            />
                            <div className="flex justify-end gap-2">
                              <Button size="sm" variant="ghost" onClick={() => setEditingUpdateId(null)} disabled={actionLoading}>취소</Button>
                              <Button size="sm" onClick={() => saveEditedUpdate(u)} disabled={actionLoading || !editUpdateText.trim()}>저장</Button>
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm text-gray-700 whitespace-pre-wrap">{u.comment}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </TabsContent>

            <TabsContent value="history" className="mt-4">
              {histories.length === 0 ? (
                <p className="text-center text-sm text-gray-400 py-8">변경 이력이 없습니다.</p>
              ) : (
                <div className="relative pl-5">
                  <div className="absolute left-2 top-0 bottom-0 w-px bg-gray-200" />
                  {histories.map(h => {
                    const changer = usersMap[h.changedBy];
                    return (
                      <div key={h.id} className="relative mb-4 pl-4">
                        <div className="absolute -left-0.5 top-1.5 h-2 w-2 rounded-full bg-blue-400" />
                        <div className="rounded-xl border bg-white p-3">
                          <div className="flex items-center justify-between text-xs mb-1">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-gray-700">
                                {changer ? <MemberInfoModal userId={changer.id} userName={changer.name} targetRole={changer.role} /> : '시스템'}
                              </span>
                              <span className="text-gray-400">{format(h.createdAt, 'yyyy.MM.dd HH:mm', { locale: ko })}</span>
                            </div>
                            {h.newStatus && <GoalStatusBadge status={h.newStatus} />}
                          </div>
                          {h.comment && <p className="text-sm text-gray-700 whitespace-pre-wrap">{h.comment}</p>}

                          {/* 상신 의견 (사용자가 적은 의견) */}
                          {h.submitComment && (
                            <div className="mt-2 rounded-md border border-blue-200 bg-blue-50/50 px-3 py-2">
                              <div className="text-[11px] font-semibold text-blue-700 mb-0.5">상신 의견</div>
                              <p className="text-sm text-gray-800 whitespace-pre-wrap">{h.submitComment}</p>
                            </div>
                          )}

                          {/* 변경 항목 diff */}
                          {h.fieldChanges && <FieldChangesView changes={h.fieldChanges} usersMap={usersMap} />}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>

    {/* 수정 폼 모달 — showEditForm일 때만 마운트하고 open={true} 고정
        (false→true 전환 방식 대신 조건부 마운트로 Dialog가 반드시 열림) */}
    {showEditForm && goal.goalType !== 'GENERAL' && (
      <TaskGoalForm
        open={true}
        onClose={() => setShowEditForm(false)}
        onSave={() => { setShowEditForm(false); load(); }}
        editGoal={goal}
      />
    )}
    {showEditForm && goal.goalType === 'GENERAL' && (
      <GeneralGoalForm
        open={true}
        onClose={() => setShowEditForm(false)}
        onSave={() => { setShowEditForm(false); load(); }}
        editGoal={goal}
      />
    )}
    </>
  );
}
