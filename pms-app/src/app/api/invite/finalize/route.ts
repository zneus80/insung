export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';

/**
 * 초대 수락 마무리 — users 문서 생성을 포함해 권한이 걸린 부분은 전부 서버(Admin SDK)에서 처리.
 *
 * 클라이언트가 createUserWithEmailAndPassword 로 Auth 계정을 만든 뒤(=본인 로그인 상태) 호출한다.
 * ⚠️ 보안: 본인 users 문서의 role·organizationId 를 클라이언트가 쓰면 누구나 자기 역할을 정할 수 있다(권한 상승).
 *    그래서 문서 생성은 여기서만 하고, 값은 '초대장'에 HR 이 적어둔 것만 사용한다. (firestore.rules 도 본인 생성 차단)
 *
 * 입력: { token: string, idToken: string }
 *  1) idToken 검증 → 호출자 uid·email 확보
 *  2) 초대 문서 확인: 이메일 일치(초대 대상 본인) · 만료 · 이미 사용됨 여부
 *  3) 비활성화된 계정이면 거부
 *  4) users/{uid} 생성(초대장의 역할·조직)
 *  5) placeholder users 문서 삭제(있고 uid 와 다를 때)
 *  6) 초대 사용처리(usedAt, userId=uid)
 */
function adminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

export async function POST(req: NextRequest) {
  try {
    const { token, idToken } = await req.json();
    if (!token || !idToken) {
      return NextResponse.json({ error: 'token, idToken 필요' }, { status: 400 });
    }

    // 1) 호출자 검증 (방금 비밀번호를 설정해 로그인한 본인)
    let caller;
    try {
      caller = await getAuth(adminApp()).verifyIdToken(idToken);
    } catch {
      return NextResponse.json({ error: 'invalid token' }, { status: 401 });
    }
    const uid = caller.uid;
    const callerEmail = (caller.email ?? '').toLowerCase();

    const db = getFirestore(adminApp());

    // 2) 초대 문서 확인
    const invRef = db.collection('invitations').doc(token);
    const invSnap = await invRef.get();
    if (!invSnap.exists) {
      return NextResponse.json({ error: '초대 정보를 찾을 수 없습니다.' }, { status: 404 });
    }
    const inv = invSnap.data() ?? {};
    const invEmail = String(inv.email ?? '').trim().toLowerCase();
    // 초대 대상 본인만 마무리 가능 — 양쪽 이메일이 모두 있고 일치해야 함(빈 값 통과 금지)
    if (!invEmail || !callerEmail || invEmail !== callerEmail) {
      return NextResponse.json({ error: '초대 이메일과 로그인 계정이 일치하지 않습니다.' }, { status: 403 });
    }
    // 이미 사용된 초대 — 같은 계정의 재시도면 그대로 성공 처리(문서를 다시 쓰지 않음: 이후 HR 이 바꾼 역할을 되돌리지 않도록),
    // 다른 계정이면 거부
    if (inv.usedAt) {
      if (inv.userId === uid) return NextResponse.json({ ok: true, alreadyUsed: true });
      return NextResponse.json({ error: '이미 사용된 초대입니다.' }, { status: 409 });
    }
    // 만료 확인
    const exp = inv.expiresAt?.toDate ? inv.expiresAt.toDate() : (inv.expiresAt ? new Date(inv.expiresAt) : null);
    if (exp && exp.getTime() < Date.now()) {
      return NextResponse.json({ error: '만료된 초대입니다. HR 관리자에게 재발송을 요청하세요.' }, { status: 410 });
    }

    // 3) placeholder 확인 — 초대장이 가리키는 문서가 '진짜 초대 대기 문서'일 때만 뒤에서 정리(삭제)한다.
    //    초대장의 userId 는 HR 관리자가 적는 값이라 그대로 믿으면, 남의 사용자 문서(HR 마스터 포함)를 가리키는
    //    초대장으로 그 문서를 지울 수 있다. 문서 상태와 로그인 계정 유무를 서버에서 직접 확인한다.
    const placeholderId: string | undefined =
      typeof inv.userId === 'string' && inv.userId && inv.userId.length <= 128 && !inv.userId.includes('/') ? inv.userId : undefined;
    let deletePlaceholder = false;
    if (placeholderId && placeholderId !== uid) {
      const ph = await db.collection('users').doc(placeholderId).get();
      if (ph.exists) {
        const p = ph.data() ?? {};
        // '활성화됐다가 비활성화된' 계정이면 거부(관리자가 막은 계정의 재가입 방지)
        if (p.wasActivated === true && p.isActive === false) {
          return NextResponse.json({ error: '관리자가 비활성화한 계정입니다. HR 관리자에게 문의하세요.' }, { status: 403 });
        }
        let hasAuthAccount = false;
        try {
          await getAuth(adminApp()).getUser(placeholderId);
          hasAuthAccount = true;
        } catch (e: any) {
          if (e?.code !== 'auth/user-not-found' && e?.code !== 'auth/invalid-uid') throw e;
        }
        const phEmail = String(p.email ?? '').trim().toLowerCase();
        // 활성 사용자·활성화 이력·로그인 계정이 있는 문서, 다른 사람(이메일 불일치)의 문서는 초대 대기 문서가 아니다
        if (p.isActive === true || p.wasActivated === true || hasAuthAccount || (phEmail && phEmail !== invEmail)) {
          return NextResponse.json({ error: '초대 정보가 올바르지 않습니다. HR 관리자에게 초대 재발송을 요청하세요.' }, { status: 409 });
        }
        deletePlaceholder = true;
      }
    }

    // 4) 본인 users 문서 생성 — 역할·조직은 초대장(HR 이 작성) 값만 사용. 클라이언트 입력은 일절 쓰지 않는다.
    if (!inv.role) return NextResponse.json({ error: '초대 정보에 역할이 없습니다. HR 관리자에게 문의하세요.' }, { status: 400 });
    //    이미 활성 사용자로 등록된 계정이면 문서를 다시 쓰지 않는다 — 초대장 값으로 덮어쓰면 HR 권한·입사일 등
    //    기존 정보가 사라진다(자기 이메일로 온 초대를 수락하게 해 HR 마스터 권한을 지우는 것도 차단).
    //    이전 시도가 문서 생성 직후 끊긴 재시도일 수 있으므로 아래 정리(placeholder 삭제·사용처리)는 계속한다.
    const mine = await db.collection('users').doc(uid).get();
    const alreadyRegistered = mine.exists && mine.data()?.isActive === true;
    if (!alreadyRegistered) {
      await db.collection('users').doc(uid).set({
        email: inv.email,
        name: inv.name ?? '',
        role: inv.role,
        organizationId: inv.organizationId ?? '',
        position: inv.position ?? '',
        isActive: true,
        wasActivated: true,
        passwordChangedAt: FieldValue.serverTimestamp(),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
    }

    // 5) placeholder users 문서 삭제 (위에서 초대 대기 문서로 확인된 경우만)
    if (deletePlaceholder && placeholderId) {
      try { await db.collection('users').doc(placeholderId).delete(); }
      catch (e) { console.error('[invite/finalize] placeholder 삭제 실패:', e); }
    }

    // 6) 초대 사용처리
    await invRef.set({ usedAt: new Date(), userId: uid }, { merge: true });

    return NextResponse.json({ ok: true });
  } catch (e: unknown) {
    console.error('[invite/finalize] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
