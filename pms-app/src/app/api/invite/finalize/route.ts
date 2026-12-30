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
 *    그래서 문서 생성은 여기서만 하고, 값은 HR 이 적어 둔 것(초대 대기 문서)만 사용한다. (firestore.rules 도 본인 생성 차단)
 *
 * 입력: { token: string, idToken: string }
 *  1) idToken 검증 → 호출자 uid·email 확보
 *  2) 초대 문서 확인: 이메일 일치(초대 대상 본인) · 만료 · 이미 사용됨 여부
 *  3) 초대장이 가리키는 초대 대기 문서(placeholder) 확인 — 비활성화된 계정이면 거부
 *  4) users/{uid} 생성(초대 대기 문서의 지금 역할·조직·이름·직책 + 인사 정보)
 *  5) placeholder users 문서 삭제(있고 uid 와 다를 때) — 그 대기 문서가 조직의 책임자로 지정돼 있었으면 지정을 새 계정으로 옮긴다
 *  6) 초대 사용처리(usedAt, userId=uid)
 *  7) 감사 로그('계정 등록') — 계정이 만들어졌을 때(옮긴 책임자 지정 포함), 이미 등록된 계정이 책임자로 지정된 대기 문서를 정리했을 때
 *  2)~7) 은 한 트랜잭션이다 — 확인한 내용과 쓰는 내용이 어긋나지 않는다(확인 직후 초대가 취소되거나 역할이 바뀌는 경우 포함).
 *
 * 이미 있는 본인 문서는 덮어쓰지 않는다 (2026-12-29):
 *  · 본인 문서(users/{로그인 계정 id})가 있고 '정확히 비활성(isActive === false)'이 아니면 등록된 계정이다 — 다시 쓰지 않는다.
 *    로그인·보안 규칙·서버 권한이 모두 "정확히 false 가 아니면 활성"으로 보므로 여기서도 같은 기준을 쓴다.
 *    (종전에는 isActive 가 true 일 때만 등록된 계정으로 봐서, 활성 표시 칸이 없는 계정은 초대 수락으로 역할·소속이 통째로 바뀌고 HR 권한 표시가 지워졌다.
 *     HR 관리자가 자기 문서의 활성 표시 칸을 지운 뒤 자기 이메일 앞으로 만든 초대를 수락해 스스로 역할·소속을 바꾸는 길이기도 했다)
 *  · 비활성인 본인 문서는 초대장이 바로 그 문서를 가리키는 '초대 대기 문서'(옛 자료 — 대기 문서가 로그인 계정 id 로 만들어진 경우)일 때만 받는다.
 *
 * 책임자 지정 옮기기 (2026-12-29):
 *  · 초대 대기 상태에서 조직의 책임자로 지정된 사람이 가입하면 사용자 문서 id 가 바뀐다(대기 문서 id → 로그인 계정 id).
 *    조직의 책임자 칸이 옛 id 로 남으면, 평가 권한을 '책임자로 지정된 사람'에게만 주는 기준(lib/approval-filters.ts)에서
 *    그 사람은 책임자가 아닌 것으로 판정된다. 그래서 계정을 대기 문서에서 만들 때 책임자 지정도 함께 옮긴다.
 *  · 이미 등록된 계정의 재시도에서는 옮기지 않는다(대기 문서에 걸린 지정을 다른 계정이 가져가지 못하게).
 *
 * 초대장은 '열쇠', 내용은 초대 대기 문서 (2026-12-29):
 *  · 역할·소속·이름·직책은 **초대 대기 문서의 지금 값**을 쓴다. 종전에는 초대장을 보낼 때 적힌 값을 써서,
 *    초대를 보낸 뒤 사용자 관리에서 고친 내용(예: 임원 → 팀원, 소속 변경)이 가입할 때 사라졌고,
 *    다시 보내기 전의 옛 초대 주소로 가입하면 고치기 전 역할·소속의 계정이 만들어졌다.
 *  · 최고 권한 역할(CEO·HR_ADMIN)은 초대장과 대기 문서가 **둘 다 같은 역할**일 때만 — 한쪽만 최고 권한이면 거절한다.
 *    (최고관리자 초대장은 HR 마스터·최고관리자만 만들 수 있다. 대기 문서만 보고 주면 HR 관리자가 만든 팀원 초대장으로
 *     최고관리자 대기 문서를 가리켜 그 권한을 얻을 수 있고, 초대장만 보고 주면 역할을 낮춘 뒤에도 옛 초대장이 통한다)
 *
 * 초대 대기 문서에서 옮기는 것과 옮기지 않는 것 (2026-12-29):
 *  · 옮긴다 — 권한이 아닌 인사 정보·상태(입사일·직급·팀장 대행·휴직·내부 관리 표시). 종전에는 초대장 값만 써서 모두 빠졌다.
 *  · '최고관리자 조회 권한' 표시는 **최고관리자 역할 초대에서만** 옮긴다 — 이 표시가 빠지면 조회 전용으로 만든 계정이
 *    쓰기까지 하는 최고관리자가 된다(쓰기 제한을 유지하려는 것). 다른 역할에 붙은 조회 표시는 화면 권한이므로 옮기지 않는다.
 *  · HR 관리자·HR 마스터 권한은 옮기지 않는다(가입 뒤 HR 마스터가 부여) — 초대장은 HR 관리자도 만들 수 있고 가입이 열려 있어,
 *    권한이 실린 대기 문서를 가리키는 초대장을 따로 만들어 수락하면 그 권한을 얻게 된다.
 *  · 원칙: 초대 수락으로 '제한'은 따라가고 '권한'은 따라가지 않는다.
 *  · 초대장은 살아 있는 초대 대기 문서를 가리켜야 한다 — 대기 문서가 지워졌으면(초대 취소) 수락을 거절한다.
 */
const KNOWN_ROLES = ['MEMBER', 'TEAM_LEAD', 'EXECUTIVE', 'CEO', 'HR_ADMIN'];
const TOP_ROLES = ['CEO', 'HR_ADMIN'];

/** 초대 대기 문서에서 새 계정으로 옮길 값 — 권한이 아닌 것만, 형식이 맞는 것만 */
function carryFromPending(p: FirebaseFirestore.DocumentData, role: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ['hireDate', 'rank', 'leaveChangedBy']) {
    if (typeof p[k] === 'string' && p[k] && p[k].length <= 200) out[k] = p[k];
  }
  for (const k of ['isActingLead', 'isOnLeave', 'viewTag']) {
    if (typeof p[k] === 'boolean') out[k] = p[k];
  }
  if (p.leaveChangedAt && typeof p.leaveChangedAt.toDate === 'function') out.leaveChangedAt = p.leaveChangedAt;
  // 조회 전용 표시 — 최고관리자 역할일 때만(쓰기 제한 유지). 판정은 lib/ceo-viewer.ts 와 같다: 표시가 조금이라도 있으면 조회 전용
  if (role === 'CEO' && p.isCeoViewer !== undefined && p.isCeoViewer !== false) out.isCeoViewer = true;
  return out;
}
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
    const invRef = db.collection('invitations').doc(token);
    const mineRef = db.collection('users').doc(uid);

    type Out = { status: number; body: Record<string, unknown> };
    const fail = (status: number, error: string): Out => ({ status, body: { error } });
    /** 최고 권한 역할이 한쪽에라도 있으면 초대장과 대기 문서의 역할이 같아야 한다 */
    const topRoleMismatch = (invRole: unknown, pendingRole: unknown) =>
      (TOP_ROLES.includes(invRole as string) || TOP_ROLES.includes(pendingRole as string)) && invRole !== pendingRole;

    const out = await db.runTransaction(async (tx): Promise<Out> => {
      // 2) 초대 문서 확인
      const invSnap = await tx.get(invRef);
      if (!invSnap.exists) return fail(404, '초대 정보를 찾을 수 없습니다.');
      const inv = invSnap.data() ?? {};
      const invEmail = String(inv.email ?? '').trim().toLowerCase();
      // 초대 대상 본인만 마무리 가능 — 양쪽 이메일이 모두 있고 일치해야 함(빈 값 통과 금지)
      if (!invEmail || !callerEmail || invEmail !== callerEmail) {
        return fail(403, '초대 이메일과 로그인 계정이 일치하지 않습니다.');
      }
      // 이미 사용된 초대 — 같은 계정의 재시도면 그대로 성공 처리(문서를 다시 쓰지 않음: 이후 HR 이 바꾼 역할을 되돌리지 않도록),
      // 다른 계정이면 거부
      if (inv.usedAt) {
        if (inv.userId === uid) return { status: 200, body: { ok: true, alreadyUsed: true } };
        return fail(409, '이미 사용된 초대입니다.');
      }
      // 만료 확인
      const exp = inv.expiresAt?.toDate ? inv.expiresAt.toDate() : (inv.expiresAt ? new Date(inv.expiresAt) : null);
      if (exp && exp.getTime() < Date.now()) {
        return fail(410, '만료된 초대입니다. HR 관리자에게 재발송을 요청하세요.');
      }

      // 3) placeholder 확인 — 초대장이 가리키는 문서가 '진짜 초대 대기 문서'일 때만 그 값으로 계정을 만들고 뒤에서 정리(삭제)한다.
      //    초대장의 userId 는 HR 관리자가 적는 값이라 그대로 믿으면, 남의 사용자 문서(HR 마스터 포함)를 가리키는
      //    초대장으로 그 문서를 지울 수 있다. 문서 상태와 로그인 계정 유무를 서버에서 직접 확인한다.
      const placeholderId: string | undefined =
        typeof inv.userId === 'string' && inv.userId && inv.userId.length <= 128 && !inv.userId.includes('/') ? inv.userId : undefined;
      const phRef = placeholderId && placeholderId !== uid ? db.collection('users').doc(placeholderId) : null;
      // (트랜잭션의 읽기는 모두 쓰기보다 먼저 — 대기 문서와 본인 문서를 여기서 함께 읽는다)
      const phSnap = phRef ? await tx.get(phRef) : null;
      const mine = await tx.get(mineRef);
      const ledByPlaceholder = phRef ? await tx.get(db.collection('organizations').where('leaderId', '==', phRef.id)) : null;

      let deletePlaceholder = false;
      let pending: FirebaseFirestore.DocumentData | null = null;   // 확인된 초대 대기 문서
      if (phRef && phSnap?.exists) {
        const p = phSnap.data() ?? {};
        // '활성화됐다가 비활성화된' 계정이면 거부(관리자가 막은 계정의 재가입 방지)
        if (p.wasActivated === true && p.isActive === false) {
          return fail(403, '관리자가 비활성화한 계정입니다. HR 관리자에게 문의하세요.');
        }
        let hasAuthAccount = false;
        try {
          await getAuth(adminApp()).getUser(phRef.id);
          hasAuthAccount = true;
        } catch (e: unknown) {
          const code = (e as { code?: string } | null)?.code;
          if (code !== 'auth/user-not-found' && code !== 'auth/invalid-uid') throw e;
        }
        const phEmail = String(p.email ?? '').trim().toLowerCase();
        // 활성 사용자·활성화 이력·로그인 계정이 있는 문서, 다른 사람(이메일 불일치)의 문서는 초대 대기 문서가 아니다.
        //  이메일은 정확히 같아야 한다(대기 문서의 값을 새 계정으로 옮기므로, 이메일이 비어 있는 문서도 받지 않는다).
        //  역할이 적혀 있지 않거나 모르는 값인 문서도 받지 않는다(그 역할로 계정을 만들기 때문).
        //  활성 여부는 "정확히 false 가 아니면 활성"으로 본다(규칙·서버 권한과 같은 기준) — 활성 표시 칸이 없는 문서도 대기 문서가 아니다.
        if (p.isActive !== false || p.wasActivated === true || hasAuthAccount || phEmail !== invEmail || !KNOWN_ROLES.includes(p.role)) {
          return fail(409, '초대 정보가 올바르지 않습니다. HR 관리자에게 초대 재발송을 요청하세요.');
        }
        // 최고 권한 역할은 초대장과 대기 문서가 같을 때만 — 초대 뒤 역할을 낮춘 계정이 옛 초대장으로 가입하는 것,
        //  팀원 초대장으로 최고관리자 대기 문서를 가리켜 그 문서를 지우거나 그 역할을 얻는 것을 모두 막는다
        if (topRoleMismatch(inv.role, p.role)) {
          return fail(409, '초대 정보가 바뀌었습니다. HR 관리자에게 초대 재발송을 요청하세요.');
        }
        pending = p;
        deletePlaceholder = true;
      }

      // 4) 본인 users 문서 생성 — 역할·조직은 HR 이 적은 값(초대 대기 문서)만 사용. 클라이언트 입력은 일절 쓰지 않는다.
      if (!inv.role) return fail(400, '초대 정보에 역할이 없습니다. HR 관리자에게 문의하세요.');
      if (!KNOWN_ROLES.includes(inv.role)) return fail(400, '초대 정보의 역할이 올바르지 않습니다. HR 관리자에게 문의하세요.');
      //    이미 활성 사용자로 등록된 계정이면 문서를 다시 쓰지 않는다 — 초대로 덮어쓰면 HR 권한·입사일 등
      //    기존 정보가 사라진다(자기 이메일로 온 초대를 수락하게 해 HR 마스터 권한을 지우는 것도 차단).
      //    이 경우(같은 사람 앞으로 대기 문서가 중복으로 만들어진 경우 등)에도 아래 정리(placeholder 삭제·사용처리)는 계속한다.
      const text = (v: unknown, fallback: unknown) => (typeof v === 'string' && v ? v : (typeof fallback === 'string' ? fallback : ''));
      const mineData = mine.data() ?? {};
      // 본인 문서가 있고 '정확히 비활성'이 아니면 등록된 계정이다(활성 표시 칸이 없거나 true 가 아닌 값이어도 다른 모든 판정에서 활성 계정이다)
      const alreadyRegistered = mine.exists && mineData.isActive !== false;
      if (mine.exists && !alreadyRegistered) {
        // 관리자가 비활성화한 본인 계정은 초대장으로 되살릴 수 없다(placeholder 쪽만 확인하면 남은 초대장으로 다시 활성화된다)
        if (mineData.wasActivated === true) {
          return fail(403, '관리자가 비활성화한 계정입니다. HR 관리자에게 문의하세요.');
        }
        // 비활성 본인 문서 — 초대장이 바로 이 문서를 가리키는 초대 대기 문서(옛 자료: 대기 문서가 로그인 계정 id 로 만들어져 있음)일 때만 받는다.
        //  이메일·역할 확인은 위의 대기 문서와 같은 기준. 다른 대기 문서를 가리키는 초대로는 이미 있는 본인 문서를 덮어쓰지 않는다.
        const isOwnPending = placeholderId === uid
          && String(mineData.email ?? '').trim().toLowerCase() === invEmail
          && KNOWN_ROLES.includes(mineData.role) && !topRoleMismatch(inv.role, mineData.role);
        if (!isOwnPending) {
          return fail(409, '이 로그인 계정에는 이미 직원 정보가 있습니다. HR 관리자에게 문의하세요.');
        }
        pending = mineData;
        deletePlaceholder = false;   // 본인 문서가 곧 대기 문서 — 지울 문서도, 옮길 책임자 지정도 없다(id 가 그대로다)
      }
      if (!alreadyRegistered) {
        // 초대장은 살아 있는 초대 대기 문서를 가리켜야 한다 — 대기 문서가 지워졌으면 초대가 취소된 것이다.
        //  (이미 등록된 계정의 재시도는 위에서 걸러진다: 대기 문서는 첫 시도에서 지워졌을 수 있다)
        if (!pending) {
          return fail(409, '초대가 취소되었거나 초대 정보가 바뀌었습니다. HR 관리자에게 초대 재발송을 요청하세요.');
        }
        tx.set(mineRef, {
          email: inv.email,                                     // 대기 문서의 이메일과 같다(위에서 확인)
          name: text(pending.name, inv.name),
          role: pending.role,                                   // 초대 대기 문서의 지금 역할(위에서 값·최고 권한 일치 확인)
          organizationId: typeof pending.organizationId === 'string' ? pending.organizationId : '',
          position: typeof pending.position === 'string' ? pending.position : '',
          ...carryFromPending(pending, pending.role),
          isActive: true,
          wasActivated: true,
          passwordChangedAt: FieldValue.serverTimestamp(),
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }

      // 5) placeholder users 문서 삭제 (위에서 초대 대기 문서로 확인된 경우만)
      //    그 대기 문서가 책임자로 지정돼 있던 조직 — 이번에 그 문서로 계정을 만든 경우에는 지정을 새 계정으로 옮기고,
      //    이미 등록된 계정이 정리만 하는 경우에는 옮기지 않는다(책임자 칸이 지워진 문서를 가리키게 된다 — 조직 관리에서 다시 지정해야 한다).
      const seatNames = deletePlaceholder && phRef ? (ledByPlaceholder?.docs ?? []).map(d => String(d.data()?.name ?? d.id)) : [];
      if (deletePlaceholder && phRef) {
        if (!alreadyRegistered && ledByPlaceholder) {
          for (const d of ledByPlaceholder.docs) tx.update(d.ref, { leaderId: uid, updatedAt: FieldValue.serverTimestamp() });
        }
        tx.delete(phRef);
      }

      // 6) 초대 사용처리
      tx.set(invRef, { usedAt: new Date(), userId: uid }, { merge: true });

      // 7) 감사 로그 — 가입으로 계정이 만들어진 것, 그리고 책임자 지정이 어디로 갔는지를 남긴다(2026-12-29).
      //    초대 대기 중에 지정된 책임자 자리는 가입한 계정이 이어받으므로, 누가 언제 그 자리를 이어받았는지 뒤에 확인할 수 있어야 한다.
      if (!alreadyRegistered && pending) {
        tx.set(db.collection('auditLogs').doc(), {
          action: 'USER_REGISTER',
          actorId: uid,
          actorName: text(pending.name, inv.name) || callerEmail,
          targetId: uid,
          targetName: text(pending.name, inv.name),
          details: `초대 수락으로 가입 · ${callerEmail} · 역할 ${String(pending.role)}`
            + (seatNames.length > 0 ? ` · 책임자 지정 옮김: ${seatNames.join(', ')}` : ''),
          createdAt: FieldValue.serverTimestamp(),
        });
      } else if (alreadyRegistered && seatNames.length > 0 && phRef) {
        tx.set(db.collection('auditLogs').doc(), {
          action: 'USER_REGISTER',
          actorId: uid,
          actorName: text(mineData.name, callerEmail),
          targetId: phRef.id,
          targetName: text(pending?.name, ''),
          details: `이미 등록된 계정(${callerEmail})이 초대를 수락 — 같은 이메일의 초대 대기 문서를 정리함`
            + ` · 그 문서에 걸려 있던 책임자 지정은 옮기지 않음(조직 관리에서 다시 지정 필요): ${seatNames.join(', ')}`,
          createdAt: FieldValue.serverTimestamp(),
        });
      }

      return { status: 200, body: { ok: true } };
    });

    return NextResponse.json(out.body, { status: out.status });
  } catch (e: unknown) {
    console.error('[invite/finalize] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
