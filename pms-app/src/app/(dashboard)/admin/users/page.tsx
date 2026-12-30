'use client';

import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { getAllUsers, getActiveOrganizations, createUser, updateUser, deleteUser, createInvitation, abandonActiveGoalsForUser, migrateActiveGoalsToNewOrg, transferActiveGoalsToUpstreamLeader, createAuditLog, migrateCurrentYearEvalOrg } from '@/lib/firestore';
import MemberInfoModal from '@/components/members/MemberInfoModal';
import Header from '@/components/layout/Header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchInput } from '@/components/ui/search-input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import AuthGuard from '@/components/layout/AuthGuard';
import ReauthModal from '@/components/auth/ReauthModal';
import { Plus, Pencil, UserX, Download, Upload, AlertCircle, Trash2, Mail, Copy, Check, UserCheck, KeyRound, ChevronUp, ChevronDown, ChevronsUpDown, Loader2, CirclePause, CirclePlay } from 'lucide-react';
import { toast } from 'sonner';
import type { User, Organization, UserRole } from '@/types';
import { auth } from '@/lib/firebase';
import { isCeoWriter } from '@/lib/ceo-viewer';

/** 특권 admin API 호출용 — Firebase ID 토큰 Authorization 헤더 */
async function adminAuthHeaders(): Promise<Record<string, string>> {
  const t = await auth.currentUser?.getIdToken();
  return t ? { 'Content-Type': 'application/json', Authorization: `Bearer ${t}` } : { 'Content-Type': 'application/json' };
}
import * as XLSX from 'xlsx';


const ROLES: { value: UserRole; label: string }[] = [
  { value: 'MEMBER',    label: '팀원' },
  { value: 'TEAM_LEAD', label: '팀장' },
  { value: 'EXECUTIVE', label: '임원' },
  { value: 'CEO',       label: '최고관리자' },
];

const ROLE_LABEL: Record<string, UserRole> = {
  '팀원': 'MEMBER', '팀장': 'TEAM_LEAD', '임원': 'EXECUTIVE', '최고관리자': 'CEO',
  'MEMBER': 'MEMBER', 'TEAM_LEAD': 'TEAM_LEAD', 'EXECUTIVE': 'EXECUTIVE', 'CEO': 'CEO',
};

const ROLE_COLOR: Record<UserRole, string> = {
  MEMBER:    'bg-gray-100 text-gray-700',
  TEAM_LEAD: 'bg-green-100 text-green-700',
  EXECUTIVE: 'bg-purple-100 text-purple-700',
  CEO:       'bg-blue-100 text-blue-700',
};

const SELF_SCOPE_MSG = '본인의 역할·소속 조직은 HR 마스터·최고관리자만 바꿀 수 있습니다.';

export default function UsersPage() {
  return (
    <AuthGuard allowedRoles={['CEO']} requireHrAdmin denyCeoViewer>
      <UsersContent />
    </AuthGuard>
  );
}

function UsersContent() {
  const { userProfile } = useAuth();
  const { activeYear, activeYearLocked } = useActiveYear();
  const [users, setUsers] = useState<User[]>([]);
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [showDialog, setShowDialog] = useState(false);
  const [editing, setEditing] = useState<User | null>(null);
  const [form, setForm] = useState({ name: '', email: '', role: 'MEMBER' as UserRole, organizationId: '', position: '', hireDate: '', isHrAdmin: false, isHrMaster: false, isCeoViewer: false, isActingLead: false, viewTag: false });
  const [orgSearch, setOrgSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);
  // 본인 재인증 (D-2): 비밀번호 초기화
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthReason, setReauthReason] = useState('');
  const pendingReauthAction = useRef<(() => Promise<void>) | undefined>(undefined);

  // ── 정렬·필터 ─────────────────────────────────
  type SortKey = 'name' | 'role' | 'org' | 'status';
  type SortDir = 'asc' | 'desc';
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [filterRole, setFilterRole] = useState<string>('ALL');
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [filterOrg, setFilterOrg] = useState<string>('ALL');

  function handleSort(key: SortKey) {
    if (sortKey === key) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortKey(key); setSortDir('asc'); }
  }

  function SortIcon({ col }: { col: SortKey }) {
    if (sortKey !== col) return <ChevronsUpDown className="inline h-3 w-3 ml-1 text-gray-300" />;
    return sortDir === 'asc'
      ? <ChevronUp className="inline h-3 w-3 ml-1 text-blue-500" />
      : <ChevronDown className="inline h-3 w-3 ml-1 text-blue-500" />;
  }

  // 초대 링크 상태
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [copied, setCopied] = useState(false);
  // 초대 메일 자동 발송 상태 (발신전용 시스템 메일)
  const [inviteSendStatus, setInviteSendStatus] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');

  // 엑셀 업로드
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadResult, setUploadResult] = useState<{ success: number; failed: { row: number; reason: string }[] } | null>(null);

  async function load() {
    try {
      // 표시범위 잠금 ON 이면 사용자 관리에서도 대상 인원 숨김(요청). M 지정/해제는 표시범위 잠금 OFF 상태에서 수행.
      const [u, o] = await Promise.all([getAllUsers(), getActiveOrganizations()]);
      setUsers(u);
      setOrgs(o);
    } catch (e: any) {
      console.error('사용자/조직 로드 실패:', e);
      toast.error(`데이터 로드 실패: ${e?.code ?? e?.message ?? '알 수 없는 오류'}`);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { load(); }, []);

  // ── 양식 다운로드 ────────────────────────────
  function downloadTemplate() {
    const ws = XLSX.utils.aoa_to_sheet([
      ['이름*', '이메일*', '역할*', '직책', '소속조직명', '입사일(YYYY-MM-DD)'],
      ['-- 아래에 데이터를 입력하세요 --', '', '', '', '', ''],
      ['홍길동', 'hong@insung.co.kr', '팀원', '선임연구원', orgs[0]?.name ?? 'INSUNG', '2020-03-02'],
      ['김팀장', 'kim@insung.co.kr', '팀장', '팀장', orgs[0]?.name ?? 'INSUNG', '2015-01-05'],
    ]);
    ws['!cols'] = [{ wch: 12 }, { wch: 28 }, { wch: 14 }, { wch: 14 }, { wch: 20 }, { wch: 18 }];
    const ws2 = XLSX.utils.aoa_to_sheet([
      ['역할값 (영문/한글 모두 허용)'],
      ['팀원 (MEMBER)'], ['팀장 (TEAM_LEAD)'], ['임원 (EXECUTIVE)'], ['최고관리자 (CEO)'], ['HR관리자 (HR_ADMIN)'],
      [''], ['소속조직명 목록'],
      ...orgs.map(o => [o.name]),
    ]);
    ws2['!cols'] = [{ wch: 30 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '사용자등록');
    XLSX.utils.book_append_sheet(wb, ws2, '입력안내');
    XLSX.writeFile(wb, 'INSUNG_사용자등록_양식.xlsx');
  }

  // ── 초대 링크 생성 + 초대 메일 자동 발송 (발신전용 시스템 메일) ──────────
  async function handleSendInvite(user: User) {
    if (!userProfile) return;
    const token = await createInvitation({
      userId: user.id,   // 기등록된 Firestore 문서 ID
      email: user.email,
      name: user.name,
      role: user.role,
      organizationId: user.organizationId || '',
      position: user.position || '',
      createdBy: userProfile.id,
    });
    const link = `${window.location.origin}/invite/${token}`;
    setInviteLink(link);
    setInviteEmail(user.email);
    setInviteName(user.name);
    setCopied(false);
    // 초대 메일 자동 발송 — 실패해도 링크 복사·mailto 백업 수단이 있으므로 다이얼로그는 그대로 표시
    setInviteSendStatus('sending');
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('no token');
      const res = await fetch('/api/notifications/email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ kind: 'invite', userId: user.id, inviteToken: token }),
      });
      const j = await res.json().catch(() => ({}));
      setInviteSendStatus(res.ok && j.sent ? 'sent' : 'failed');
    } catch {
      setInviteSendStatus('failed');
    }
  }

  function copyLink() {
    if (!inviteLink) return;
    navigator.clipboard.writeText(inviteLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function openMailto() {
    if (!inviteLink) return;
    const subject = encodeURIComponent('[INSUNG] 시스템 초대');
    const body = encodeURIComponent(
      `${inviteName}님, 안녕하세요.\n\nINSUNG 목표성과관리 시스템에 초대되었습니다.\n\n아래 링크를 클릭하여 계정을 설정해주세요.\n\n${inviteLink}\n\n링크는 7일간 유효합니다.`
    );
    window.location.href = `mailto:${inviteEmail}?subject=${subject}&body=${body}`;
  }

  // ── 엑셀 업로드 ──────────────────────────────
  async function handleUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploading(true);
    setUploadResult(null);
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array', cellDates: true });
      // 입사일 셀 정규화 — Date/엑셀serial/문자열 모두 'YYYY-MM-DD' 로
      const toDateStr = (v: unknown): string => {
        if (v == null || v === '') return '';
        if (v instanceof Date) {
          const z = (n: number) => String(n).padStart(2, '0');
          return `${v.getFullYear()}-${z(v.getMonth() + 1)}-${z(v.getDate())}`;
        }
        if (typeof v === 'number') {
          const d = new Date(Date.UTC(1899, 11, 30) + v * 86400000);
          const z = (n: number) => String(n).padStart(2, '0');
          return `${d.getUTCFullYear()}-${z(d.getUTCMonth() + 1)}-${z(d.getUTCDate())}`;
        }
        return String(v).trim();
      };
      // 유효한 입사일만 통과(YYYY-MM-DD, 1900~2100) — '0001-01-01' 같은 깨진 값 차단
      const validHire = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && +s.slice(0, 4) >= 1900 && +s.slice(0, 4) <= 2100 ? s : '';
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<any[]>(ws, { header: 1, defval: '' }) as any[][];
      // 컬럼 위치를 헤더 이름으로 탐지(고정 인덱스 가정 제거 — 열 순서·구버전 양식 대응)
      const header = (rows[0] ?? []).map((h: unknown) => String(h ?? '').trim());
      const findCol = (kws: string[], fallback: number) => {
        const i = header.findIndex(h => kws.some(k => h.includes(k)));
        return i >= 0 ? i : fallback;
      };
      const C = {
        name: findCol(['이름'], 0),
        email: findCol(['이메일', '메일'], 1),
        role: findCol(['역할'], 2),
        position: findCol(['직책'], 3),
        org: findCol(['소속', '조직'], 4),
        // 입사일 헤더가 없으면 -1 → 입사일 미적용(구버전 양식 안전 처리)
        hire: findCol(['입사'], -1),
      };
      const dataRows = rows.slice(2).filter(r => r[C.name]?.toString().trim() && !r[C.name].toString().startsWith('--'));
      const orgNameMap = Object.fromEntries(orgs.map(o => [o.name.trim(), o.id]));
      const existingEmails = new Set(users.map(u => u.email.toLowerCase()));
      let success = 0;
      let hireApplied = 0;
      const failed: { row: number; reason: string }[] = [];
      const hireColMissing = C.hire < 0;
      const orgSkipped: string[] = []; // 소속 변경을 건너뛴 기존 직원

      for (let i = 0; i < dataRows.length; i++) {
        const row = dataRows[i];
        const rowNum = i + 3;
        const name = row[C.name]?.toString().trim();
        const email = row[C.email]?.toString().trim().toLowerCase();
        const roleRaw = row[C.role]?.toString().trim();
        const position = row[C.position]?.toString().trim();
        const orgName = row[C.org]?.toString().trim();
        const hireDate = C.hire >= 0 ? validHire(toDateStr(row[C.hire])) : '';

        if (!name) { failed.push({ row: rowNum, reason: '이름이 비어있습니다.' }); continue; }
        if (!email || !email.includes('@')) { failed.push({ row: rowNum, reason: '이메일이 올바르지 않습니다.' }); continue; }
        if (!roleRaw) { failed.push({ row: rowNum, reason: '역할이 비어있습니다.' }); continue; }
        const role = ROLE_LABEL[roleRaw];
        if (!role) { failed.push({ row: rowNum, reason: `역할값 "${roleRaw}"이 올바르지 않습니다.` }); continue; }

        const organizationId = orgName ? (orgNameMap[orgName] ?? '') : '';

        try {
          if (existingEmails.has(email)) {
            const existing = users.find(u => u.email.toLowerCase() === email)!;
            // 기존 직원의 소속 변경은 일괄 등록에서 하지 않는다 — 진행 중 목표 처리·평가 이전 확인이 필요하므로
            // 사용자 개별 수정에서만 가능. (소속이 비어 있던 직원의 최초 배정은 허용)
            // 양식의 소속이 비었거나 없는 조직명이어도 기존 소속을 지우지 않는다.
            const keepOrg = !!existing.organizationId;
            // HR 관리자(HR 마스터·최고관리자 아님)는 본인의 역할·소속을 바꿀 수 없다 — 규칙이 거절하기 전에 이유를 남긴다
            if (!(userProfile?.isHrMaster || isCeoWriter(userProfile)) && existing.id === userProfile?.id
                && (role !== existing.role || (!keepOrg && !!organizationId))) {
              failed.push({ row: rowNum, reason: SELF_SCOPE_MSG });
              continue;
            }
            if (keepOrg && organizationId !== existing.organizationId) {
              orgSkipped.push(`${name}(${orgName || '소속 비어 있음'})`);
            }
            await updateUser(existing.id, {
              name, role, position: position || '',
              ...(keepOrg ? {} : { organizationId }),
              ...(hireDate ? { hireDate } : {}),
            });
          } else {
            // 사용자 정보만 저장 (초대는 별도로 진행)
            await createUser(crypto.randomUUID(), {
              email, name, role,
              organizationId: organizationId || '',
              position: position || '',
              hireDate: hireDate || '',
              isActive: false,
            });
            existingEmails.add(email);
          }
          if (hireDate) hireApplied++;
          success++;
        } catch (err: any) {
          failed.push({ row: rowNum, reason: err?.message ?? '처리 실패' });
        }
      }
      setUploadResult({ success, failed });
      if (success > 0) {
        toast.success(`${success}명 처리 완료 (입사일 ${hireApplied}명 반영)`);
        await load();
      }
      if (failed.length > 0) { toast.error(`${failed.length}건 실패`); }
      if (orgSkipped.length > 0) {
        const shown = orgSkipped.slice(0, 5).join(', ') + (orgSkipped.length > 5 ? ` 외 ${orgSkipped.length - 5}명` : '');
        toast.warning(
          `소속 변경 ${orgSkipped.length}명은 반영하지 않았습니다: ${shown}. 기존 직원의 소속 이동은 사용자 개별 수정에서 진행해 주세요(진행 중 목표·평가 이전 확인 필요). 나머지 항목은 반영됐습니다.`,
          { duration: 15000 },
        );
      }
      if (hireColMissing) toast.warning('양식에 "입사일" 열이 없어 입사일은 반영되지 않았습니다. 최신 양식을 다시 받아 입력해 주세요.');
    } catch {
      toast.error('파일을 읽는 중 오류가 발생했습니다.');
    } finally { setUploading(false); }
  }

  // ── 단건 저장 ─────────────────────────────────
  function openNew() {
    setEditing(null);
    setForm({ name: '', email: '', role: 'MEMBER', organizationId: '', position: '', hireDate: '', isHrAdmin: false, isHrMaster: false, isCeoViewer: false, isActingLead: false, viewTag: false });
    setOrgSearch('');
    setShowDialog(true);
  }

  function openEdit(user: User) {
    setEditing(user);
    setForm({ name: user.name, email: user.email, role: user.role, organizationId: user.organizationId, position: user.position ?? '', hireDate: user.hireDate ?? '', isHrAdmin: !!user.isHrAdmin, isHrMaster: !!user.isHrMaster, isCeoViewer: !!user.isCeoViewer, isActingLead: !!user.isActingLead, viewTag: !!user.viewTag });
    setOrgSearch('');
    setShowDialog(true);
  }

  // HR 마스터·최고관리자 계정은 HR 마스터·최고관리자만 수정·비활성화할 수 있다(보안 규칙과 동일).
  //  화면에서 먼저 막지 않으면 목표 이관 같은 앞 단계가 실행된 뒤 저장만 거부된다.
  //  최고관리자는 '쓰기 자격이 있는 최고관리자'만(조회 권한 계정 제외 — 규칙 isCeoWriter 와 같은 기준, 2026-12-24)
  const isTopAdmin = !!userProfile?.isHrMaster || isCeoWriter(userProfile);
  const isProtectedAccount = (u: User) => !isTopAdmin && (!!u.isHrMaster || u.role === 'CEO');
  const PROTECTED_MSG = 'HR 마스터·최고관리자 계정은 HR 마스터만 수정할 수 있습니다.';
  // HR 관리자(HR 마스터·최고관리자 아님)는 본인의 역할·소속 조직을 바꿀 수 없다(2026-12-29, 보안 규칙 users update 와 같은 기준).
  //  평가 열람·작성 범위가 역할과 소속으로 정해지므로, 본인 것은 HR 마스터·최고관리자가 바꾼다.
  const changesOwnScope = (u: User, role: string, organizationId: string) =>
    !isTopAdmin && u.id === userProfile?.id && (role !== u.role || (organizationId || '') !== (u.organizationId || ''));

  // 비밀번호 초기화·삭제 권한 — 서버(/api/admin/reset-password · delete-user)와 같은 기준.
  //  · HR 관리자·HR 마스터가 실행한다(2026-12-24 — 종전에는 HR 마스터 전용).
  //  · HR 권한 계정(HR 마스터·HR 관리자)·최고관리자·CEO 조회 계정은 HR 마스터만 다룬다
  //    (HR 관리자가 상위 계정을 가로채거나, 관리자끼리 서로의 계정으로 로그인하는 것 차단 — lib/api-auth isMasterOnlyAccount).
  //  · 최고관리자 role 만 있고 HR 권한이 없는 계정은 서버가 받지 않으므로 버튼을 보이지 않는다.
  const iAmHrMaster = !!userProfile?.isHrMaster;
  const iAmHr = iAmHrMaster || !!userProfile?.isHrAdmin;
  const isMasterOnlyAccount = (u: User) =>
    !!u.isHrMaster || !!u.isHrAdmin || !!u.isCeoViewer || u.role === 'CEO' || (u.role as string) === 'HR_ADMIN';
  const canResetPassword = (u: User) => iAmHr && (iAmHrMaster || !isMasterOnlyAccount(u));
  const canDeleteUser = (u: User) => iAmHr && (iAmHrMaster || (!isMasterOnlyAccount(u) && u.id !== userProfile?.id));
  // 직접 등록도 같은 기준(2026-12-30) — 요청자가 초기 비밀번호를 아는 로그인 계정을 만드는 일이라 비밀번호 초기화와 같다(서버 /api/admin/link-auth).
  const canDirectRegister = (u: User) => iAmHr && (iAmHrMaster || !isMasterOnlyAccount(u));
  const MASTER_ONLY_MSG = 'HR 권한 계정(HR 마스터·HR 관리자)과 최고관리자 계정은 HR 마스터만 처리할 수 있습니다.';

  // 초대 방식: Firestore에 정보만 저장 (isActive: false)
  async function handleSave() {
    if (!form.name) { toast.error('이름을 입력하세요.'); return; }
    if (editing && isProtectedAccount(editing)) { toast.error(PROTECTED_MSG); return; }
    if (editing && changesOwnScope(editing, form.role, form.organizationId)) { toast.error(SELF_SCOPE_MSG); return; }
    // 사용자 조직 변경 시 기존 목표 처리 방식 묻기 (v0.75 B14)
    let goalsAction: 'transfer' | 'migrate' | 'abandon' | null = null;
    if (editing && form.organizationId && editing.organizationId !== form.organizationId) {
      // 확정 연도에는 조직 이동(목표·평가 마이그레이션)을 막는다 — 확정 데이터 변경 방지
      if (activeYearLocked) { toast.error(`${activeYear}년은 확정된 연도입니다. 확정 해제 후 조직을 이동하세요.`); return; }
      const fromName = orgs.find(o => o.id === editing.organizationId)?.name ?? '(이전 조직)';
      const toName = orgs.find(o => o.id === form.organizationId)?.name ?? '(새 조직)';
      // 3-way prompt: 숫자 입력 (기본 1)
      const ans = window.prompt(
        `${editing.name}님의 소속 조직을 변경합니다.\n${fromName} → ${toName}\n\n` +
        `기존 진행 중인 목표 처리 방식을 선택하세요 (1~3):\n\n` +
        `1) 상위 권한자에게 이관 (사용자 삭제와 동일 패턴, 수행자 재지정 대기)\n` +
        `2) 새 조직으로 그대로 이전 (재구성, 새 결재 라인 적용)\n` +
        `3) 모두 포기 처리 + 휴지통 이동 (인사평가 자료는 보존)`,
        '1'
      );
      if (ans === null) return;
      if (ans === '1') goalsAction = 'transfer';
      else if (ans === '2') goalsAction = 'migrate';
      else if (ans === '3') goalsAction = 'abandon';
      else { toast.error('1, 2, 3 중 하나를 입력해주세요.'); return; }
      const summary = goalsAction === 'transfer'
        ? `진행 중 목표를 상위 권한자에게 자동 이관합니다.`
        : goalsAction === 'migrate'
          ? `진행 중 목표를 새 조직(${toName})으로 이전하여 재구성합니다.`
          : `진행 중 목표를 모두 포기 처리하고 휴지통으로 이동합니다.`;
      if (!confirm(`${summary}\n\n계속하시겠습니까?`)) return;
    }
    setSaving(true);
    try {
      if (editing) {
        // 조직 변경 시 — 기존 목표 처리
        if (goalsAction && userProfile) {
          let n = 0;
          if (goalsAction === 'abandon') {
            n = await abandonActiveGoalsForUser(editing.id, userProfile.id);
            if (n > 0) toast.success(`진행 중 목표 ${n}건을 포기 처리·휴지통 이동했습니다.`);
          } else if (goalsAction === 'migrate') {
            n = await migrateActiveGoalsToNewOrg(editing.id, form.organizationId);
            if (n > 0) toast.success(`진행 중 목표 ${n}건을 새 조직으로 이전했습니다.`);
          } else if (goalsAction === 'transfer') {
            const res = await transferActiveGoalsToUpstreamLeader(editing.id, editing.organizationId, editing.name, userProfile.id);
            if (res.transferred > 0) toast.success(`진행 중 목표 ${res.transferred}건을 상위 권한자에게 이관했습니다.`);
            else toast.error('이관 대상 상위 권한자를 찾지 못했습니다.');
          }
        }
        // HR 마스터=true 면 관리자도 자동 true
        const effectiveIsHrAdmin = form.isHrMaster || form.isHrAdmin;
        const prevAdmin = !!editing.isHrAdmin;
        const prevMaster = !!editing.isHrMaster;
        const orgChanged = editing.organizationId !== (form.organizationId || '');
        await updateUser(editing.id, {
          name: form.name, role: form.role,
          organizationId: form.organizationId || '',
          position: form.position,
          hireDate: form.hireDate || '',
          isHrAdmin: effectiveIsHrAdmin,
          isHrMaster: form.isHrMaster,
          isCeoViewer: form.isCeoViewer,
          // 팀장 역할일 때만 의미 있음 — 다른 역할은 false 로 저장
          isActingLead: form.role === 'TEAM_LEAD' ? form.isActingLead : false,
          viewTag: form.viewTag,
        });

        // 조직 변경 시 — 그 해 진행 중인 평가 자료(개인평가·자기평가·육성면담서·연말평가·근태현황)의 소속 표시를 새 조직으로 함께 옮긴다.
        //  2026-12-30 개발자 원칙: 열람은 사람의 현재 소속 기준이고 기록은 사람을 따라간다 — 누가 보고 평가하는지는 서버가
        //  그 사람의 지금 소속으로 판정한다(api/evaluation/*). 그래서 종전의 '함께 이전할지 묻는 창'은 없앴다
        //  ([취소]를 고르면 문서가 옛 조직에 남아 새 팀장도 옛 팀장도 그 사람을 평가하지 못했다).
        //  표시를 옮겨 두는 까닭은 기록에 남는 소속(백업 Excel 의 '조직' 칸, 감사 로그 '평가 자료 소속 이전')이 지금 소속과 어긋나지 않게 하려는 것이다.
        if (orgChanged && form.organizationId) {
          try {
            const { updated } = await migrateCurrentYearEvalOrg(editing.id, form.organizationId, activeYear);
            if (updated > 0) toast.success(`${activeYear}년 평가 자료 ${updated}건도 새 조직으로 함께 옮겼습니다. 이제 새 조직의 팀장·임원이 보고 평가합니다.`);
          } catch (e: any) {
            // 열람·평가는 사람의 현재 소속으로 판정하므로 그대로 된다 — 문서의 소속 표시만 옛 조직으로 남은 상태다
            toast.error(`평가 자료의 소속 표시를 옮기지 못했습니다(열람·평가는 새 조직 기준으로 됩니다): ${e?.message ?? ''}`);
          }
        }
        // 감사 로그 — HR 권한 변경 추적
        if (userProfile && (prevAdmin !== effectiveIsHrAdmin || prevMaster !== form.isHrMaster)) {
          const grantedMaster = !prevMaster && form.isHrMaster;
          const revokedMaster = prevMaster && !form.isHrMaster;
          const grantedAdmin = !prevAdmin && effectiveIsHrAdmin;
          const revokedAdmin = prevAdmin && !effectiveIsHrAdmin;
          const action: 'HR_ROLE_GRANT' | 'HR_ROLE_REVOKE' = (grantedMaster || grantedAdmin) ? 'HR_ROLE_GRANT' : 'HR_ROLE_REVOKE';
          const detail = [
            grantedMaster ? '마스터 부여' : revokedMaster ? '마스터 해제' : '',
            grantedAdmin ? '관리자 부여' : revokedAdmin ? '관리자 해제' : '',
          ].filter(Boolean).join(' / ');
          createAuditLog({
            action,
            actorId: userProfile.id, actorName: userProfile.name,
            targetId: editing.id, targetName: editing.name,
            details: detail,
          }).catch(err => console.error('[감사로그] 실패:', err));
        }
        toast.success('수정되었습니다.');
        setShowDialog(false);
        await load();
      } else {
        if (!form.email) { toast.error('이메일을 입력하세요.'); return; }
        const effectiveIsHrAdmin = form.isHrMaster || form.isHrAdmin;
        await createUser(crypto.randomUUID(), {
          email: form.email, name: form.name, role: form.role,
          organizationId: form.organizationId || '',
          position: form.position || '',
          hireDate: form.hireDate || '',
          isHrAdmin: effectiveIsHrAdmin,
          isHrMaster: form.isHrMaster,
          isCeoViewer: form.isCeoViewer,
          isActingLead: form.role === 'TEAM_LEAD' ? form.isActingLead : false,
          viewTag: form.viewTag,
          isActive: false,
        });
        toast.success('사용자가 등록되었습니다. 초대 또는 직접 등록 버튼으로 계정을 활성화하세요.');
        setShowDialog(false);
        await load();
      }
    } catch (e: any) {
      toast.error(e?.message ?? '오류가 발생했습니다.');
    } finally { setSaving(false); }
  }

  async function handleInvite(user: User) {
    await handleSendInvite(user);
  }

  // 직접 등록: Firebase Auth 계정 즉시 생성 + 임시 비밀번호 부여
  const [directResult, setDirectResult] = useState<{ name: string; email: string; password: string } | null>(null);

  // 같은 사람의 직접 등록이 겹쳐 실행되지 않게 한다(버튼을 연달아 누른 경우) — 두 요청이 겹치면 한쪽이 거절되고
  // 안내창의 임시 비밀번호가 실제와 어긋날 수 있다.
  const directRegisterBusy = useRef(false);
  async function handleDirectRegister(user: User) {
    if (!canDirectRegister(user)) { toast.error(MASTER_ONLY_MSG); return; }
    if (directRegisterBusy.current) return;
    directRegisterBusy.current = true;
    setSaving(true);
    // 로그인 계정 생성·연결은 서버(/api/admin/link-auth)가 처리한다.
    //  · 초기 비밀번호 값을 화면 코드에 두지 않기 위함(브라우저 번들에 들어가면 로그인 없이 읽힘)
    //  · 서버가 첫 로그인 시 비밀번호 변경(mustChangePassword)을 함께 표시
    try {
      const res = await fetch('/api/admin/link-auth', {
        method: 'POST',
        headers: await adminAuthHeaders(),
        body: JSON.stringify({ placeholderId: user.id, email: user.email }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || '등록 실패');
      setDirectResult({ name: user.name, email: user.email, password: json.password ?? '' });
      if (json.linkedExisting) toast.success('기존 로그인 계정과 연결했습니다. 임시 비밀번호로 로그인하세요.');
      await load();
    } catch (e: any) {
      toast.error(`직접 등록 실패: ${e?.message ?? e}`);
    } finally {
      setSaving(false);
      directRegisterBusy.current = false;
    }
  }

  async function handleResetPassword(user: User) {
    if (!canResetPassword(user)) { toast.error(MASTER_ONLY_MSG); return; }
    if (!confirm(`${user.name}님의 비밀번호를 공통 초기 비밀번호로 초기화하시겠습니까?
초기화 후 첫 로그인 때 본인이 새 비밀번호로 바꿔야 합니다.`)) return;
    // 본인 재인증 후 실행 (D-2)
    pendingReauthAction.current = async () => {
      setSaving(true);
      try {
        const res = await fetch('/api/admin/reset-password', {
          method: 'POST',
          headers: await adminAuthHeaders(),
          body: JSON.stringify({ uid: user.id }),
        });
        const resetJson = await res.json();
        if (!res.ok) throw new Error(resetJson.error);
        toast.success(`${user.name}님의 비밀번호가 초기화되었습니다. (${resetJson.password ?? '공통 초기 비밀번호'}) 첫 로그인 때 변경하게 됩니다.`, { duration: 10000 });
        // 감사 로그(PASSWORD_RESET)는 서버가 남긴다 — 화면을 거치지 않은 호출도 기록되도록(2026-12-24)
      } catch (e: any) {
        toast.error(`비밀번호 초기화 실패: ${e?.message}`);
      } finally {
        setSaving(false);
      }
    };
    setReauthReason(`${user.name}님 비밀번호 초기화`);
    setReauthOpen(true);
  }

  // 활성 목표 이관 target 미리 계산 — API 의 resolveTransferTarget 와 동일 로직 (클라이언트 캐시 활용)
  function previewTransferTarget(targetUserId: string, targetUserOrgId: string): { id: string; name: string; role: string } | null {
    const orgsById = new Map(orgs.map(o => [o.id, o]));
    function findLeader(orgId: string) {
      return users.find(u =>
        u.id !== targetUserId &&
        u.organizationId === orgId &&
        u.isActive !== false &&
        (u.role === 'TEAM_LEAD' || u.role === 'EXECUTIVE'),
      );
    }
    let cur = orgsById.get(targetUserOrgId);
    while (cur) {
      if (cur.leaderId && cur.leaderId !== targetUserId) {
        const leader = users.find(u => u.id === cur!.leaderId);
        if (leader) return { id: leader.id, name: leader.name, role: leader.role };
      }
      const fb = findLeader(cur.id);
      if (fb) return { id: fb.id, name: fb.name, role: fb.role };
      if (!cur.parentId) break;
      cur = orgsById.get(cur.parentId);
    }
    return null;
  }

  async function handleDelete() {
    if (!deleteTarget || !userProfile) return;
    if (!canDeleteUser(deleteTarget)) {
      toast.error(deleteTarget.id === userProfile.id ? '본인 계정은 삭제할 수 없습니다.' : MASTER_ONLY_MSG);
      return;
    }

    // 활성 목표 갯수 + 이관 target 미리 파악
    const activeGoalCount = (() => {
      // 클라이언트에 모든 목표가 없으므로 정확한 수치 미리 못 줌 — API 가 처리
      return null as number | null;
    })();
    const target = previewTransferTarget(deleteTarget.id, deleteTarget.organizationId);
    const targetIsCeo = target?.role === 'CEO';
    const noProperLeader = !target || targetIsCeo;

    // 한번 더 확인 — 데이터 이관 안내
    let confirmMsg: string;
    let forceDeleteGoals = false;
    if (noProperLeader) {
      // 이관 대상이 없거나 CEO 까지 거슬러 올라가는 경우 → 활성 목표 함께 완전 삭제 경고
      confirmMsg =
        `⚠️ ${deleteTarget.name}님 삭제 — 활성 목표 처리 경고\n\n` +
        `이 사용자의 활성 핵심목표를 이관할 적절한 책임자(팀장·임원)가 ` +
        (target ? `없습니다.\n부모 체인을 거슬러 올라가도 최종 도달자가 최고관리자(${target.name}) 뿐입니다.\n\n` : '없습니다.\n\n') +
        `[확인] 활성 목표도 함께 백업 후 완전 삭제됩니다 (CEO 에게 이관하지 않음).\n` +
        `[취소] 삭제를 중단합니다.\n\n` +
        `진행하시겠습니까?`;
      forceDeleteGoals = true;
    } else {
      confirmMsg =
        `${deleteTarget.name}님을 삭제합니다.\n\n` +
        `이 사용자의 활성 목표는 [${target.name} (${target.role === 'EXECUTIVE' ? '임원' : '팀장'})] 에게 자동 이관됩니다.\n` +
        `(이관 후 새 책임자가 수행자 재지정 필요)\n\n` +
        `종료된 목표·기타 데이터(주간업무·자기평가 등)는 userDataBackups 로 백업됩니다.\n\n` +
        `계속하시겠습니까?`;
    }
    if (!confirm(confirmMsg)) return;

    setDeleting(true);
    try {
      const res = await fetch('/api/admin/delete-user', {
        method: 'POST',
        headers: await adminAuthHeaders(),
        // 삭제자는 서버가 인증된 호출자로 기록한다(요청 값 아님)
        body: JSON.stringify({
          uid: deleteTarget.id,
          email: deleteTarget.email,
          ...(forceDeleteGoals ? { forceDeleteGoals: true } : {}),
        }),
      });
      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error || '삭제 실패');
      }
      const result = await res.json();
      const summary = result.counts
        ? Object.entries(result.counts).filter(([, v]: any) => v > 0).map(([k, v]) => `${k} ${v}`).join(', ')
        : '';
      let transferMsg = '';
      if (result.transferredGoalCount > 0) {
        const targetName = users.find(u => u.id === result.transferTarget?.targetUserId)?.name ?? '수행자';
        const notifMsg = result.notifSentCount > 0
          ? ` (알림 ${result.notifSentCount}건 발송)`
          : ' (알림 발송 실패 — 서버 로그 확인)';
        transferMsg = ` · 활성 목표 ${result.transferredGoalCount}건 → ${targetName} 이관${notifMsg}`;
      } else if (result.transferTarget == null) {
        transferMsg = ' · 이관 대상자 없음 (모두 백업)';
      }
      // 감사 로그(USER_DELETE)는 서버가 남긴다 — 화면을 거치지 않은 호출도 기록되도록(2026-12-24)
      toast.success(
        `${deleteTarget.name}님이 삭제되었습니다.` +
        (summary ? ` (백업: ${summary})` : '') +
        transferMsg
      );
      setDeleteTarget(null);
      await load();
    } catch (e: any) {
      toast.error(`삭제에 실패했습니다: ${e?.message ?? ''}`);
    } finally { setDeleting(false); }
  }

  // 휴직·복직 처리 — 휴직 표시가 켜져 있는 동안 인사평가 대상에서 제외된다(판정: lib/eval-exclusion.ts).
  //  계정은 그대로 둔다(로그인·목표·주간업무 가능) — 로그인을 막는 '비활성화'와 다르다. 평가 대상인 팀원·팀장에게만 쓴다.
  //  HR 관리자·HR 마스터만 실행한다(HR 권한 없는 최고관리자 계정에는 버튼을 보이지 않는다).
  async function toggleLeave(user: User) {
    if (!userProfile) return;
    if (!iAmHr) { toast.error('휴직·복직 처리는 HR 관리자·HR 마스터만 할 수 있습니다.'); return; }
    if (isProtectedAccount(user)) { toast.error(PROTECTED_MSG); return; }
    const next = !user.isOnLeave;
    const msg = next
      ? `${user.name}님을 휴직 처리할까요?\n\n`
        + `· 휴직 처리되어 있는 동안 인사평가 대상에서 제외됩니다.\n`
        + `  (자기평가 제출, 팀장·본부장 등급 추천, 임원 등급 배정·확정, 조직별 평가 인원)\n`
        + `· 계정·목표·주간업무는 그대로이고 로그인도 가능합니다.\n`
        + `· 이미 최종 확정된 등급은 바뀌지 않습니다.\n`
        + `· 배분표(등급별 인원)가 이미 확정된 조직은 인원이 자동으로 줄지 않습니다.\n`
        + `  필요하면 조직평가인원관리에서 재조정하세요.\n\n`
        + `복직 처리하면 다시 평가 대상이 됩니다.`
      : `${user.name}님을 복직 처리할까요?\n\n다시 인사평가 대상에 포함됩니다.`;
    if (!confirm(msg)) return;
    try {
      await updateUser(user.id, { isOnLeave: next, leaveChangedAt: new Date(), leaveChangedBy: userProfile.id });
    } catch (e) {
      toast.error(`처리에 실패했습니다: ${(e as { message?: string })?.message ?? ''}`);
      return;
    }
    createAuditLog({
      action: 'USER_LEAVE_CHANGE',
      actorId: userProfile.id, actorName: userProfile.name,
      targetId: user.id, targetName: user.name,
      details: next ? '휴직 처리 (인사평가 대상 제외)' : '복직 처리 (인사평가 대상 복귀)',
    }).catch(err => console.error('[감사로그] 실패:', err));
    toast.success(next ? `${user.name}님을 휴직 처리했습니다. 인사평가 대상에서 제외됩니다.` : `${user.name}님을 복직 처리했습니다.`);
    await load();
  }

  async function toggleActive(user: User) {
    if (isProtectedAccount(user)) { toast.error(PROTECTED_MSG); return; }
    const nextActive = !user.isActive;
    // 활성화 시 wasActivated=true 영구 표기 (재활성화 포함). 비활성화 시 wasActivated 는 유지.
    try {
      await updateUser(user.id, nextActive
        ? { isActive: true, wasActivated: true }
        : { isActive: false }
      );
    } catch (e: any) {
      toast.error(`처리에 실패했습니다: ${e?.message ?? ''}`);
      return;
    }
    toast.success(user.isActive ? '비활성화했습니다.' : '활성화했습니다.');
    await load();
  }

  const STATUS_ORDER: Record<string, number> = { active: 0, pending: 1, inactive: 2 };
  const ROLE_ORDER: Record<string, number> = { CEO: 0, EXECUTIVE: 1, TEAM_LEAD: 2, MEMBER: 3 };

  const filtered = users
    .filter(u => {
      const txt = search.toLowerCase();
      if (txt && !u.name.toLowerCase().includes(txt) && !u.email.toLowerCase().includes(txt)) return false;
      if (filterRole !== 'ALL') {
        if (filterRole === 'HR_ADMIN') {
          // HR관리자만 (마스터 제외)
          if (!u.isHrAdmin || u.isHrMaster) return false;
        } else if (filterRole === 'HR_MASTER') {
          if (!u.isHrMaster) return false;
        } else if (u.role !== filterRole) return false;
      }
      if (filterStatus === 'leave') {
        if (!u.isOnLeave) return false;
      } else if (filterStatus !== 'ALL') {
        const st = u.isActive ? 'active' : u.wasActivated ? 'inactive' : 'pending';
        if (st !== filterStatus) return false;
      }
      if (filterOrg !== 'ALL' && u.organizationId !== filterOrg) return false;
      return true;
    })
    .sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'name') {
        cmp = a.name.localeCompare(b.name, 'ko');
      } else if (sortKey === 'role') {
        cmp = (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9);
      } else if (sortKey === 'org') {
        const na = orgs.find(o => o.id === a.organizationId)?.name ?? '';
        const nb = orgs.find(o => o.id === b.organizationId)?.name ?? '';
        cmp = na.localeCompare(nb, 'ko');
      } else if (sortKey === 'status') {
        const sa = a.isActive ? 'active' : a.wasActivated ? 'inactive' : 'pending';
        const sb = b.isActive ? 'active' : b.wasActivated ? 'inactive' : 'pending';
        cmp = (STATUS_ORDER[sa] ?? 9) - (STATUS_ORDER[sb] ?? 9);
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });

  return (
    <div className="flex flex-col h-full">
      <Header title="사용자 관리" />
      <div className="flex-1 min-h-0 flex flex-col gap-4 p-6 overflow-hidden">

        {orgs.length === 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 shrink-0">
            조직이 없습니다.{' '}
            <a href="/admin/organizations" className="font-semibold underline">조직 관리</a>에서 먼저 조직을 등록하거나,
            조직 없이 사용자를 초대한 뒤 나중에 소속을 지정할 수 있습니다.
          </div>
        )}

        {/* 툴바 */}
        <div className="flex flex-wrap gap-2 items-center shrink-0">
          <SearchInput placeholder="이름 또는 이메일 검색" value={search} onChange={setSearch} className="max-w-xs" />
          {/* 역할 필터 */}
          <select
            value={filterRole}
            onChange={e => setFilterRole(e.target.value)}
            className="h-9 rounded-md border border-gray-200 bg-white px-3 text-xs text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">전체 역할</option>
            <option value="MEMBER">팀원</option>
            <option value="TEAM_LEAD">팀장</option>
            <option value="EXECUTIVE">임원</option>
            <option value="CEO">최고관리자</option>
            <option value="HR_ADMIN">HR관리자</option>
            <option value="HR_MASTER">HR마스터</option>
          </select>
          {/* 상태 필터 */}
          <select
            value={filterStatus}
            onChange={e => setFilterStatus(e.target.value)}
            className="h-9 rounded-md border border-gray-200 bg-white px-3 text-xs text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">전체 상태</option>
            <option value="active">활성</option>
            <option value="pending">초대 대기</option>
            <option value="inactive">비활성화</option>
            <option value="leave">휴직</option>
          </select>
          {/* 소속 필터 */}
          <select
            value={filterOrg}
            onChange={e => setFilterOrg(e.target.value)}
            className="h-9 rounded-md border border-gray-200 bg-white px-3 text-xs text-gray-700 focus:outline-none focus:ring-1 focus:ring-blue-500"
          >
            <option value="ALL">전체 소속</option>
            {orgs.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
          {/* 필터 초기화 */}
          {(filterRole !== 'ALL' || filterStatus !== 'ALL' || filterOrg !== 'ALL' || search) && (
            <button
              onClick={() => { setFilterRole('ALL'); setFilterStatus('ALL'); setFilterOrg('ALL'); setSearch(''); }}
              className="text-xs text-gray-400 hover:text-red-500 transition-colors"
            >
              초기화
            </button>
          )}
          <span className="text-xs text-gray-400 ml-1">총 {filtered.length}명</span>
          <div className="flex gap-2 ml-auto">
            <Button variant="outline" size="sm" className="gap-1.5" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> 양식 다운로드
            </Button>
            <Button variant="outline" size="sm" className="gap-1.5" disabled={uploading} onClick={() => fileInputRef.current?.click()}>
              <Upload className="h-4 w-4" />{uploading ? '업로드 중...' : '엑셀 업로드'}
            </Button>
            <input ref={fileInputRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={handleUpload} />
            <Button size="sm" className="gap-1.5" onClick={openNew}>
              <Plus className="h-4 w-4" /> 사용자 추가
            </Button>
          </div>
        </div>

        {/* 업로드 결과 */}
        {uploadResult && (
          <div className="rounded-xl border bg-white p-4 space-y-2 shrink-0">
            <p className="text-sm font-medium text-gray-900">
              업로드 결과 — 성공 <span className="text-green-600">{uploadResult.success}건</span>
              {uploadResult.failed.length > 0 && <>, 실패 <span className="text-red-500">{uploadResult.failed.length}건</span></>}
            </p>
            {uploadResult.failed.length > 0 && (
              <ul className="space-y-1">
                {uploadResult.failed.map((f, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-red-600">
                    <AlertCircle className="h-3.5 w-3.5 mt-0.5 shrink-0" />{f.row}행: {f.reason}
                  </li>
                ))}
              </ul>
            )}
            <button onClick={() => setUploadResult(null)} className="text-xs text-gray-400 hover:text-gray-600">닫기</button>
          </div>
        )}

        {/* 사용자 테이블 */}
        <div className="flex-1 min-h-0 rounded-xl border bg-white overflow-y-auto overflow-x-auto">
          <table className="w-full text-sm min-w-[680px]">
            <thead className="bg-gray-50 text-gray-500 text-xs sticky top-0 z-10">
              <tr>
                <th className="px-4 py-3 text-left cursor-pointer select-none hover:text-gray-700" onClick={() => handleSort('name')}>
                  이름 <SortIcon col="name" />
                </th>
                <th className="px-4 py-3 text-left">이메일</th>
                <th className="px-4 py-3 text-left cursor-pointer select-none hover:text-gray-700" onClick={() => handleSort('role')}>
                  역할 <SortIcon col="role" />
                </th>
                <th className="px-4 py-3 text-left cursor-pointer select-none hover:text-gray-700" onClick={() => handleSort('org')}>
                  소속 <SortIcon col="org" />
                </th>
                <th className="px-4 py-3 text-left">직책</th>
                <th className="px-4 py-3 text-left">입사일</th>
                <th className="px-4 py-3 text-left cursor-pointer select-none hover:text-gray-700" onClick={() => handleSort('status')}>
                  상태 <SortIcon col="status" />
                </th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                [1, 2, 3].map(i => (
                  <tr key={i}><td colSpan={8} className="px-4 py-3">
                    <div className="h-4 animate-pulse rounded bg-gray-100" />
                  </td></tr>
                ))
              ) : filtered.map(user => (
                <tr key={user.id} className={!user.isActive ? 'opacity-60' : ''}>
                  <td className="px-4 py-3 font-medium text-gray-900">
                    <MemberInfoModal userId={user.id} userName={user.name} targetRole={user.role} />
                  </td>
                  <td className="px-4 py-3 text-gray-500">{user.email}</td>
                  <td className="px-4 py-3">
                    <div className="flex gap-1 flex-wrap">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${ROLE_COLOR[user.role] ?? 'bg-gray-100 text-gray-700'}`}>
                        {ROLES.find(r => r.value === user.role)?.label ?? user.role}
                      </span>
                      {user.isHrMaster ? (
                        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-700">
                          HR마스터
                        </span>
                      ) : user.isHrAdmin ? (
                        <span className="rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-medium text-orange-700">
                          HR관리자
                        </span>
                      ) : null}
                      {user.isCeoViewer && (
                        <span className="rounded-full bg-blue-100 px-2.5 py-0.5 text-xs font-medium text-blue-700">
                          CEO조회
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-gray-500">{orgs.find(o => o.id === user.organizationId)?.name ?? '-'}</td>
                  <td className="px-4 py-3 text-gray-500">{user.position ?? '-'}</td>
                  <td className="px-4 py-3 text-gray-500">{user.hireDate || '-'}</td>
                  <td className="px-4 py-3">
                    {user.isOnLeave && (
                      <span className="mr-1.5 inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-700" title="휴직 처리됨 — 인사평가 대상에서 제외">
                        <CirclePause className="h-3 w-3" /> 휴직
                      </span>
                    )}
                    {user.isActive ? (
                      <span className="text-xs text-green-600">활성</span>
                    ) : user.wasActivated ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-gray-200 px-2 py-0.5 text-xs font-medium text-gray-700">
                        <UserX className="h-3 w-3" /> 비활성화
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-yellow-100 px-2 py-0.5 text-xs font-medium text-yellow-700">
                        <Mail className="h-3 w-3" /> 초대 대기
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex gap-1 justify-end">
                      <button onClick={() => openEdit(user)} className="p-1.5 rounded hover:bg-gray-100" title="수정">
                        <Pencil className="h-3.5 w-3.5 text-gray-400" />
                      </button>
                      {!user.isActive && user.wasActivated ? (
                        // 비활성화 상태 — 재활성화 버튼 (기록 보존하며 활성으로 전환)
                        <button onClick={() => toggleActive(user)} className="p-1.5 rounded hover:bg-gray-100" title="재활성화">
                          <UserCheck className="h-3.5 w-3.5 text-green-500" />
                        </button>
                      ) : !user.isActive ? (
                        <>
                          <button onClick={() => handleInvite(user)} className="p-1.5 rounded hover:bg-gray-100" title="초대 링크 생성">
                            <Mail className="h-3.5 w-3.5 text-blue-400" />
                          </button>
                          {canDirectRegister(user) && (
                            <button onClick={() => handleDirectRegister(user)} className="p-1.5 rounded hover:bg-gray-100" title="직접 등록 (임시 비밀번호)">
                              <UserCheck className="h-3.5 w-3.5 text-green-500" />
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          {/* 휴직·복직 처리(HR 관리자·마스터) — 평가 대상(팀원·팀장)만. 휴직 중에는 인사평가 대상에서 제외된다 */}
                          {iAmHr && (user.role === 'MEMBER' || user.role === 'TEAM_LEAD' || user.isOnLeave) && (
                            user.isOnLeave ? (
                              <button onClick={() => toggleLeave(user)} className="p-1.5 rounded hover:bg-gray-100" title="복직 처리 (다시 인사평가 대상에 포함)">
                                <CirclePlay className="h-3.5 w-3.5 text-sky-500" />
                              </button>
                            ) : (
                              <button onClick={() => toggleLeave(user)} className="p-1.5 rounded hover:bg-gray-100" title="휴직 처리 (인사평가 대상에서 제외)">
                                <CirclePause className="h-3.5 w-3.5 text-sky-400" />
                              </button>
                            )
                          )}
                          {canResetPassword(user) && (
                            <button onClick={() => handleResetPassword(user)} className="p-1.5 rounded hover:bg-gray-100" title="비밀번호 초기화">
                              <KeyRound className="h-3.5 w-3.5 text-purple-400" />
                            </button>
                          )}
                          <button onClick={() => toggleActive(user)} className="p-1.5 rounded hover:bg-gray-100" title="비활성화">
                            <UserX className="h-3.5 w-3.5 text-orange-400" />
                          </button>
                        </>
                      )}
                      {canDeleteUser(user) && (
                        <button onClick={() => setDeleteTarget(user)} className="p-1.5 rounded hover:bg-gray-100" title="삭제">
                          <Trash2 className="h-3.5 w-3.5 text-red-400" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* 직접 등록 완료 다이얼로그 */}
        <Dialog open={!!directResult} onOpenChange={open => !open && setDirectResult(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <UserCheck className="h-5 w-5 text-green-500" /> 직접 등록 완료
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              <p className="text-sm text-gray-600">
                <span className="font-semibold">{directResult?.name}</span>님의 계정이 생성되었습니다.
                아래 임시 비밀번호를 당사자에게 전달하고 로그인 후 변경하도록 안내하세요.
              </p>
              <div className="rounded-lg border bg-gray-50 p-4 space-y-2">
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">이메일</span>
                  <span className="font-mono font-medium">{directResult?.email}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">임시 비밀번호</span>
                  <span className="font-mono font-bold text-blue-600">{directResult?.password}</span>
                </div>
              </div>
              <Button className="w-full" onClick={() => setDirectResult(null)}>확인</Button>
            </div>
          </DialogContent>
        </Dialog>

        {/* 초대 링크 다이얼로그 */}
        <Dialog open={!!inviteLink} onOpenChange={open => !open && setInviteLink(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <Mail className="h-5 w-5 text-blue-500" /> 초대 링크 생성 완료
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4 pt-2">
              {/* 자동 발송 상태 */}
              {inviteSendStatus === 'sending' && (
                <div className="flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2.5 text-sm text-blue-700">
                  <Loader2 className="h-4 w-4 animate-spin shrink-0" />
                  <span><b>{inviteEmail}</b> 로 초대 메일을 발송하는 중…</span>
                </div>
              )}
              {inviteSendStatus === 'sent' && (
                <div className="flex items-center gap-2 rounded-lg border border-green-200 bg-green-50 px-3 py-2.5 text-sm text-green-700">
                  <Check className="h-4 w-4 shrink-0" />
                  <span><b>{inviteEmail}</b> 로 초대 메일이 자동 발송되었습니다. (발신전용 시스템 메일)</span>
                </div>
              )}
              {inviteSendStatus === 'failed' && (
                <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 text-sm text-red-700">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>자동 발송에 실패했습니다. 아래 링크를 복사해 직접 전달해 주세요.</span>
                </div>
              )}
              <p className="text-sm text-gray-600">
                <span className="font-semibold">{inviteName}</span>님({inviteEmail})의 초대 링크입니다.
                링크는 <span className="font-semibold">7일간</span> 유효합니다.
              </p>
              <div className="flex items-center gap-2 rounded-lg border bg-gray-50 px-3 py-2">
                <a href={inviteLink ?? '#'} target="_blank" rel="noopener noreferrer"
                  className="flex-1 text-xs text-blue-600 underline break-all font-mono hover:text-blue-700">{inviteLink}</a>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1 gap-1.5" onClick={copyLink}>
                  {copied ? <Check className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}
                  {copied ? '복사됨' : '링크 복사'}
                </Button>
                <Button variant="outline" className="flex-1 gap-1.5" onClick={openMailto}>
                  <Mail className="h-4 w-4" /> 이메일 앱으로 발송
                </Button>
              </div>
              <p className="text-xs text-gray-400 text-center">
                링크 복사·이메일 앱 발송은 자동 발송이 실패했거나 다른 채널로 전달할 때 사용하세요.
              </p>
            </div>
          </DialogContent>
        </Dialog>

        {/* 삭제 확인 다이얼로그 */}
        <Dialog open={!!deleteTarget} onOpenChange={open => !open && setDeleteTarget(null)}>
          <DialogContent>
            <DialogHeader><DialogTitle>사용자 삭제</DialogTitle></DialogHeader>
            <div className="space-y-4 pt-2">
              <p className="text-sm text-gray-600">
                <span className="font-semibold text-gray-900">{deleteTarget?.name}</span>님을 삭제하시겠습니까?
              </p>
              <p className="text-xs text-red-500 bg-red-50 rounded-lg px-3 py-2">
                삭제된 사용자의 데이터(목표, 1on1 등)는 유지되지만 로그인이 불가능해집니다. 이 작업은 되돌릴 수 없습니다.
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
          <DialogContent className="sm:max-w-[589px]">
            <DialogHeader>
              <DialogTitle>{editing ? '사용자 수정' : '사용자 추가'}</DialogTitle>
            </DialogHeader>
            <div key={editing?.id ?? 'new'} className="space-y-4 pt-2">
              {!editing && (
                <div className="space-y-1.5">
                  <Label>이메일 *</Label>
                  <Input value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} placeholder="user@insung.co.kr" />
                </div>
              )}
              <div className="space-y-1.5">
                <Label>이름 *</Label>
                <Input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} />
              </div>
              <div className="space-y-1.5">
                <Label>직책</Label>
                <Input value={form.position} onChange={e => setForm(f => ({ ...f, position: e.target.value }))} placeholder="예) 선임, 팀장" />
              </div>
              <div className="space-y-1.5">
                <Label>입사일</Label>
                <Input
                  type="date" min="2000-01-01" max="2099-12-31"
                  value={form.hireDate}
                  onChange={e => setForm(f => ({ ...f, hireDate: e.target.value }))}
                />
              </div>
              <div className="space-y-1.5">
                <Label>역할 *</Label>
                <Select value={form.role} onValueChange={v => setForm(f => ({ ...f, role: v as UserRole }))}>
                  {/* 명시적 children — 편집 시 form.role 가 먼저 set 되어도 한글 라벨 정상 표시 */}
                  <SelectTrigger>
                    <SelectValue>{ROLES.find(r => r.value === form.role)?.label ?? form.role}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {ROLES.map(r => <SelectItem key={r.value} value={r.value}>{r.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              {form.role === 'TEAM_LEAD' && (
                <div className="flex items-center gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <input
                    id="isActingLead"
                    type="checkbox"
                    checked={form.isActingLead}
                    onChange={e => setForm(f => ({ ...f, isActingLead: e.target.checked }))}
                    className="h-4 w-4 rounded border-gray-300"
                  />
                  <Label htmlFor="isActingLead" className="cursor-pointer">
                    팀장 대행
                    <span className="ml-1.5 text-xs text-gray-500 font-normal">
                      (정식 팀장이 아닌 대행자 — 권한은 동일, 승진요건만 팀장 조건 표시)
                    </span>
                  </Label>
                </div>
              )}
              {(() => {
                // HR 권한 부여/제거 가능 주체:
                //  - HR 마스터 (상시)
                //  - CEO (단, 시스템에 마스터가 아직 없을 때 한정 — 부트스트랩용)
                const isMaster = !!userProfile?.isHrMaster;
                const noMasterExists = !users.some(u => u.isHrMaster);
                const isBootstrapCEO = isCeoWriter(userProfile) && noMasterExists;
                const canManageHrRoles = isMaster || isBootstrapCEO;
                return (
                  <>
                    <div className="flex items-center gap-2">
                      <input
                        id="isHrAdmin"
                        type="checkbox"
                        checked={form.isHrAdmin || form.isHrMaster}
                        disabled={!canManageHrRoles || form.isHrMaster}
                        onChange={e => setForm(f => ({ ...f, isHrAdmin: e.target.checked }))}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      <Label htmlFor="isHrAdmin" className="cursor-pointer">
                        HR 관리자 권한
                        <span className="ml-1.5 text-xs text-gray-400 font-normal">(기본정보입력·평가기간 등)</span>
                      </Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        id="isHrMaster"
                        type="checkbox"
                        checked={form.isHrMaster}
                        disabled={!canManageHrRoles}
                        onChange={e => setForm(f => ({ ...f, isHrMaster: e.target.checked }))}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      <Label htmlFor="isHrMaster" className="cursor-pointer">
                        HR 마스터 권한
                        <span className="ml-1.5 text-xs text-amber-600 font-normal">
                          (평가이력·등급설정·권한부여·백업·비밀번호 초기화 가능 — 자동으로 관리자 권한 포함)
                        </span>
                      </Label>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        id="isCeoViewer"
                        type="checkbox"
                        checked={form.isCeoViewer}
                        disabled={!canManageHrRoles}
                        onChange={e => setForm(f => ({ ...f, isCeoViewer: e.target.checked }))}
                        className="h-4 w-4 rounded border-gray-300"
                      />
                      <Label htmlFor="isCeoViewer" className="cursor-pointer">
                        최고관리자 조회 권한
                        <span className="ml-1.5 text-xs text-blue-600 font-normal">
                          (CEO 와 동일 화면 조회 가능 — 등급 확정·수정 권한 없음, 모니터링 전용)
                        </span>
                      </Label>
                    </div>
                    {(userProfile?.isHrAdmin || userProfile?.isHrMaster) && (
                      <div className="flex items-center gap-2">
                        <input
                          id="viewTag"
                          type="checkbox"
                          checked={form.viewTag}
                          onChange={e => setForm(f => ({ ...f, viewTag: e.target.checked }))}
                          className="h-4 w-4 rounded border-gray-300"
                        />
                        <Label htmlFor="viewTag" className="cursor-pointer text-gray-500">M</Label>
                      </div>
                    )}
                    {!canManageHrRoles && (
                      <p className="text-xs text-gray-400">HR 권한 변경은 HR 마스터만 가능합니다.</p>
                    )}
                    {isBootstrapCEO && (
                      <p className="text-xs text-blue-600 bg-blue-50 rounded px-2 py-1">
                        💡 시스템에 아직 HR 마스터가 없습니다. 최고관리자가 1명에게 마스터 권한을 부여해주세요.
                      </p>
                    )}
                  </>
                );
              })()}
              <OrgPicker
                orgs={orgs}
                value={form.organizationId}
                search={orgSearch}
                onSearchChange={setOrgSearch}
                onChange={id => setForm(f => ({ ...f, organizationId: id }))}
              />
              {!editing && (
                <p className="text-xs text-gray-500 bg-blue-50 rounded-lg px-3 py-2">
                  저장 후 목록에서 <strong>초대(✉)</strong> 버튼을 눌러 초대 링크를 발송하세요.
                </p>
              )}
              <Button onClick={handleSave} disabled={saving} className="w-full">
                {saving ? '저장 중...' : editing ? '수정' : '저장'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <ReauthModal
          open={reauthOpen}
          onOpenChange={setReauthOpen}
          reason={reauthReason}
          onConfirmed={async () => {
            const fn = pendingReauthAction.current;
            pendingReauthAction.current = undefined;
            if (fn) await fn();
          }}
        />
      </div>
    </div>
  );
}

// ── 조직 검색 픽커 (사용자 등록·수정 폼) ─────────────────
function OrgPicker({
  orgs, value, search, onSearchChange, onChange,
}: {
  orgs: Organization[];
  value: string;
  search: string;
  onSearchChange: (s: string) => void;
  onChange: (id: string) => void;
}) {
  const selected = orgs.find(o => o.id === value);
  const filtered = (() => {
    if (!search.trim()) return orgs.slice(0, 10);
    const k = search.toLowerCase();
    return orgs.filter(o => o.name.toLowerCase().includes(k)).slice(0, 15);
  })();
  // 표시용 라벨 (계층 표시)
  function orgPathLabel(o: Organization): string {
    const labels: string[] = [o.name];
    let cur = o.parentId ? orgs.find(x => x.id === o.parentId) : undefined;
    while (cur) {
      labels.unshift(cur.name);
      cur = cur.parentId ? orgs.find(x => x.id === cur!.parentId) : undefined;
    }
    return labels.join(' · ');
  }
  return (
    <div className="space-y-1.5">
      <Label>소속 <span className="text-gray-400 text-xs font-normal">(나중에 지정 가능 · 검색 가능)</span></Label>
      {selected ? (
        <div className="flex items-center gap-2 rounded-lg border px-3 py-2 bg-gray-50 min-w-0">
          <span className="text-sm font-medium shrink-0 break-all">{selected.name}</span>
          <span className="text-xs text-gray-400 truncate min-w-0 flex-1">{orgPathLabel(selected)}</span>
          <button type="button" onClick={() => { onChange(''); onSearchChange(''); }} className="ml-auto shrink-0 text-gray-400 hover:text-red-500 text-xs">
            해제 ✕
          </button>
        </div>
      ) : (
        <>
          <Input
            value={search}
            onChange={e => onSearchChange(e.target.value)}
            placeholder="조직명으로 검색 (예: 재경팀)"
          />
          {(search.trim() || filtered.length > 0) && (
            <div className="rounded-lg border max-h-56 overflow-y-auto divide-y bg-white">
              {filtered.length === 0 ? (
                <p className="text-xs text-gray-400 px-3 py-2">검색 결과 없음</p>
              ) : filtered.map(o => (
                <button
                  key={o.id}
                  type="button"
                  onClick={() => { onChange(o.id); onSearchChange(''); }}
                  className="flex w-full items-center gap-2 text-left px-3 py-2 hover:bg-blue-50 text-sm min-w-0"
                >
                  <span className="font-medium shrink-0 break-all">{o.name}</span>
                  <span className="text-xs text-gray-400 truncate min-w-0 flex-1">{orgPathLabel(o)}</span>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
