export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr } from '@/lib/api-auth';
import { NEW_ACCOUNT_PASSWORD, RESET_PASSWORD } from '@/lib/initial-password';

/**
 * 직접 등록 — '초대 대기' 상태의 사용자(placeholder 문서)에게 로그인 계정을 만들어 연결한다.
 *
 *  · 같은 이메일의 로그인 계정이 없으면 새로 만들고(초기 비밀번호), 있으면 그 계정에 연결(비밀번호 초기화)
 *  · 연결 후 users 문서는 로그인 계정 UID 로 옮기고, 첫 로그인 때 비밀번호를 반드시 바꾸도록 표시
 *
 * ⚠️ 보안(2026-12 강화) — 이 API 는 HR 관리자도 호출할 수 있으므로 계정 탈취 경로가 되지 않도록 한다.
 *  · 대상은 '한 번도 활성화된 적 없는' placeholder 만(활성·비활성화된 실사용자 문서는 거부)
 *  · 이메일은 placeholder 문서의 값만 사용(요청으로 남의 이메일을 지정해 그 계정 비밀번호를 초기화하는 것 차단)
 *  · 그 이메일의 로그인 계정에 이미 users 문서가 있으면 거부(실사용자 계정 덮어쓰기·권한 이전 차단)
 *  · HR 마스터·최고관리자 권한이 걸린 placeholder 는 HR 마스터만 처리
 *  · 모든 검사는 비밀번호를 건드리기 전에 끝낸다
 *
 * 입력: { placeholderId: string, email?: string }
 */
export async function POST(req: NextRequest) {
  try {
    const gate = await requireHr(req, {});
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const body = await req.json();
    const placeholderId = typeof body?.placeholderId === 'string' ? body.placeholderId : '';
    if (!placeholderId) return NextResponse.json({ error: 'placeholderId 필요' }, { status: 400 });

    const db = getFirestore(getApp());
    const placeholderRef = db.collection('users').doc(placeholderId);
    const placeholderSnap = await placeholderRef.get();
    if (!placeholderSnap.exists) {
      return NextResponse.json({ error: '등록 대기 중인 사용자 정보를 찾을 수 없습니다.' }, { status: 404 });
    }
    const ph = placeholderSnap.data() ?? {};
    if (ph.isActive === true || ph.wasActivated === true) {
      return NextResponse.json({ error: '이미 활성화된 적이 있는 사용자입니다. 직접 등록은 초대 대기 상태에서만 가능합니다.' }, { status: 409 });
    }
    if (!gate.isHrMaster && (ph.isHrMaster === true || ph.role === 'CEO')) {
      return NextResponse.json({ error: 'HR 마스터·최고관리자 계정은 HR 마스터만 등록할 수 있습니다.' }, { status: 403 });
    }
    const email = String(ph.email ?? '').trim();
    if (!email) return NextResponse.json({ error: '사용자 정보에 이메일이 없습니다.' }, { status: 400 });
    if (typeof body?.email === 'string' && body.email.trim().toLowerCase() !== email.toLowerCase()) {
      return NextResponse.json({ error: '요청 이메일이 사용자 정보와 일치하지 않습니다.' }, { status: 400 });
    }

    const auth = adminAuth.getAuth();
    let authUid: string | null = null;
    try {
      authUid = (await auth.getUserByEmail(email)).uid;
    } catch (e: any) {
      if (e?.code !== 'auth/user-not-found') throw e;
    }

    if (authUid && authUid !== placeholderId) {
      const existing = await db.collection('users').doc(authUid).get();
      if (existing.exists) {
        return NextResponse.json({ error: '이 이메일로 이미 등록된 사용자가 있습니다. 사용자 목록에서 중복 여부를 확인하세요.' }, { status: 409 });
      }
    }

    let password: string;
    let linkedExisting = false;
    if (authUid) {
      password = RESET_PASSWORD;
      linkedExisting = true;
      await auth.updateUser(authUid, { password, disabled: false });
      await auth.revokeRefreshTokens(authUid);
    } else {
      password = NEW_ACCOUNT_PASSWORD;
      authUid = (await auth.createUser({ email, password })).uid;
    }

    // placeholder 내용을 로그인 계정 UID 문서로 옮긴다(위에서 대상 문서가 없음을 확인했으므로 덮어쓰기 아님)
    await db.collection('users').doc(authUid).set({
      ...ph,
      id: authUid,
      email,
      isActive: true,
      wasActivated: true,
      mustChangePassword: true,
      createdAt: ph.createdAt ?? FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    if (placeholderId !== authUid) await placeholderRef.delete();

    return NextResponse.json({ ok: true, uid: authUid, password, linkedExisting });
  } catch (e: any) {
    console.error('[link-auth] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
