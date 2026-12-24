export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr, isMasterOnlyAccount } from '@/lib/api-auth';
import { RESET_PASSWORD } from '@/lib/initial-password';

/**
 * 비밀번호 초기화 — HR 관리자·HR 마스터.
 *  · 공통 초기 비밀번호로 되돌리고, 첫 로그인 때 반드시 변경하도록 users.mustChangePassword=true 표시
 *  · 기존 로그인 세션(다른 기기 포함)은 모두 끊는다
 *  · 초기 비밀번호 값은 서버만 알고, 응답으로 실행한 사람에게만 돌려준다(화면 코드에 값을 두지 않기 위함)
 *
 * 권한(2026-12-24 — 종전에는 HR 마스터 전용):
 *  · HR 관리자(마스터 아님)는 직원 정보가 있는 일반 계정만 초기화할 수 있다.
 *    HR 권한 계정(HR 마스터·HR 관리자)·최고관리자·CEO 조회 계정은 HR 마스터만(lib/api-auth isMasterOnlyAccount)
 *    — 상위 계정 가로채기, 관리자끼리 서로의 계정으로 로그인하는 것 차단.
 *  · 감사 로그(PASSWORD_RESET)는 서버가 남긴다 — 화면을 거치지 않은 호출도 누가 누구를 초기화했는지 남는다.
 *  · 모든 검사는 비밀번호를 건드리기 전에 끝낸다.
 */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireHr(req);
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const body = await req.json().catch(() => ({}));
    const uid = typeof body?.uid === 'string' ? body.uid : '';
    if (!uid || uid.length > 128 || uid.includes('/')) return NextResponse.json({ error: 'uid 필요' }, { status: 400 });

    const db = getFirestore(getApp());
    const ref = db.collection('users').doc(uid);
    const snap = await ref.get();
    const target = snap.exists ? (snap.data() ?? {}) : null;
    if (!gate.isHrMaster) {
      if (!target) return NextResponse.json({ error: '직원 정보가 없는 계정은 HR 마스터만 초기화할 수 있습니다.' }, { status: 403 });
      if (isMasterOnlyAccount(target)) {
        return NextResponse.json({ error: 'HR 권한 계정(HR 마스터·HR 관리자)과 최고관리자 계정의 비밀번호는 HR 마스터만 초기화할 수 있습니다.' }, { status: 403 });
      }
    }

    const auth = adminAuth.getAuth();
    try {
      await auth.updateUser(uid, { password: RESET_PASSWORD });
    } catch (e) {
      if ((e as { code?: string })?.code === 'auth/user-not-found') {
        return NextResponse.json({ error: '로그인 계정이 없는 사용자입니다. (초대 대기 상태면 직접 등록을 사용하세요)' }, { status: 404 });
      }
      throw e;
    }
    await auth.revokeRefreshTokens(uid);
    // users 문서가 있을 때만 표시(없는 계정에 빈 문서를 만들지 않는다)
    if (target) {
      await ref.update({ mustChangePassword: true, updatedAt: FieldValue.serverTimestamp() });
    }
    // 감사 로그 — 실패해도 초기화 결과는 그대로 돌려준다(이미 초기화됨)
    try {
      await db.collection('auditLogs').add({
        action: 'PASSWORD_RESET',
        actorId: gate.uid,
        actorName: gate.name || gate.uid,
        targetId: uid,
        targetName: typeof target?.name === 'string' ? target.name : '',
        details: `${gate.isHrMaster ? 'HR 마스터' : 'HR 관리자'} 실행 · 공통 초기 비밀번호로 초기화, 기존 로그인 해제`,
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (logErr) {
      console.error('[reset-password] 감사 로그 실패:', logErr);
    }
    return NextResponse.json({ ok: true, password: RESET_PASSWORD });
  } catch (e: any) {
    console.error('[reset-password] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
