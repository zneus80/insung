'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@/contexts/AuthContext';
import { signOut } from '@/lib/auth';
import { toast } from 'sonner';
import { isCeoWriter } from '@/lib/ceo-viewer';
import type { UserRole } from '@/types';

interface AuthGuardProps {
  children: React.ReactNode;
  allowedRoles?: UserRole[];
  requireHrAdmin?: boolean;   // true면 isHrAdmin 사용자도 접근 가능
  requireHrMaster?: boolean;  // true면 isHrMaster 사용자만 접근 가능 (마스터 전용)
  /**
   * 관리(쓰기) 화면 표시 — true 면 allowedRoles 의 CEO 를 '쓰기 자격이 있는 최고관리자'로만 인정한다.
   * '최고관리자 조회 권한'(isCeoViewer) 계정은 최고관리자 자격으로 들어올 수 없다(HR 권한이 따로 있으면 그 자격으로 통과).
   * 사용자 관리·조직 관리처럼 화면 전체가 쓰기 기능인 곳에 쓴다 — 규칙(isCeoWriter)·서버와 같은 기준. (2026-12-24)
   */
  denyCeoViewer?: boolean;
}

// (시험에서 직접 부르려고 내보낸다 — 화면에서는 아래 AuthGuard 만 쓴다)
export function canAccess(
  profile: { role: UserRole; isHrAdmin?: boolean; isHrMaster?: boolean; isCeoViewer?: boolean } | null,
  allowedRoles?: UserRole[],
  requireHrAdmin?: boolean,
  requireHrMaster?: boolean,
  denyCeoViewer?: boolean,
): boolean {
  if (!profile) return false;
  if (!allowedRoles && !requireHrAdmin && !requireHrMaster) return true;
  // 관리 화면: 최고관리자 역할이어도 조회 권한 표시가 있으면 역할 자격을 인정하지 않는다
  const ceoBlocked = !!denyCeoViewer && profile.role === 'CEO' && !isCeoWriter(profile);
  const roleOk = !!allowedRoles && allowedRoles.includes(profile.role) && !ceoBlocked;
  const hrOk = !!requireHrAdmin && !!profile.isHrAdmin;
  const masterOk = !!requireHrMaster && !!profile.isHrMaster;
  // CEO Viewer — CEO 가 통과하는 페이지(allowedRoles 에 CEO 포함) 는 같이 통과 (read-only 모드, 화면에서 write 차단)
  //  (관리 화면 denyCeoViewer 에서는 조회 권한만으로 통과시키지 않는다)
  const ceoViewerOk = !denyCeoViewer && !!profile.isCeoViewer && !!allowedRoles && allowedRoles.includes('CEO');
  return roleOk || hrOk || masterOk || ceoViewerOk;
}

const IS_MOCK = process.env.NEXT_PUBLIC_MOCK_AUTH === 'true';

export default function AuthGuard({ children, allowedRoles, requireHrAdmin, requireHrMaster, denyCeoViewer }: AuthGuardProps) {
  const { firebaseUser, userProfile, loading } = useAuth();
  const router = useRouter();

  // 목업 모드: userProfile이 있으면 인증된 것으로 처리
  const isAuthenticated = IS_MOCK ? !!userProfile : !!firebaseUser;

  useEffect(() => {
    if (loading) return;

    if (!isAuthenticated) {
      router.replace('/login');
      return;
    }

    // 비활성화된 사용자는 즉시 로그아웃 (HR 가 deactivate 한 경우)
    if (!IS_MOCK && userProfile && userProfile.isActive === false) {
      toast.error('비활성화된 계정입니다. HR 관리자에게 문의하세요.');
      signOut().finally(() => router.replace('/login'));
      return;
    }

    if ((allowedRoles || requireHrAdmin || requireHrMaster) && userProfile && !canAccess(userProfile, allowedRoles, requireHrAdmin, requireHrMaster, denyCeoViewer)) {
      router.replace('/dashboard');
    }
  }, [isAuthenticated, userProfile, loading, allowedRoles, requireHrAdmin, requireHrMaster, denyCeoViewer, router]);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  if (!isAuthenticated) return null;

  if ((allowedRoles || requireHrAdmin || requireHrMaster) && userProfile && !canAccess(userProfile, allowedRoles, requireHrAdmin, requireHrMaster, denyCeoViewer)) {
    return null;
  }

  return <>{children}</>;
}
