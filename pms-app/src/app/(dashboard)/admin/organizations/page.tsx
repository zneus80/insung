'use client';

import React, { useEffect, useRef, useState } from 'react';
import { getActiveOrganizations, createOrganization, updateOrganization, deleteOrganization, getAllUsers, countOrgReferences, abandonGoalsForOrg, createAuditLog } from '@/lib/firestore';
import { anySimpleEvalOrg, canFlagSimpleEval, simpleEvalRoot, simpleEvalSectionWeights, SIMPLE_EVAL_DEFAULT_WEIGHTS } from '@/lib/simple-eval';
import { getSimpleEvalLockInfo } from '@/lib/simple-eval-client';
import { isCeoWriter } from '@/lib/ceo-viewer';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import Header from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import AuthGuard from '@/components/layout/AuthGuard';
import { Plus, Pencil, Trash2, Users, ChevronDown, ChevronUp, Lock } from 'lucide-react';
import { toast } from 'sonner';
import MemberInfoModal from '@/components/members/MemberInfoModal';
import type { Organization, User } from '@/types';

type OrgType = Organization['type'];

const TYPE_LABEL: Record<OrgType, string> = {
  COMPANY:      '회사',
  DIVISION:     '부문/공장',
  HEADQUARTERS: '본부',
  TEAM:         '팀',
};
const TYPE_COLOR: Record<OrgType, string> = {
  COMPANY:      'bg-blue-100 text-blue-700',
  DIVISION:     'bg-purple-100 text-purple-700',
  HEADQUARTERS: 'bg-indigo-100 text-indigo-700',
  TEAM:         'bg-green-100 text-green-700',
};

const EMPTY_FORM = {
  name: '',
  type: 'TEAM' as OrgType,
  parentId: null as string | null,
  leaderId: null as string | null,
  displayOrder: '' as string, // 입력 편의를 위해 string 으로 다루다 저장 시 number 변환
  isEvalUnit: false,          // 조직평가 단위 (본부를 부문처럼 평가)
  isSimpleEval: false,        // 간편평가 지정 (본부·팀) — lib/simple-eval.ts
  simpleTask: SIMPLE_EVAL_DEFAULT_WEIGHTS.task, // 간편평가 과제평가 가중치(%) — 일반업무는 100 에서 뺀 값
};

/** 간편평가 설정을 바꿔도 되는지 — 올해 승인 요청·확정된 업무목표계획서가 있으면 잠근다 */
type SimpleLock =
  | { state: 'ok' | 'checking' | 'error' }
  | { state: 'locked'; year: number; submitted: number };

// ── 트리 빌더 ────────────────────────────────────
interface OrgTreeNode {
  org: Organization;
  depth: number;
  prefix: string;   // 시각적 들여쓰기 접두사 (e.g. "│  ├─ ")
}

function buildOrgTree(orgs: Organization[]): OrgTreeNode[] {
  const childrenMap = new Map<string | null, Organization[]>();
  for (const org of orgs) {
    const pid = org.parentId ?? null;
    if (!childrenMap.has(pid)) childrenMap.set(pid, []);
    childrenMap.get(pid)!.push(org);
  }
  // 각 부모 단위의 자식들을 정렬:
  //  displayOrder 가 있는 항목 우선 (오름차순), 없는 항목은 그 뒤에 이름순
  childrenMap.forEach(arr => {
    arr.sort((a, b) => {
      const ao = a.displayOrder;
      const bo = b.displayOrder;
      const aHas = typeof ao === 'number' && !Number.isNaN(ao);
      const bHas = typeof bo === 'number' && !Number.isNaN(bo);
      if (aHas && bHas) {
        if (ao !== bo) return (ao as number) - (bo as number);
        return a.name.localeCompare(b.name, 'ko');
      }
      if (aHas) return -1;
      if (bHas) return 1;
      return a.name.localeCompare(b.name, 'ko');
    });
  });

  const result: OrgTreeNode[] = [];

  function traverse(parentId: string | null, depth: number, parentPrefix: string) {
    const children = childrenMap.get(parentId) ?? [];
    children.forEach((org, idx) => {
      const isLast = idx === children.length - 1;
      const connector = depth === 0 ? '' : (isLast ? '└─ ' : '├─ ');
      result.push({ org, depth, prefix: parentPrefix + connector });
      const nextPrefix = depth === 0 ? '' : parentPrefix + (isLast ? '   ' : '│  ');
      traverse(org.id, depth + 1, nextPrefix);
    });
  }

  traverse(null, 0, '');
  return result;
}

export default function OrganizationsPage() {
  return (
    <AuthGuard allowedRoles={['CEO']} requireHrAdmin denyCeoViewer>
      <OrganizationsContent />
    </AuthGuard>
  );
}

function OrganizationsContent() {
  const { userProfile } = useAuth();
  const { activeYear, activeYearLocked } = useActiveYear();
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [showDialog, setShowDialog] = useState(false);
  const [editing, setEditing] = useState<Organization | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Organization | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [leaderSearch, setLeaderSearch] = useState('');
  const [parentSearch, setParentSearch] = useState('');
  const [expandedOrgs, setExpandedOrgs] = useState<Record<string, boolean>>({});
  const [simpleLock, setSimpleLock] = useState<SimpleLock>({ state: 'ok' });
  const simpleLockReq = useRef(0); // 늦게 도착한 이전 조직의 응답을 버리기 위한 번호

  async function load() {
    try {
      const [o, u] = await Promise.all([getActiveOrganizations(), getAllUsers()]);
      setOrgs(o);
      setUsers(u);
    } catch (e: any) {
      console.error('조직/사용자 로드 실패:', e);
      toast.error(`데이터 로드 실패: ${e?.code ?? e?.message ?? '알 수 없는 오류'}`);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  function openNew() {
    setEditing(null);
    setForm(EMPTY_FORM);
    simpleLockReq.current += 1;
    setSimpleLock({ state: 'ok' });
    setLeaderSearch('');
    setParentSearch('');
    setShowDialog(true);
  }

  function openEdit(org: Organization) {
    setEditing(org);
    setForm({
      name: org.name, type: org.type, parentId: org.parentId, leaderId: org.leaderId,
      displayOrder: org.displayOrder != null ? String(org.displayOrder) : '',
      // 부문은 기본 체크(명시적으로 해제한 경우만 false), 본부는 기본 미체크
      isEvalUnit: org.type === 'DIVISION' ? org.isEvalUnit !== false : !!org.isEvalUnit,
      isSimpleEval: org.isSimpleEval === true,
      simpleTask: simpleEvalSectionWeights(org).task,
    });
    // 간편평가 조직이 하나라도 있으면, 이 조직 범위에 올해 승인 요청·확정된 계획서가 있는지 서버에 묻는다.
    // 있으면 간편평가 체크와 가중치를 바꾸지 못하게 잠근다(확인에 실패해도 잠근다).
    const req = ++simpleLockReq.current;
    if (anySimpleEvalOrg(orgs)) {
      setSimpleLock({ state: 'checking' });
      getSimpleEvalLockInfo(org.id)
        .then(r => {
          if (simpleLockReq.current !== req) return;
          setSimpleLock(r.submitted > 0 ? { state: 'locked', year: r.year, submitted: r.submitted } : { state: 'ok' });
        })
        .catch(() => { if (simpleLockReq.current === req) setSimpleLock({ state: 'error' }); });
    } else {
      setSimpleLock({ state: 'ok' });
    }
    setLeaderSearch('');
    setParentSearch('');
    setShowDialog(true);
  }

  async function handleSave() {
    if (activeYearLocked) { toast.error(`${activeYear}년은 확정된 연도입니다. 확정 해제 후 조직을 변경하세요.`); return; }
    if (!form.name) { toast.error('조직명을 입력하세요.'); return; }
    // HR 관리자(HR 마스터·최고관리자 아님)는 본인을 책임자로 지정하거나 본인 소속 조직의 책임자를 바꿀 수 없다
    //  (2026-12-29, 보안 규칙 organizations 와 같은 기준 — 평가 열람·작성 범위가 '책임자인 조직'으로 정해지므로 HR 마스터·최고관리자가 한다).
    //  규칙이 거절하기 전에 이유를 알려 준다(아래의 목표 포기 처리 같은 앞 단계가 먼저 실행되지 않게).
    if (userProfile && !(userProfile.isHrMaster || isCeoWriter(userProfile))) {
      const prevLeader = editing?.leaderId || null;
      const nextLeader = form.leaderId || null;
      if (nextLeader !== prevLeader && (nextLeader === userProfile.id || (!!editing && editing.id === userProfile.organizationId))) {
        toast.error('본인을 책임자로 지정하거나 본인 소속 조직의 책임자를 바꾸는 것은 HR 마스터·최고관리자만 할 수 있습니다.');
        return;
      }
    }
    // 간편평가 — 상위 조직이 지정되어 있으면 이 조직의 값은 건드리지 않는다(상위 지정을 따른다)
    const simpleInherited = !!simpleEvalRoot(form.parentId, orgs);
    const wasSimple = editing?.isSimpleEval === true;
    const willSimple = simpleInherited ? wasSimple : (canFlagSimpleEval(form.type) && form.isSimpleEval);
    const prevWeights = simpleEvalSectionWeights(editing);
    const nextWeights = { task: form.simpleTask, general: 100 - form.simpleTask };
    const simpleFlagChanged = wasSimple !== willSimple;
    const simpleWeightsChanged = wasSimple && willSimple && !simpleInherited && prevWeights.task !== nextWeights.task;
    if ((simpleFlagChanged || simpleWeightsChanged) && simpleLock.state !== 'ok') {
      toast.error(simpleLock.state === 'locked'
        ? '승인 요청·확정된 업무목표계획서가 있어 간편평가 설정을 바꿀 수 없습니다.'
        : '제출된 업무목표계획서를 확인하지 못해 간편평가 설정을 바꿀 수 없습니다. 창을 닫고 다시 열어 주세요.');
      return;
    }
    if (willSimple && !simpleInherited && (!Number.isInteger(form.simpleTask) || form.simpleTask < 0 || form.simpleTask > 100)) {
      toast.error('간편평가 가중치는 0~100 사이 정수로 입력하세요.');
      return;
    }
    // 처음부터 간편평가와 무관한 조직에는 값을 쓰지 않는다(기존 문서에 새 칸을 만들지 않는다)
    const simplePatch = simpleInherited || (!willSimple && !wasSimple)
      ? {}
      : { isSimpleEval: willSimple, ...(willSimple ? { simpleEvalWeights: nextWeights } : {}) };
    // 간편평가 조직은 조직평가(등급·쿼터)를 하지 않는다 — 본부를 간편평가로 지정하면 조직평가 단위에서 뺀다
    const evalUnit = (form.type === 'HEADQUARTERS' || form.type === 'DIVISION')
      ? (form.isEvalUnit && !(willSimple && !simpleInherited))
      : false;
    // 조직 부모/타입 변경 시 — 기존 목표 처리 옵션 제공 (v0.75 B14)
    let shouldAbandonGoals = false;
    if (editing) {
      const parentChanged = (editing.parentId ?? null) !== (form.parentId || null);
      const typeChanged   = editing.type !== form.type;
      if (parentChanged || typeChanged) {
        const refs = await countOrgReferences(editing.id);
        if (refs.goals > 0) {
          const labels: string[] = [];
          if (parentChanged) labels.push('상위 조직');
          if (typeChanged)   labels.push('조직 타입');
          // 1차 — 기존 목표 처리 의사 묻기
          shouldAbandonGoals = confirm(
            `${labels.join(' / ')} 변경 시 기존 목표 처리 방식\n\n` +
            `이 조직과 연결된 핵심목표 ${refs.goals}건이 있습니다.\n\n` +
            `[확인] 모든 목표를 자동 포기 확정 + 휴지통 이동 처리\n` +
            `[취소] 데이터는 유지하고 새 조직 구조에 맞춰 결재 라인이 자동 재구성됨`
          );
          // 2차 — 최종 진행 confirm (사용자에게 선택 결과 안내)
          const summary = shouldAbandonGoals
            ? `핵심목표 ${refs.goals}건을 모두 포기 처리하고 휴지통으로 이동합니다.`
            : `핵심목표는 그대로 유지되며, 새 조직 구조에 맞게 결재 라인이 재구성됩니다.`;
          if (!confirm(`${summary}\n\n진행하시겠습니까?`)) return;
        }
      }
    }
    // 간편평가 지정·해제·가중치 변경은 감사 로그에 남긴다(실패해도 저장은 그대로 둔다)
    const logSimpleEvalChange = (orgId: string) => {
      if (!userProfile || !(simpleFlagChanged || simpleWeightsChanged)) return;
      const details = simpleFlagChanged
        ? (willSimple ? `간편평가 지정 (과제평가 ${nextWeights.task}% · 일반업무 ${nextWeights.general}%)` : '간편평가 해제')
        : `간편평가 가중치 변경: 과제평가 ${prevWeights.task}% → ${nextWeights.task}% · 일반업무 ${prevWeights.general}% → ${nextWeights.general}%`;
      createAuditLog({
        action: 'SIMPLE_EVAL_CHANGE', actorId: userProfile.id, actorName: userProfile.name,
        targetId: orgId, targetName: form.name, details,
      }).catch(err => console.warn('[조직 관리] 간편평가 변경 감사 로그 실패:', err));
    };
    setSaving(true);
    try {
      if (editing) {
        // "예" 선택 시 — 조직 변경 전에 기존 목표 포기·휴지통 처리
        if (shouldAbandonGoals && userProfile) {
          const processed = await abandonGoalsForOrg(editing.id, userProfile.id);
          if (processed > 0) toast.success(`기존 목표 ${processed}건이 포기 처리되었습니다.`);
        }
        const orderNum = form.displayOrder.trim() === '' ? undefined : Number(form.displayOrder);
        await updateOrganization(editing.id, {
          name: form.name, type: form.type,
          parentId: form.parentId || null,
          leaderId: form.leaderId || null,
          isEvalUnit: evalUnit,
          ...simplePatch,
          ...(orderNum !== undefined && !Number.isNaN(orderNum) ? { displayOrder: orderNum } : {}),
        });
        logSimpleEvalChange(editing.id);
        toast.success('조직 정보가 수정되었습니다.');
      } else {
        const orderNum = form.displayOrder.trim() === '' ? undefined : Number(form.displayOrder);
        const newId = await createOrganization({
          name: form.name, type: form.type,
          parentId: form.parentId || null,
          leaderId: form.leaderId || null,
          isEvalUnit: evalUnit,
          ...simplePatch,
          ...(orderNum !== undefined && !Number.isNaN(orderNum) ? { displayOrder: orderNum } : {}),
        });
        logSimpleEvalChange(newId);
        toast.success('조직이 추가되었습니다.');
      }
      setShowDialog(false);
      await load();
    } catch {
      toast.error('저장에 실패했습니다.');
    } finally { setSaving(false); }
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    if (activeYearLocked) { toast.error(`${activeYear}년은 확정된 연도입니다. 확정 해제 후 삭제하세요.`); setDeleteTarget(null); return; }
    const assigned = users.filter(u => u.organizationId === deleteTarget.id);
    if (assigned.length > 0) {
      toast.error(`소속 사용자 ${assigned.length}명이 있어 삭제할 수 없습니다.`);
      setDeleteTarget(null);
      return;
    }
    const hasChildren = orgs.some(o => o.parentId === deleteTarget.id);
    if (hasChildren) {
      toast.error('하위 조직이 있어 삭제할 수 없습니다.');
      setDeleteTarget(null);
      return;
    }

    // 연중 조직 변경 시 historical 데이터 영향 확인 (v0.75 B14)
    setDeleting(true);
    try {
      const refs = await countOrgReferences(deleteTarget.id);
      const total = refs.goals + refs.weeklyTasks + refs.annualGoals + refs.orgEvaluations
        + refs.individualEvals + refs.selfEvals + refs.mentoringForms
        + refs.yearEndEvals + refs.oneOnOnes + refs.orgGradeHistories + refs.divisionGradeQuotas
        + (refs.simpleEvalSheets ?? 0);
      if (total > 0) {
        const details = [
          refs.goals > 0 ? `핵심목표 ${refs.goals}건` : '',
          refs.weeklyTasks > 0 ? `주간업무 ${refs.weeklyTasks}건` : '',
          refs.annualGoals > 0 ? `연간목표 ${refs.annualGoals}건` : '',
          refs.orgEvaluations > 0 ? `조직평가 ${refs.orgEvaluations}건` : '',
          refs.individualEvals > 0 ? `개인평가 ${refs.individualEvals}건` : '',
          refs.selfEvals > 0 ? `자기평가 ${refs.selfEvals}건` : '',
          refs.mentoringForms > 0 ? `육성면담서 ${refs.mentoringForms}건` : '',
          refs.yearEndEvals > 0 ? `연말평가 ${refs.yearEndEvals}건` : '',
          refs.oneOnOnes > 0 ? `1on1 ${refs.oneOnOnes}건` : '',
          refs.orgGradeHistories > 0 ? `조직등급이력 ${refs.orgGradeHistories}건` : '',
          refs.divisionGradeQuotas > 0 ? `등급쿼터 ${refs.divisionGradeQuotas}건` : '',
          (refs.simpleEvalSheets ?? 0) > 0 ? `업무목표계획서 ${refs.simpleEvalSheets}건` : '',
        ].filter(Boolean).join(', ');
        if (!confirm(
          `이 조직에 연결된 이력 데이터가 있습니다.\n  ${details}\n\n` +
          `삭제하면 조직은 '보관' 처리되어 목록·트리에서는 사라지지만,\n` +
          `과거 연도 화면에서는 조직명이 그대로 유지됩니다.\n\n계속하시겠습니까?`
        )) {
          setDeleting(false);
          return;
        }
      }
      const res = await deleteOrganization(deleteTarget.id);
      toast.success(res.archived
        ? `${deleteTarget.name} 조직이 보관 처리되었습니다. (과거 데이터의 조직명은 유지)`
        : `${deleteTarget.name} 조직이 삭제되었습니다.`);
      setDeleteTarget(null);
      await load();
    } catch (e: any) {
      toast.error(e?.message ?? '삭제에 실패했습니다.');
    } finally { setDeleting(false); }
  }

  // 순환 참조 방지: 편집 중인 조직과 그 하위 조직은 상위 조직 후보에서 제외
  function getDescendantIds(orgId: string): string[] {
    const ids: string[] = [orgId];
    for (const child of orgs.filter(o => o.parentId === orgId)) {
      ids.push(...getDescendantIds(child.id));
    }
    return ids;
  }
  const excludedFromParent = editing ? getDescendantIds(editing.id) : [];

  // 간편평가 — 조직 목록의 배지와 편집 창의 체크칸 상태
  const simpleRootOf = (org: Organization) => {
    const root = simpleEvalRoot(org.id, orgs);
    return root ? orgs.find(o => o.id === root.id) ?? null : null;
  };
  const formSimpleRoot = (() => {
    const root = showDialog ? simpleEvalRoot(form.parentId, orgs) : null;
    return root ? orgs.find(o => o.id === root.id) ?? null : null;
  })();
  const simpleLocked = simpleLock.state !== 'ok';
  const ownSimpleOn = !formSimpleRoot && canFlagSimpleEval(form.type) && form.isSimpleEval;

  const treeNodes = buildOrgTree(orgs);
  const memberCountMap = users.reduce<Record<string, number>>((acc, u) => {
    if (u.organizationId) acc[u.organizationId] = (acc[u.organizationId] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <div className="flex flex-col h-full">
      <Header title="조직 관리" />
      <div className="flex-1 min-h-0 flex flex-col gap-4 p-6 overflow-hidden">

        {activeYearLocked && (
          <div className="flex items-center gap-2 rounded-lg border border-gray-300 bg-gray-100 px-4 py-2.5 text-sm text-gray-600 shrink-0">
            <Lock className="h-4 w-4 shrink-0 text-gray-500" />
            <span><b>{activeYear}년</b>은 확정된 연도입니다. 조직 추가·수정·삭제는 확정 해제 후 가능합니다. (조회만 가능)</span>
          </div>
        )}

        {/* 안내 */}
        <div className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800 shrink-0">
          <strong>권장 등록 순서:</strong> 조직 등록 (책임자 없이) → 사용자 등록 (소속 지정) → 조직 수정으로 책임자 지정
        </div>

        {!activeYearLocked && (
          <div className="flex justify-end shrink-0">
            <Button onClick={openNew} size="sm" className="gap-1.5">
              <Plus className="h-4 w-4" /> 조직 추가
            </Button>
          </div>
        )}

        {/* 조직도 테이블 */}
        <div className="flex-1 min-h-0 rounded-xl border bg-white overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="bg-gray-50 text-gray-500 text-xs sticky top-0 z-10">
              <tr>
                <th className="px-4 py-3 text-left">조직명</th>
                <th className="px-4 py-3 text-left">구분</th>
                <th className="px-4 py-3 text-left">책임자</th>
                <th className="px-4 py-3 text-center">인원</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                [1, 2, 3].map(i => (
                  <tr key={i}><td colSpan={5} className="px-4 py-3">
                    <div className="h-4 animate-pulse rounded bg-gray-100" />
                  </td></tr>
                ))
              ) : treeNodes.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-4 py-10 text-center text-sm text-gray-400">
                    등록된 조직이 없습니다.
                  </td>
                </tr>
              ) : treeNodes.map(({ org, depth, prefix }) => {
                const leader = users.find(u => u.id === org.leaderId);
                const memberCount = memberCountMap[org.id] ?? 0;
                const orgMembers = users.filter(u => u.organizationId === org.id);
                const isExpanded = expandedOrgs[org.id] ?? false;

                const ROLE_LABEL: Record<string, string> = {
                  EXECUTIVE: '임원', TEAM_LEAD: '팀장', MEMBER: '팀원', CEO: '대표', HR_ADMIN: 'HR',
                };

                return (
                  <React.Fragment key={org.id}>
                    <tr className="hover:bg-gray-50">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1">
                          {prefix && (
                            <span className="font-mono text-xs text-gray-300 select-none whitespace-pre">
                              {prefix}
                            </span>
                          )}
                          <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[10px] font-bold
                            ${org.type === 'COMPANY' ? 'bg-blue-100 text-blue-600' :
                              org.type === 'DIVISION' ? 'bg-purple-100 text-purple-600' :
                              org.type === 'HEADQUARTERS' ? 'bg-indigo-100 text-indigo-600' :
                              'bg-green-100 text-green-600'}`}>
                            {org.type === 'COMPANY' ? '사' : org.type === 'DIVISION' ? '부' : org.type === 'HEADQUARTERS' ? '본' : '팀'}
                          </span>
                          <span className={`font-medium text-gray-900 ${depth === 0 ? 'text-base' : ''}`}>
                            {org.name}
                          </span>
                          {simpleRootOf(org) && (
                            <span
                              className="ml-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-700"
                              title={org.isSimpleEval === true && simpleRootOf(org)?.id === org.id
                                ? '간편평가로 지정된 조직'
                                : `상위 조직(${simpleRootOf(org)?.name ?? ''})의 간편평가 지정을 따릅니다`}
                            >
                              간편평가
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${TYPE_COLOR[org.type]}`}>
                          {TYPE_LABEL[org.type]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-gray-500 text-xs">
                        {leader ? (
                          <span>
                            {leader.name}
                            {leader.position && <span className="text-gray-400"> · {leader.position}</span>}
                          </span>
                        ) : (
                          <span className="text-gray-300">미지정</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-center">
                        {memberCount > 0 ? (
                          <button
                            onClick={() => setExpandedOrgs(p => ({ ...p, [org.id]: !isExpanded }))}
                            className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium transition-colors"
                          >
                            <Users className="h-3 w-3" />
                            {memberCount}
                            {isExpanded
                              ? <ChevronUp className="h-3 w-3" />
                              : <ChevronDown className="h-3 w-3" />}
                          </button>
                        ) : (
                          <span className="text-xs text-gray-300">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex gap-1 justify-end">
                          {activeYearLocked ? (
                            <span className="text-xs text-gray-300">확정됨</span>
                          ) : (<>
                          <button onClick={() => openEdit(org)} className="p-1.5 rounded hover:bg-gray-100" title="수정">
                            <Pencil className="h-3.5 w-3.5 text-gray-400" />
                          </button>
                          <button onClick={() => setDeleteTarget(org)} className="p-1.5 rounded hover:bg-gray-100" title="삭제">
                            <Trash2 className="h-3.5 w-3.5 text-red-400" />
                          </button>
                          </>)}
                        </div>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr key={`${org.id}_members`} className="bg-blue-50/40">
                        <td colSpan={5} className="px-4 py-3">
                          <div className="flex flex-wrap gap-2">
                            {orgMembers.map(u => (
                              <div key={u.id} className="flex items-center gap-1.5 rounded-lg bg-white border border-blue-100 px-2.5 py-1.5">
                                <div className="h-6 w-6 rounded-full bg-blue-100 flex items-center justify-center text-xs font-bold text-blue-600 shrink-0">
                                  {u.name[0]}
                                </div>
                                <div className="text-xs">
                                  <MemberInfoModal userId={u.id} userName={u.name} targetRole={u.role} />
                                  {u.position && <span className="ml-1 text-gray-400">{u.position}</span>}
                                  {u.role && (
                                    <span className="ml-1 rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500">
                                      {ROLE_LABEL[u.role] ?? u.role}
                                    </span>
                                  )}
                                  {!u.isActive && (
                                    <span className="ml-1 rounded-full bg-yellow-100 px-1.5 py-0.5 text-[10px] text-yellow-600">초대대기</span>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* 삭제 확인 다이얼로그 */}
        <Dialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>조직 삭제</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <p className="text-sm text-gray-600">
                <span className="font-semibold text-gray-900">{deleteTarget?.name}</span> 조직을 삭제하시겠습니까?
              </p>
              <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">
                소속 사용자가 있거나 하위 조직이 있는 경우 삭제할 수 없습니다.
              </p>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={() => setDeleteTarget(null)}>취소</Button>
                <Button variant="destructive" className="flex-1" disabled={deleting} onClick={handleDelete}>
                  {deleting ? '삭제 중...' : '삭제'}
                </Button>
              </div>
            </div>
          </DialogContent>
        </Dialog>

        {/* 추가/수정 다이얼로그 */}
        <Dialog open={showDialog} onOpenChange={setShowDialog}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{editing ? '조직 수정' : '조직 추가'}</DialogTitle>
            </DialogHeader>
            <div key={editing?.id ?? 'new'} className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <Label>조직명 *</Label>
                <Input
                  value={form.name}
                  onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="예) 생산2팀"
                />
              </div>
              <div className="space-y-1.5">
                <Label>구분 *</Label>
                <Select value={form.type} onValueChange={v => setForm(f => ({
                  ...f,
                  type: v as OrgType,
                  // 부문은 기본 평가 단위(체크), 본부는 기존 선택 유지, 그 외 타입은 해제
                  isEvalUnit: v === 'DIVISION' ? true : v === 'HEADQUARTERS' ? f.isEvalUnit : false,
                  // 간편평가는 본부·팀에만 — 잠겨 있으면(제출된 계획서) 저장 때 막힌다
                  isSimpleEval: canFlagSimpleEval(v as OrgType) ? f.isSimpleEval : false,
                }))}>
                  {/* SelectValue 에 명시적 children 전달 — Radix 의 자동 textContent 추출 실패(편집 폼처럼 값 먼저 set 되는 케이스) 회피 */}
                  <SelectTrigger><SelectValue>{TYPE_LABEL[form.type]}</SelectValue></SelectTrigger>
                  <SelectContent>
                    {(Object.keys(TYPE_LABEL) as OrgType[]).map(t => (
                      <SelectItem key={t} value={t}>{TYPE_LABEL[t]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <ParentOrgPicker
                  treeNodes={treeNodes.filter(n => !excludedFromParent.includes(n.org.id))}
                  value={form.parentId}
                  search={parentSearch}
                  onSearchChange={setParentSearch}
                  onChange={(id) => setForm(f => ({ ...f, parentId: id }))}
                />
              </div>
              <div className="space-y-1.5">
                <LeaderPicker
                  users={users}
                  value={form.leaderId ?? ''}
                  search={leaderSearch}
                  onSearchChange={setLeaderSearch}
                  onChange={(id) => setForm(f => ({ ...f, leaderId: id || null }))}
                />
                {/* 겸직 정보 — 선택된 leader 가 이미 다른 조직 책임자인 경우 안내 */}
                {(() => {
                  if (!form.leaderId) return null;
                  const concurrent = orgs.filter(o =>
                    o.leaderId === form.leaderId && o.id !== editing?.id,
                  );
                  if (concurrent.length === 0) return null;
                  return (
                    <p className="text-xs text-amber-600">
                      ℹ️ 이 사용자는 이미 {concurrent.length}개 조직({concurrent.map(c => c.name).join(', ')}) 의 책임자입니다. 겸직으로 처리됩니다.
                    </p>
                  );
                })()}
              </div>
              {/* 조직평가 단위 — 부문은 기본 체크, 본부는 필요한 곳만 체크 */}
              {(form.type === 'HEADQUARTERS' || form.type === 'DIVISION') && (
                <div className="flex items-start gap-2 rounded-lg border border-purple-200 bg-purple-50 px-3 py-2.5">
                  <input
                    id="isEvalUnit"
                    type="checkbox"
                    checked={form.isEvalUnit && !ownSimpleOn}
                    disabled={ownSimpleOn}
                    onChange={e => setForm(f => ({ ...f, isEvalUnit: e.target.checked }))}
                    className="mt-0.5 h-4 w-4 rounded border-gray-300"
                  />
                  <Label htmlFor="isEvalUnit" className="cursor-pointer text-sm">
                    조직평가 단위로 지정
                    <span className="block text-xs text-gray-500 font-normal mt-0.5">
                      {ownSimpleOn
                        ? '간편평가 조직은 조직평가(등급·쿼터)를 하지 않으므로 지정할 수 없습니다.'
                        : form.type === 'DIVISION'
                        ? '부문/공장은 기본 평가 단위입니다. 산하 본부가 개별 조직평가 단위로 지정된 경우 중복 평가를 막으려면 체크를 해제하세요.'
                        : '체크하면 이 본부가 부문/공장처럼 조직평가(등급·쿼터) 대상이 됩니다. 소속 인원의 조직등급은 이 본부 기준으로 표시됩니다.'}
                    </span>
                  </Label>
                </div>
              )}
              {/* 간편평가 — 본부·팀. 체크한 조직과 그 아래 조직의 팀원·팀장에게 적용된다 */}
              {canFlagSimpleEval(form.type) && (
                <div className="space-y-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2.5">
                  <div className="flex items-start gap-2">
                    <input
                      id="isSimpleEval"
                      type="checkbox"
                      checked={formSimpleRoot ? true : form.isSimpleEval}
                      disabled={!!formSimpleRoot || simpleLocked}
                      onChange={e => setForm(f => ({
                        ...f,
                        isSimpleEval: e.target.checked,
                        isEvalUnit: e.target.checked ? false : f.isEvalUnit,
                      }))}
                      className="mt-0.5 h-4 w-4 rounded border-gray-300"
                    />
                    <Label htmlFor="isSimpleEval" className="cursor-pointer text-sm">
                      <span className="shrink-0 whitespace-nowrap">간편평가</span>
                      <span className="block text-xs text-gray-500 font-normal mt-0.5">
                        {formSimpleRoot
                          ? `상위 조직(${formSimpleRoot.name})이 간편평가로 지정되어 있어 이 조직도 간편평가로 운영됩니다.`
                          : '체크하면 이 조직과 아래 조직의 팀원·팀장은 핵심목표·주간업무보고·조직평가(등급) 대신 업무목표계획서를 작성해 승인받고, 연말에 항목별 점수로 평가받습니다.'}
                      </span>
                    </Label>
                  </div>
                  {ownSimpleOn && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pl-6 text-xs text-gray-700">
                      <span className="w-full font-medium">구분별 가중치</span>
                      <label className="inline-flex items-center gap-1">
                        과제평가
                        <Input
                          type="number" min={0} max={100} step={1}
                          value={form.simpleTask}
                          disabled={simpleLocked}
                          onChange={e => {
                            const n = Math.floor(Number(e.target.value));
                            setForm(f => ({ ...f, simpleTask: Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0 }));
                          }}
                          className="h-7 w-16 text-center"
                          aria-label="과제평가 가중치"
                        />
                        %
                      </label>
                      <label className="inline-flex items-center gap-1">
                        일반업무
                        <Input
                          type="number" min={0} max={100} step={1}
                          value={100 - form.simpleTask}
                          disabled={simpleLocked}
                          onChange={e => {
                            const n = Math.floor(Number(e.target.value));
                            setForm(f => ({ ...f, simpleTask: 100 - (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0) }));
                          }}
                          className="h-7 w-16 text-center"
                          aria-label="일반업무 가중치"
                        />
                        %
                      </label>
                      <span className="text-gray-400">한쪽을 고치면 합이 100%가 되게 맞춰집니다 · 양식 기본값 {SIMPLE_EVAL_DEFAULT_WEIGHTS.task} / {SIMPLE_EVAL_DEFAULT_WEIGHTS.general}</span>
                    </div>
                  )}
                  {simpleLock.state === 'checking' && (
                    <p className="pl-6 text-xs text-gray-500">제출된 업무목표계획서가 있는지 확인하는 중입니다…</p>
                  )}
                  {simpleLock.state === 'locked' && (
                    <p className="pl-6 text-xs text-amber-700">
                      {simpleLock.year}년 업무목표계획서 {simpleLock.submitted}건이 승인 요청·확정 상태라 간편평가 지정과 가중치를 바꿀 수 없습니다.
                      (작성자가 회수하거나 수정으로 되돌린 뒤에 바꿀 수 있습니다)
                    </p>
                  )}
                  {simpleLock.state === 'error' && (
                    <p className="pl-6 text-xs text-red-600">제출된 업무목표계획서를 확인하지 못했습니다. 창을 닫고 다시 열어 주세요.</p>
                  )}
                </div>
              )}
              {/* 부문/공장 표시 순서 — DIVISION 타입에만 노출 */}
              {form.type === 'DIVISION' && (
                <div className="space-y-1.5">
                  <Label>
                    표시 순서 <span className="text-gray-400 text-xs font-normal">(작은 값이 먼저 표시)</span>
                  </Label>
                  <Input
                    type="number"
                    value={form.displayOrder}
                    onChange={e => setForm(f => ({ ...f, displayOrder: e.target.value }))}
                    placeholder="예) 1, 2, 3"
                  />
                </div>
              )}
              <Button onClick={handleSave} disabled={saving} className="w-full">
                {saving ? '저장 중...' : editing ? '수정' : '추가'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    </div>
  );
}

// ─── 상위 조직 검색 픽커 (조직 등록·수정 폼) ─────────────────
function ParentOrgPicker({
  treeNodes, value, search, onSearchChange, onChange,
}: {
  treeNodes: OrgTreeNode[];
  value: string | null;
  search: string;
  onSearchChange: (s: string) => void;
  onChange: (id: string | null) => void;
}) {
  const selected = treeNodes.find(n => n.org.id === value);
  const filtered = (() => {
    if (!search.trim()) return treeNodes.slice(0, 15);
    const k = search.toLowerCase();
    return treeNodes.filter(n => n.org.name.toLowerCase().includes(k)).slice(0, 30);
  })();
  return (
    <>
      <Label>상위 조직 <span className="text-gray-400 text-xs font-normal">(검색 가능 · 없음 = 최상위)</span></Label>
      {selected ? (
        <div className="flex items-center gap-2 rounded-lg border px-3 py-2 bg-gray-50">
          <span className="text-sm font-medium">{selected.org.name}</span>
          {selected.prefix && <span className="text-xs text-gray-400 truncate font-mono">{selected.prefix.trim()}</span>}
          <button type="button" onClick={() => { onChange(null); onSearchChange(''); }} className="ml-auto text-gray-400 hover:text-red-500 text-xs">
            해제 (최상위) ✕
          </button>
        </div>
      ) : (
        <>
          <Input
            value={search}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="조직명으로 검색 (예: 영업부문). 비워두면 최상위 조직으로 등록됩니다."
          />
          {(search.trim() || treeNodes.length > 0) && (
            <div className="rounded-lg border max-h-56 overflow-y-auto divide-y bg-white mt-1.5">
              {filtered.length === 0 ? (
                <p className="text-xs text-gray-400 px-3 py-2">검색 결과 없음</p>
              ) : filtered.map(({ org, prefix }) => (
                <button
                  key={org.id}
                  type="button"
                  onClick={() => { onChange(org.id); onSearchChange(''); }}
                  className="w-full text-left px-3 py-2 hover:bg-blue-50 text-sm flex items-center gap-2"
                >
                  <span className="font-mono text-xs text-gray-400">{prefix}</span>
                  <span className="font-medium">{org.name}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

// ─── 책임자 검색 픽커 (조직 등록·수정 폼) ──────────────────
function LeaderPicker({
  users, value, search, onSearchChange, onChange,
}: {
  users: User[];
  value: string;
  search: string;
  onSearchChange: (s: string) => void;
  onChange: (id: string) => void;
}) {
  const selected = users.find(u => u.id === value);
  const filtered = (() => {
    if (!search.trim()) return users.slice(0, 10);
    const k = search.toLowerCase();
    return users.filter(u =>
      u.name.toLowerCase().includes(k)
      || (u.email ?? '').toLowerCase().includes(k)
      || (u.position ?? '').toLowerCase().includes(k)
    ).slice(0, 15);
  })();
  function label(u: User): string {
    const parts: string[] = [u.name];
    if (u.position) parts.push(`(${u.position})`);
    if (!u.isActive) parts.push('·초대대기');
    return parts.join(' ');
  }
  return (
    <>
      <Label>책임자 <span className="text-gray-400 text-xs font-normal">(나중에 지정 가능 · 검색 가능)</span></Label>
      {selected ? (
        <div className="flex items-center gap-2 rounded-lg border px-3 py-2 bg-gray-50">
          <span className="text-sm font-medium">{label(selected)}</span>
          {selected.email && <span className="text-xs text-gray-400 truncate">{selected.email}</span>}
          <button type="button" onClick={() => { onChange(''); onSearchChange(''); }} className="ml-auto text-gray-400 hover:text-red-500 text-xs">
            해제 ✕
          </button>
        </div>
      ) : (
        <>
          <Input
            value={search}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="이름·이메일·직책으로 검색"
          />
          {(search.trim() || filtered.length > 0) && (
            <div className="rounded-lg border max-h-56 overflow-y-auto divide-y bg-white mt-1.5">
              {filtered.length === 0 ? (
                <p className="text-xs text-gray-400 px-3 py-2">검색 결과 없음</p>
              ) : filtered.map(u => (
                <button
                  key={u.id}
                  type="button"
                  onClick={() => { onChange(u.id); onSearchChange(''); }}
                  className="w-full text-left px-3 py-2 hover:bg-blue-50 text-sm flex items-center gap-2"
                >
                  <span className="font-medium">{u.name}</span>
                  {u.position && <span className="text-xs text-gray-500">({u.position})</span>}
                  {!u.isActive && <span className="text-xs text-amber-600">·초대대기</span>}
                  {u.email && <span className="text-xs text-gray-400 ml-auto truncate">{u.email}</span>}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
