'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  LayoutDashboard,
  Target,
  TrendingUp,
  Users,
  BarChart3,
  Settings,
  Building2,
  CheckSquare,
  Star,
  Flag,
  LogOut,
  MessageSquareHeart,
  Bell,
  BellRing,
  Trophy,
  CalendarClock,
  HardDrive,
  ClipboardList,
  ClipboardCheck,
  Lightbulb,
  ShieldCheck,
  ShieldAlert,
  FileText,
  Sparkles,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/AuthContext';
import { useActiveYear } from '@/contexts/ActiveYearContext';
import { signOut } from '@/lib/auth';
import {
  getUnreadNotificationCount,
  getOrganizations, getAllUsers, getPendingGoalsByOrganizations, getPendingWeightChangeRequestsForApprover,
  getAnnouncements, getTeamWeeklyTask, hasNewCompletedGoalsSince, hasNewFormSubmissionsSince,
} from '@/lib/firestore';
import type { UserRole } from '@/types';
import { filterMyActionableGoals, type EffectiveEvalRole } from '@/lib/approval-filters';
import { getSimplePlanSummary } from '@/lib/simple-eval-client';
import { canViewAllSimpleEval } from '@/lib/simple-eval';

// 사이드바 배지용 ISO 주차 (tasks 페이지와 동일 규칙)
function sidebarISOWeek(date: Date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return { year: d.getUTCFullYear(), week: Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7) };
}

interface NavItem {
  label: string;
  href: string;
  icon: React.ReactNode;
  roles?: UserRole[];
  requireHrAdmin?: boolean;
  requireHrMaster?: boolean;  // HR 마스터 전용 메뉴 (평가이력·조직평가인원·등급설정 등)
  /** 조직 체인 기반 유효 평가 권한으로 필터 (있으면 roles 대신 이쪽 우선) */
  evalRoles?: EffectiveEvalRole[];
  /** 평가 단위(부문/지정 본부) 리더면 추가 노출 — 본부 임원의 평가등급확정 진입용 */
  showIfLeadsEvalUnit?: boolean;
  /** 평가 단위 리더면 숨김 — 본부 임원은 '인사평가(2차 의견)' 대신 평가등급확정에서 확정하므로 중복 제거 */
  hideIfLeadsEvalUnit?: boolean;
  /** 간편평가 대상자에게는 숨김 — 핵심목표·주간업무보고·자기평가·평가결과 확인을 쓰지 않는다 (lib/simple-eval.ts) */
  hideForSimpleEvalTarget?: boolean;
  /**
   * 간편평가 대상자 가운데 표준 조직을 맡고 있지 않은 사람에게는 숨김 — 책임자용 표준 메뉴(승인 대기함·인사평가·평가등급확정).
   * 표준 조직도 함께 맡은 겸직자에게는 그대로 보인다 (lib/simple-eval.ts hidesStandardLeadMenus)
   */
  hideForSimpleEvalLead?: boolean;
  /** 간편평가 메뉴(업무목표계획서) — 대상자와 간편평가 범위 조직의 책임자에게만. 전체 조회는 '간편평가조직'이다 */
  simpleEvalMenu?: boolean;
  /** 간편평가조직 메뉴 — 전체 열람 자격(HR 마스터·HR 관리자·최고관리자 — lib/simple-eval.ts canViewAllSimpleEval)이 있고, 간편평가로 지정된 조직이 있을 때만 */
  simpleEvalOverviewMenu?: boolean;
  exact?: boolean;
  group?: string;
}

const navItems: NavItem[] = [
  // ── 1. 대시보드 ──────────────────────────────
  {
    label: '대시보드',
    href: '/dashboard',
    icon: <LayoutDashboard className="h-5 w-5" />,
  },
  // ── 2. 알림 ─────────────────────────────────
  {
    label: '알림',
    href: '/notifications',
    icon: <BellRing className="h-5 w-5" />,
  },
  // ── 3. 공지사항 ──────────────────────────────
  {
    label: '공지사항',
    href: '/announcements',
    icon: <Bell className="h-5 w-5" />,
  },
  // ── 4-0. 업무목표계획서 (간편평가 조직 전용 — 핵심목표관리 자리) ────────────
  {
    label: '업무목표계획서',
    href: '/simple-plan',
    icon: <ClipboardCheck className="h-5 w-5" />,
    simpleEvalMenu: true,
  },
  // ── 4. 핵심목표관리(또는 진행현황) ────────────
  {
    label: '핵심목표관리',
    href: '/goals',
    icon: <Target className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD'],
    hideForSimpleEvalTarget: true,
  },
  {
    label: '핵심목표 진행현황',
    href: '/progress/leads',
    icon: <TrendingUp className="h-5 w-5" />,
    roles: ['EXECUTIVE'],
  },
  {
    label: '조직목표현황',
    href: '/progress',
    icon: <TrendingUp className="h-5 w-5" />,
    roles: ['CEO'],
  },
  // ── 5. 주간업무보고 ──────────────────────────
  {
    label: '주간업무보고',
    href: '/tasks',
    icon: <ClipboardList className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD', 'EXECUTIVE'],
    hideForSimpleEvalTarget: true,
  },
  // ── 6. 승인 대기함 ───────────────────────────
  {
    label: '승인 대기함',
    href: '/approvals',
    icon: <CheckSquare className="h-5 w-5" />,
    roles: ['TEAM_LEAD', 'EXECUTIVE'],
    hideForSimpleEvalLead: true,
  },

  // ── 7. 전사 업무추진현황 (CEO 제외 — CEO 는 대시보드에 임베드됨) ─
  {
    label: '전사 업무추진현황',
    href: '/progress/company',
    icon: <TrendingUp className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD', 'EXECUTIVE'],
  },

  // ══ AI 챗봇 (CEO + 임원 + HR 마스터) — 임원은 본인 책임 조직 산하만 분석(§6-1) ═══════════════
  {
    label: 'AI 인사·성과 분석',
    href: '/admin/ai-assistant',
    icon: <Sparkles className="h-5 w-5" />,
    roles: ['CEO', 'EXECUTIVE'],
    group: 'AI 챗봇',
  },
  {
    label: 'AI 인사·성과 분석',
    href: '/admin/ai-assistant',
    icon: <Sparkles className="h-5 w-5" />,
    requireHrMaster: true,
    group: 'AI 챗봇',
  },

  // ══ EGG Meeting ═════════════════════════════
  // 1on1 — 현재 미사용으로 메뉴에서 숨김 (기능/페이지는 보존, 필요 시 주석 해제로 복구)
  // {
  //   label: '1on1',
  //   href: '/oneon1',
  //   icon: <Users className="h-5 w-5" />,
  //   roles: ['MEMBER', 'TEAM_LEAD', 'EXECUTIVE'],
  //   group: 'EGG Meeting',
  // },
  // 자기평가 — EGG Meeting 그룹 최상단(임원·CEO 제외). 핵심목표 가중치·점수 / 일반업무 / 혁신. 라우트 /self-eval.
  {
    label: '자기평가',
    href: '/self-eval',
    icon: <FileText className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD'],
    hideForSimpleEvalTarget: true,
    exact: true,
    group: 'EGG Meeting',
  },
  {
    label: '육성면담서',
    href: '/mentoring',
    icon: <MessageSquareHeart className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD'],
    exact: true,
    group: 'EGG Meeting',
  },
  {
    label: '인사평가',
    href: '/evaluation/team',
    icon: <BarChart3 className="h-5 w-5" />,
    // 1차 의견(팀장) + 2차 의견(본부장 = HQ leader) + 차순위 임원(EXEC_SUB) 모두 진입
    evalRoles: ['TEAM_LEAD', 'HQ_HEAD', 'EXEC_SUB'],
    // 평가단위 본부 임원은 '인사평가(2차 의견)' 생략 → 평가등급확정에서 직접 본부 확정
    hideIfLeadsEvalUnit: true,
    hideForSimpleEvalLead: true,
    group: '인사고과',
  },
  {
    label: '평가등급확정',
    href: '/evaluation',
    icon: <BarChart3 className="h-5 w-5" />,
    // 최상위 임원 + 평가단위(부문/지정 본부) 리더(본부 임원도 자기 본부 확정)
    evalRoles: ['EXEC_TOP'],
    showIfLeadsEvalUnit: true,
    hideForSimpleEvalLead: true,
    exact: true,
    group: '인사고과',
  },
  {
    label: '조직평가관리',
    href: '/evaluation/org?mode=grade',
    icon: <BarChart3 className="h-5 w-5" />,
    roles: ['CEO'],
    group: '인사고과',
  },
  {
    label: '평가이력 관리',
    href: '/admin/evaluation-history',
    icon: <BarChart3 className="h-5 w-5" />,
    roles: ['CEO'],
    group: '인사고과',
  },
  {
    label: '전사 평가진행확인',
    href: '/evaluation/result/all',
    icon: <CheckSquare className="h-5 w-5" />,
    roles: ['CEO'],
    group: '인사고과',
  },
  {
    label: '평가결과 확인',
    href: '/evaluation/result',
    icon: <CheckSquare className="h-5 w-5" />,
    roles: ['MEMBER', 'TEAM_LEAD'],
    hideForSimpleEvalTarget: true,
    exact: true,
    group: '인사고과',
  },

  // ── HR 이력 (CEO + HR 마스터/관리자) — 인사고과 아래 ─────────────
  {
    label: '전사 인원현황',
    href: '/admin/all-members',
    icon: <Users className="h-5 w-5" />,
    roles: ['CEO'],
    group: 'HR 이력',
  },
  {
    label: '전사 인원현황',
    href: '/admin/all-members',
    icon: <Users className="h-5 w-5" />,
    requireHrMaster: true,
    group: 'HR 이력',
  },
  {
    label: '전사 육성면담서·자기평가',
    href: '/mentoring/all',
    icon: <MessageSquareHeart className="h-5 w-5" />,
    roles: ['CEO'],
    group: 'HR 이력',
  },
  {
    label: '전사 육성면담서·자기평가',
    href: '/mentoring/all',
    icon: <MessageSquareHeart className="h-5 w-5" />,
    requireHrMaster: true,
    group: 'HR 이력',
  },
  {
    // HR관리자(마스터 아님) — 기존 육성면담서 확인 기능 유지 (등급·자기평가 미노출)
    label: '전사 육성면담서 확인',
    href: '/mentoring/all',
    icon: <MessageSquareHeart className="h-5 w-5" />,
    requireHrAdmin: true,
    group: 'HR 이력',
  },
  {
    // 간편평가 조직의 업무목표계획서·연말 실적·평가 진행 전체 조회 — HR 마스터·HR 관리자·최고관리자 (2026-12-29 개발자 결정).
    // 종전 '업무목표계획서' 메뉴의 전체 조회를 옮긴 것이다. 서버도 같은 사람에게만 전체를 내려준다(canViewAllSimpleEval)
    label: '간편평가조직',
    href: '/admin/simple-eval',
    icon: <ClipboardCheck className="h-5 w-5" />,
    simpleEvalOverviewMenu: true,
    group: 'HR 이력',
  },

  // ── HR관리자 전용 — 기본정보입력 ─────────────────────
  {
    label: '조직 관리',
    href: '/admin/organizations',
    icon: <Building2 className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '사용자 관리',
    href: '/admin/users',
    icon: <Users className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '마일리지 관리',
    href: '/admin/mileage',
    icon: <Star className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '포상 이력 관리',
    href: '/admin/awards',
    icon: <Trophy className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '근태 현황 관리',
    href: '/admin/attendance',
    icon: <CalendarClock className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '혁신활동 관리',
    href: '/admin/innovation',
    icon: <Lightbulb className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },
  {
    label: '연간 목표 관리',
    href: '/admin/annual-goals',
    icon: <Flag className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '기본정보입력',
  },

  // ── HR관리자 전용 — 인사평가 설정 ────────────────────
  {
    label: '평가기간 관리',
    href: '/admin/evaluation-period',
    icon: <Flag className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '인사평가 설정',
  },
  {
    label: '평가 라인 조회',
    href: '/admin/eval-line',
    icon: <Users className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '인사평가 설정',
  },
  {
    label: '평가이력 관리',
    href: '/admin/evaluation-history',
    icon: <BarChart3 className="h-5 w-5" />,
    requireHrMaster: true,
    group: '인사평가 설정',
  },
  {
    label: '조직평가관리',
    href: '/evaluation/org?mode=grade',
    icon: <BarChart3 className="h-5 w-5" />,
    requireHrMaster: true,
    group: '인사평가 설정',
  },
  {
    label: '조직평가인원관리',
    href: '/evaluation/org?mode=quota',
    icon: <BarChart3 className="h-5 w-5" />,
    requireHrMaster: true,
    group: '인사평가 설정',
  },
  {
    label: '전사 평가진행확인',
    href: '/evaluation/result/all',
    icon: <CheckSquare className="h-5 w-5" />,
    requireHrMaster: true,
    group: '인사평가 설정',
  },
  {
    label: '개인평가등급 설정',
    href: '/admin/settings',
    icon: <Settings className="h-5 w-5" />,
    requireHrMaster: true,
    group: '인사평가 설정',
  },

  // ── HR관리자 전용 — 시스템 설정 ──────────────────────
  {
    label: '연도 전환 관리',
    href: '/admin/year-transition',
    icon: <CalendarClock className="h-5 w-5" />,
    requireHrAdmin: true,
    group: '시스템 설정',
  },
  {
    label: '데이터 백업 관리',
    href: '/admin/backup',
    icon: <HardDrive className="h-5 w-5" />,
    requireHrMaster: true,
    group: '시스템 설정',
  },

  // ── 최고관리자 전용 — HR 권한 관리 ───────────────────
  {
    label: 'HR 마스터 권한 관리',
    href: '/admin/hr-master',
    icon: <ShieldCheck className="h-5 w-5" />,
    roles: ['CEO'],
    group: '시스템 설정',
  },
  {
    label: '감사 로그',
    href: '/admin/audit-log',
    icon: <ShieldAlert className="h-5 w-5" />,
    requireHrMaster: true,
    group: '시스템 설정',
  },
  // 가시성 ACL 백필 — 현재 미사용(viewableBy 철회). 메뉴 잠금. 필요 시 주석 해제.
  // {
  //   label: '가시성 ACL 백필',
  //   href: '/admin/security-acl',
  //   icon: <ShieldCheck className="h-5 w-5" />,
  //   requireHrMaster: true,
  //   group: '시스템 설정',
  // },
];

export default function Sidebar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  const { userProfile, effectiveEvalRole, leadsEvalUnit, simpleEval } = useAuth();
  const { activeYear, calendarYear } = useActiveYear();
  const [unreadCount, setUnreadCount] = useState(0);
  const [approvalsCount, setApprovalsCount] = useState(0);
  const [announcementsNew, setAnnouncementsNew] = useState(false);
  const [weeklyNew, setWeeklyNew] = useState(false);
  const [progressDoneNew, setProgressDoneNew] = useState(false); // 전사 완료 신규
  const [formSubmitsNew, setFormSubmitsNew] = useState(false); // 전사 육성면담서·자기평가 신규 제출
  const [simplePlanPending, setSimplePlanPending] = useState(0); // 간편평가 — 내가 승인할 업무목표계획서 수 + 내가 평가할 실적 내역 수
  // 모바일 전체메뉴 드로어 — 경로가 바뀌면 자동으로 닫는다.
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => { setMobileOpen(false); }, [pathname]);

  // 메뉴 그룹 접기/펼치기 — 길어지는 관리자 그룹은 기본 접힘. localStorage 저장.
  const DEFAULT_CLOSED_GROUPS = ['기본정보입력', '인사평가 설정', '시스템 설정'];
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set(DEFAULT_CLOSED_GROUPS));
  useEffect(() => {
    try {
      const raw = localStorage.getItem('sidebarCollapsedGroups');
      if (raw) setCollapsedGroups(new Set(JSON.parse(raw) as string[]));
    } catch { /* 무시 */ }
  }, []);
  function toggleGroup(g: string) {
    setCollapsedGroups(prev => {
      const next = new Set(prev);
      next.has(g) ? next.delete(g) : next.add(g);
      try { localStorage.setItem('sidebarCollapsedGroups', JSON.stringify([...next])); } catch { /* 무시 */ }
      return next;
    });
  }

  // 알림 미읽음 카운트 — 페이지 변경마다 갱신 (가벼운 query)
  useEffect(() => {
    if (!userProfile) return;
    let cancelled = false;
    getUnreadNotificationCount(userProfile.id).then(n => {
      if (!cancelled) setUnreadCount(n);
    }).catch(() => { /* 무시 */ });
    return () => { cancelled = true; };
  }, [userProfile, pathname]);

  // 사이드바 배지 — 승인대기 카운트 / 공지·주간보고 신규 여부 (localStorage last-seen 비교)
  useEffect(() => {
    if (!userProfile) return;
    let cancelled = false;
    const uid = userProfile.id;
    const role = userProfile.role;
    const orgId = userProfile.organizationId;
    (async () => {
      // 1) 승인 대기 (팀장·임원) — 내가 처리할 단계인 목표 수
      if (role === 'TEAM_LEAD' || role === 'EXECUTIVE') {
        try {
          const allOrgs = await getOrganizations();
          const descIds = (root: string): string[] => {
            const ids = [root];
            allOrgs.filter(o => o.parentId === root).forEach(c => ids.push(...descIds(c.id)));
            return ids;
          };
          const rootSet = new Set<string>([orgId]);
          allOrgs.filter(o => o.leaderId === uid).forEach(o => rootSet.add(o.id));
          const scopeOrgIds = [...new Set([...rootSet].flatMap(id => descIds(id)))];
          const [pending, allUsers, weightReqs] = await Promise.all([
            getPendingGoalsByOrganizations(scopeOrgIds),
            getAllUsers(),
            getPendingWeightChangeRequestsForApprover(uid).catch(() => []),
          ]);
          const usersMap = Object.fromEntries(allUsers.map(u => [u.id, u]));
          const cnt = filterMyActionableGoals(pending, allOrgs, usersMap, uid, role).length + weightReqs.length;
          if (!cancelled) setApprovalsCount(cnt);
        } catch { /* 무시 */ }
      }
      // 2) 공지사항 신규
      try {
        const anns = await getAnnouncements();
        const latest = anns.reduce((m, a) => {
          const t = a.createdAt instanceof Date ? a.createdAt.getTime() : 0;
          return Math.max(m, t);
        }, 0);
        if (typeof window !== 'undefined' && !cancelled) {
          const key = `seenAnn_${uid}`;
          if (pathname.startsWith('/announcements')) { localStorage.setItem(key, String(latest)); setAnnouncementsNew(false); }
          else setAnnouncementsNew(latest > Number(localStorage.getItem(key) ?? 0));
        }
      } catch { /* 무시 */ }
      // 3) 주간업무보고 신규 — 우리 팀 이번 주 문서 updatedAt 비교
      try {
        const { year, week } = sidebarISOWeek(new Date());
        const wt = orgId ? await getTeamWeeklyTask(orgId, year, week) : null;
        const upd = wt?.updatedAt instanceof Date ? wt.updatedAt.getTime() : 0;
        if (typeof window !== 'undefined' && !cancelled) {
          const key = `seenWeekly_${uid}`;
          if (pathname.startsWith('/tasks')) { localStorage.setItem(key, String(upd)); setWeeklyNew(false); }
          else setWeeklyNew(upd > 0 && upd > Number(localStorage.getItem(key) ?? 0));
        }
      } catch { /* 무시 */ }
      // 4) 전사 업무추진현황 '완료 항목' 신규 — 마지막 확인 이후 완료 전환된 목표가 있으면 배지 (확인 시 해제)
      if ((role === 'MEMBER' || role === 'TEAM_LEAD' || role === 'EXECUTIVE') && typeof window !== 'undefined') {
        try {
          const key = `seenProgressDone_${uid}`;
          if (pathname.startsWith('/progress/company')) {
            localStorage.setItem(key, String(Date.now()));
            if (!cancelled) setProgressDoneNew(false);
          } else {
            const lastSeen = new Date(Number(localStorage.getItem(key) ?? 0));
            const has = await hasNewCompletedGoalsSince(lastSeen);
            if (!cancelled) setProgressDoneNew(has);
          }
        } catch { /* 무시 */ }
      }
      // 5) HR 전사 육성면담서·자기평가 신규 제출 — 작은 배지(벨 알림 아님). 화면 열면 해제.
      if ((userProfile.isHrAdmin || userProfile.isHrMaster) && typeof window !== 'undefined') {
        try {
          const key = `seenFormSubmits_${uid}`;
          if (pathname.startsWith('/mentoring/all')) {
            localStorage.setItem(key, String(Date.now()));
            if (!cancelled) setFormSubmitsNew(false);
          } else {
            const lastSeen = new Date(Number(localStorage.getItem(key) ?? 0));
            const has = await hasNewFormSubmissionsSince(lastSeen);
            if (!cancelled) setFormSubmitsNew(has);
          }
        } catch { /* 무시 */ }
      }
    })();
    return () => { cancelled = true; };
  }, [userProfile, pathname]);

  // 간편평가 — 내 승인 차례인 업무목표계획서 수와 내 평가 차례인 실적 내역 수(범위 안 조직의 책임자만 조회).
  // 화면에서 승인·반려·평가하면 다시 센다.
  const leadsSimpleEvalScope = simpleEval.leadsScope;
  useEffect(() => {
    if (!userProfile || !leadsSimpleEvalScope) return;
    let cancelled = false;
    const refresh = () => {
      getSimplePlanSummary(activeYear)
        .then(s => { if (!cancelled) setSimplePlanPending(s.pendingMine + (s.pendingScoreMine ?? 0)); })
        .catch(() => { /* 무시 */ });
    };
    refresh();
    window.addEventListener('simple-plan-changed', refresh);
    return () => { cancelled = true; window.removeEventListener('simple-plan-changed', refresh); };
  }, [userProfile, leadsSimpleEvalScope, activeYear, pathname]);
  // 책임자가 아니게 되면(조직 변경 등) 남아 있는 숫자를 보이지 않는다
  const simplePlanBadge = leadsSimpleEvalScope ? simplePlanPending : 0;

  async function handleLogout() {
    await signOut();
    router.replace('/login');
  }

  const visibleItemsRaw = navItems.filter(item => {
    // 평가단위 리더는 '인사평가(2차 의견)' 메뉴 숨김 — 평가등급확정으로 일원화
    if (item.hideIfLeadsEvalUnit && leadsEvalUnit) return false;
    // 간편평가 대상자는 핵심목표관리·주간업무보고·자기평가·평가결과 확인을 쓰지 않는다
    if (item.hideForSimpleEvalTarget && simpleEval.isTarget) return false;
    // 간편평가 대상자(표준 조직을 맡고 있지 않은 사람)에게는 책임자용 표준 메뉴도 감춘다.
    // 승인 대기함은 처리할 건이 남아 있으면 계속 보인다(간편평가 지정 전에 올라온 결재가 묻히지 않게).
    if (item.hideForSimpleEvalLead && simpleEval.hideLeadMenus && !(item.href === '/approvals' && approvalsCount > 0)) return false;
    // 업무목표계획서 — 대상자와 범위 안 조직의 책임자(본인이 쓰거나 승인·평가하는 사람)
    if (item.simpleEvalMenu) return simpleEval.isTarget || simpleEval.leadsScope;
    // 간편평가조직 — 전체 열람 자격이 있는 사람(HR 마스터·HR 관리자·최고관리자)에게, 간편평가로 지정된 조직이 있을 때만
    if (item.simpleEvalOverviewMenu) return simpleEval.anyOrg && canViewAllSimpleEval(userProfile);
    // 역할·HR·평가권한 제한이 모두 없으면 전체 표시
    if (!item.roles && !item.requireHrAdmin && !item.requireHrMaster && !item.evalRoles && !item.showIfLeadsEvalUnit) return true;
    // 역할 조건: roles 배열이 있을 때만 체크
    const roleOk = !!item.roles && !!userProfile && item.roles.includes(userProfile.role);
    // HR 관리자 조건
    const hrOk = !!item.requireHrAdmin && !!userProfile?.isHrAdmin;
    const masterOk = !!item.requireHrMaster && !!userProfile?.isHrMaster;
    // 유효 평가 권한 조건 (조직 체인 기반)
    const evalOk = !!item.evalRoles && item.evalRoles.includes(effectiveEvalRole);
    const evalUnitOk = !!item.showIfLeadsEvalUnit && leadsEvalUnit;
    // CEO Viewer — CEO 전용 메뉴 모두 표시 (read-only)
    const ceoViewerOk = !!item.roles && item.roles.includes('CEO') && !!userProfile?.isCeoViewer;
    return roleOk || hrOk || masterOk || evalOk || evalUnitOk || ceoViewerOk;
  });
  // CEO+HR 등 중복 진입(같은 href + group)을 한 번만 표시 — 먼저 정의된 항목(상위 권한 라벨) 우선
  const seenKeys = new Set<string>();
  const visibleItems = visibleItemsRaw.filter(item => {
    const key = `${item.href}__${item.group ?? ''}`;
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });

  // 데스크톱 사이드바 + 모바일 드로어가 공유하는 내부 패널(로고·네비·하단)
  const panel = (
    <>
      {/* 로고 — 클릭 시 대시보드 이동 */}
      <Link
        href="/dashboard"
        className="flex h-16 items-center gap-2 border-b border-gray-200 px-6 hover:bg-gray-50 transition-colors"
      >
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">
          P
        </div>
        <div className="flex flex-col leading-tight">
          {/* PMS 는 INSUNG 대비 상대 크기(0.75em) — 임원 큰글씨(exec-larger-text)·글자배율에서도 항상 비례.
              mt-[0.07em]: 폰트 크기 차이로 인한 글리프 상단 오프셋 보정(비례) — 두 글자 윗단 일치 */}
          <span className="flex items-start gap-0.5 text-sm font-semibold text-gray-900 leading-none">
            <span>INSUNG</span>
            <span className="text-[0.75em] text-blue-600 leading-none mt-[0.07em]">PMS</span>
          </span>
          <span className={cn(
            'text-[10px] font-medium',
            activeYear === calendarYear ? 'text-gray-400' : 'text-orange-600',
          )}>
            {activeYear}년 활성{activeYear !== calendarYear && ` · 달력 ${calendarYear}`}
          </span>
        </div>
      </Link>

      {/* 네비게이션 */}
      <nav className="flex-1 overflow-y-auto px-3 py-4">
        {(() => {
          const normalizedPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
          // 현재 URL 의 ?mode= 파라미터 (조직평가 페이지 등에서 메뉴 구분용)
          const currentMode = searchParams.get('mode');
          let lastGroup: string | undefined = undefined;
          return visibleItems.map((item) => {
            // item.href 에서 path 와 query 분리
            const [itemPath, itemQuery] = item.href.split('?');
            const itemModeMatch = itemQuery?.match(/(?:^|&)mode=([^&]+)/);
            const itemMode = itemModeMatch?.[1];
            const pathOk = item.exact
              ? normalizedPath === itemPath
              : normalizedPath === itemPath || normalizedPath.startsWith(itemPath + '/');
            // mode 가 지정된 항목은 현재 URL 의 mode 와 정확히 일치해야 active
            // mode 가 없는 항목은 현재 URL 에도 mode 가 없을 때만 active (다른 mode 메뉴와 혼동 방지)
            const modeOk = itemMode ? currentMode === itemMode : !currentMode;
            const isActive = pathOk && modeOk;
            const showGroupHeader = item.group && item.group !== lastGroup;
            if (item.group) lastGroup = item.group;
            const groupCollapsed = !!item.group && collapsedGroups.has(item.group);
            return (
              <div key={`${item.href}__${item.group ?? ''}__${item.label}`}>
                {showGroupHeader && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(item.group!)}
                    className="mt-4 mb-1 w-full flex items-center gap-1 px-3 text-xs font-semibold uppercase tracking-wider text-gray-400 hover:text-gray-600 transition-colors"
                  >
                    {groupCollapsed ? <ChevronRight className="h-3 w-3 shrink-0" /> : <ChevronDown className="h-3 w-3 shrink-0" />}
                    <span className="flex-1 text-left">{item.group}</span>
                  </button>
                )}
                {!groupCollapsed && (
                <Link
                  href={item.href}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
                    isActive
                      ? 'bg-blue-50 text-blue-700'
                      : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900'
                  )}
                >
                  <span className={isActive ? 'text-blue-600' : 'text-gray-400'}>
                    {item.icon}
                  </span>
                  <span className={item.label === '전사 육성면담서·자기평가' ? 'flex-1 text-[95%]' : 'flex-1'}>{item.label}</span>
                  {item.href === '/notifications' && unreadCount > 0 && (
                    <span className="rounded-full bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] inline-flex items-center justify-center px-1.5">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                  {item.href === '/approvals' && approvalsCount > 0 && (
                    <span className="rounded-full bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] inline-flex items-center justify-center px-1.5">
                      {approvalsCount > 99 ? '99+' : approvalsCount}
                    </span>
                  )}
                  {item.href === '/simple-plan' && simplePlanBadge > 0 && (
                    <span className="rounded-full bg-red-500 text-white text-[10px] font-bold min-w-[18px] h-[18px] inline-flex items-center justify-center px-1.5" title="승인·평가할 건">
                      {simplePlanBadge > 99 ? '99+' : simplePlanBadge}
                    </span>
                  )}
                  {item.href === '/announcements' && announcementsNew && (
                    <span className="h-2 w-2 rounded-full bg-red-500" title="새 공지" />
                  )}
                  {item.href === '/tasks' && weeklyNew && (
                    <span className="h-2 w-2 rounded-full bg-red-500" title="새 작성 내용" />
                  )}
                  {item.href === '/progress/company' && progressDoneNew && (
                    <span className="h-2 w-2 rounded-full bg-red-500" title="새 완료 항목" />
                  )}
                  {item.href === '/mentoring/all' && formSubmitsNew && (
                    <span className="h-2 w-2 rounded-full bg-red-500" title="신규 제출" />
                  )}
                </Link>
                )}
              </div>
            );
          });
        })()}
      </nav>

      {/* 하단: 역할 배지 + 로그아웃 */}
      {userProfile && (
        <div className="border-t border-gray-200 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <p className="text-xs font-medium text-gray-900">{userProfile.name}</p>
              <div className="flex gap-1 flex-wrap">
                <RoleBadge role={userProfile.role} />
                {userProfile.isHrMaster ? (
                  <span className="inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-700">
                    HR마스터
                  </span>
                ) : userProfile.isHrAdmin ? (
                  <span className="inline-block rounded-full bg-orange-100 px-2.5 py-0.5 text-xs font-medium text-orange-700">
                    HR관리자
                  </span>
                ) : null}
              </div>
            </div>
            <button
              onClick={handleLogout}
              className="rounded-lg p-1.5 text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
              title="로그아웃"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </>
  );

  // 모바일 하단바에 노출할 핵심 항목 — 알림·공지 제외, 보이는 메뉴 상위 4개
  const bottomItems = visibleItems
    .filter(i => i.href !== '/notifications' && i.href !== '/announcements')
    .slice(0, 4);
  const isItemActive = (href: string) => {
    const p = href.split('?')[0];
    const np = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
    return np === p || np.startsWith(p + '/');
  };

  return (
    <>
      {/* 데스크톱 — 좌측 사이드바 */}
      <aside className="hidden md:flex h-full w-60 flex-col border-r border-gray-200 bg-white">{panel}</aside>

      {/* 모바일 — 전체메뉴 드로어 */}
      {mobileOpen && (
        <div className="md:hidden fixed inset-0 z-50">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMobileOpen(false)} />
          <aside className="absolute left-0 top-0 h-full w-72 max-w-[85vw] flex flex-col border-r border-gray-200 bg-white shadow-xl">
            <button onClick={() => setMobileOpen(false)} className="absolute right-2 top-4 z-10 rounded-lg p-1.5 text-gray-400 hover:bg-gray-100" aria-label="닫기">
              <X className="h-5 w-5" />
            </button>
            {panel}
          </aside>
        </div>
      )}

      {/* 모바일 — 하단 네비게이션 바(아이콘만) */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 flex items-stretch border-t border-gray-200 bg-white/95 backdrop-blur pb-[env(safe-area-inset-bottom)]">
        {bottomItems.map(item => {
          const active = isItemActive(item.href);
          const badge = (item.href === '/approvals' && approvalsCount > 0) || (item.href === '/simple-plan' && simplePlanBadge > 0) || (item.href === '/tasks' && weeklyNew) || (item.href === '/progress/company' && progressDoneNew) || (item.href === '/mentoring/all' && formSubmitsNew);
          return (
            <Link key={item.href} href={item.href} title={item.label} aria-label={item.label}
              className={cn('relative flex flex-1 items-center justify-center py-3',
                active ? 'text-blue-600' : 'text-gray-400')}>
              <span className="relative">
                {item.icon}
                {badge && <span className="absolute -right-1.5 -top-1 h-2 w-2 rounded-full bg-red-500" />}
              </span>
            </Link>
          );
        })}
        <button type="button" onClick={() => setMobileOpen(true)} title="전체메뉴" aria-label="전체메뉴"
          className="flex flex-1 items-center justify-center py-3 text-gray-400">
          <LayoutGrid className="h-5 w-5" />
        </button>
      </nav>
    </>
  );
}

function RoleBadge({ role }: { role: UserRole }) {
  const labels: Record<UserRole, { label: string; color: string }> = {
    MEMBER: { label: '팀원', color: 'bg-gray-100 text-gray-700' },
    TEAM_LEAD: { label: '팀장', color: 'bg-green-100 text-green-700' },
    EXECUTIVE: { label: '임원', color: 'bg-purple-100 text-purple-700' },
    CEO: { label: '최고관리자', color: 'bg-blue-100 text-blue-700' },
  };
  const { label, color } = labels[role] ?? { label: role, color: 'bg-gray-100 text-gray-700' };
  return (
    <span className={cn('inline-block rounded-full px-2.5 py-0.5 text-xs font-medium', color)}>
      {label}
    </span>
  );
}
