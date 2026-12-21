export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr } from '@/lib/api-auth';
import { RESET_PASSWORD } from '@/lib/initial-password';

/**
 * HR 마스터의 비밀번호 초기화.
 *  · 공통 초기 비밀번호로 되돌리고, 첫 로그인 때 반드시 변경하도록 users.mustChangePassword=true 표시
 *  · 기존 로그인 세션(다른 기기 포함)은 모두 끊는다
 *  · 초기 비밀번호 값은 서버만 알고, 응답으로 HR 마스터에게만 돌려준다(화면 코드에 값을 두지 않기 위함)
 */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireHr(req, { master: true });
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const { uid } = await req.json();
    if (!uid || typeof uid !== 'string') return NextResponse.json({ error: 'uid 필요' }, { status: 400 });

    const auth = adminAuth.getAuth();
    await auth.updateUser(uid, { password: RESET_PASSWORD });
    await auth.revokeRefreshTokens(uid);
    // users 문서가 있을 때만 표시(없는 계정에 빈 문서를 만들지 않는다)
    const ref = getFirestore(getApp()).collection('users').doc(uid);
    if ((await ref.get()).exists) {
      await ref.update({ mustChangePassword: true, updatedAt: FieldValue.serverTimestamp() });
    }
    return NextResponse.json({ ok: true, password: RESET_PASSWORD });
  } catch (e: any) {
    console.error('[reset-password] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
