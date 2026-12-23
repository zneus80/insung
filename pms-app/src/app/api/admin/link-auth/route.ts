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
 *  · 대상 문서 ID 가 이미 로그인 계정이거나, 연결할 로그인 계정이 로그인한 적이 있으면 HR 마스터만 처리
 *    (문서의 활성 표시는 HR 관리자가 고칠 수 있으므로 믿지 않고, 로그인 계정 자체의 기록으로 판단한다.
 *     실사용자 문서를 '초대 대기'처럼 꾸민 뒤 이 API 로 비밀번호를 초기화해 계정을 가로채는 경로 차단)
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
    if (!placeholderId || placeholderId.length > 128 || placeholderId.includes('/')) {
      return NextResponse.json({ error: 'placeholderId 필요' }, { status: 400 });
    }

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
    // HR 마스터 표시는 '없음·false' 가 아니면 모두 마스터 계정으로 취급한다(true 가 아닌 값으로 검사를 비켜 가는 것 차단)
    const masterFlagged = ph.isHrMaster !== undefined && ph.isHrMaster !== null && ph.isHrMaster !== false;
    if (!gate.isHrMaster && (masterFlagged || ph.role === 'CEO')) {
      return NextResponse.json({ error: 'HR 마스터·최고관리자 계정은 HR 마스터만 등록할 수 있습니다.' }, { status: 403 });
    }
    const email = String(ph.email ?? '').trim();
    if (!email) return NextResponse.json({ error: '사용자 정보에 이메일이 없습니다.' }, { status: 400 });
    if (typeof body?.email === 'string' && body.email.trim().toLowerCase() !== email.toLowerCase()) {
      return NextResponse.json({ error: '요청 이메일이 사용자 정보와 일치하지 않습니다.' }, { status: 400 });
    }

    const auth = adminAuth.getAuth();
    let authUid: string | null = null;
    let signedInBefore = false;
    try {
      const rec = await auth.getUserByEmail(email);
      authUid = rec.uid;
      signedInBefore = !!rec.metadata?.lastSignInTime;
    } catch (e: any) {
      if (e?.code !== 'auth/user-not-found') throw e;
    }

    // 이미 쓰이고 있는 로그인 계정을 건드리는 경우(= 남의 비밀번호 초기화)는 HR 마스터만.
    //  · 대상 문서 ID 가 로그인 계정 UID — placeholder(임의 ID)가 아니라 실사용자 문서라는 뜻
    //  · 연결할 로그인 계정이 한 번이라도 로그인했음
    if (!gate.isHrMaster) {
      let docIdIsAuthAccount = false;
      try {
        await auth.getUser(placeholderId);
        docIdIsAuthAccount = true;
      } catch (e: any) {
        if (e?.code !== 'auth/user-not-found' && e?.code !== 'auth/invalid-uid') throw e;
      }
      if (docIdIsAuthAccount || signedInBefore) {
        return NextResponse.json({
          error: '이미 사용 중인 로그인 계정입니다. 이 경우 등록(비밀번호 초기화 포함)은 HR 마스터만 할 수 있습니다.',
        }, { status: 403 });
      }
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
