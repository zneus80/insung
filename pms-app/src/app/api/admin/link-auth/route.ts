export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { getApp } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr, isMasterOnlyAccount } from '@/lib/api-auth';
import { NEW_ACCOUNT_PASSWORD, RESET_PASSWORD } from '@/lib/initial-password';

/**
 * 직접 등록 — '초대 대기' 상태의 사용자(placeholder 문서)에게 로그인 계정을 만들어 연결한다.
 *
 *  · 같은 이메일의 로그인 계정이 없으면 새로 만들고(초기 비밀번호), 있으면 그 계정에 연결(비밀번호 초기화)
 *  · 연결 후 users 문서는 로그인 계정 UID 로 옮기고, 첫 로그인 때 비밀번호를 반드시 바꾸도록 표시
 *  · 대기 문서가 조직의 책임자로 지정돼 있었으면 그 지정도 새 문서로 옮긴다(2026-12-29 — 문서 id 가 바뀌어 책임자 지정이 끊기지 않게)
 *  · 문서 옮기기·책임자 지정 옮기기·대기 문서 삭제·감사 로그('계정 등록')는 한 트랜잭션이다. 트랜잭션 안에서 대기 문서를 다시 읽어 확인한다
 *    (로그인 계정을 만드는 사이에 대기 문서가 지워지거나 바뀐 경우, 옮길 자리에 문서가 생긴 경우에는 옮기지 않는다)
 *  · 옮기지 못해도 로그인 계정은 지우지 않는다(종전과 같다 — 다시 등록하면 그 계정에 연결된다).
 *    지우는 쪽이 더 위험하다: 트랜잭션은 반영된 뒤에도 응답을 받지 못하면 다시 실행되고, 같은 사람을 두 요청이 동시에 등록할 수도 있어서
 *    '옮기지 못했다'는 판단만으로 지우면 정상 등록된 사람의 로그인 계정이 지워질 수 있다.
 *    대신 기록을 남긴다 — 옮기기 전에 이 요청이 로그인 계정을 이미 건드렸으므로(비밀번호 초기화, 또는 새로 만듦),
 *    옮기지 못한 경우에도 그 사실을 감사 로그('비밀번호 초기화')에 남기고 요청자에게 알린다.
 *
 * ⚠️ 보안(2026-12 강화) — 이 API 는 HR 관리자도 호출할 수 있으므로 계정 탈취 경로가 되지 않도록 한다.
 *  · 대상은 '한 번도 활성화된 적 없는' placeholder 만(활성·비활성화된 실사용자 문서는 거부).
 *    활성 여부는 로그인·보안 규칙·초대 수락과 같이 "정확히 false 가 아니면 활성"으로 본다 — 활성 표시 칸이 없는 문서도 대기 문서가 아니다
 *  · 이메일은 placeholder 문서의 값만 사용(요청으로 남의 이메일을 지정해 그 계정 비밀번호를 초기화하는 것 차단)
 *  · 그 이메일의 로그인 계정에 이미 users 문서가 있으면 거부(실사용자 계정 덮어쓰기·권한 이전 차단)
 *  · HR 권한 계정(HR 마스터·HR 관리자)·최고관리자·CEO 조회 권한이 걸린 placeholder 는 HR 마스터만 처리
 *    — 비밀번호 초기화·사용자 삭제와 같은 기준(lib/api-auth isMasterOnlyAccount, 2026-12-30 개발자 결정).
 *    직접 등록은 요청자가 초기 비밀번호를 아는 로그인 계정을 만드는 일이라 비밀번호 초기화와 같은 힘을 가진다.
 *    (종전에는 HR 마스터 표시·최고관리자 역할만 막아서, HR 관리자 표시가 붙은 대기 계정을 HR 관리자가 직접 등록할 수 있었다)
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
    if (ph.isActive !== false || ph.wasActivated === true) {
      return NextResponse.json({ error: '이미 활성화된 적이 있는 사용자입니다. 직접 등록은 초대 대기 상태에서만 가능합니다.' }, { status: 409 });
    }
    // HR 권한 계정·최고관리자·CEO 조회 계정의 대기 문서는 HR 마스터만 등록한다 — 비밀번호 초기화·삭제와 같은 판정(isMasterOnlyAccount).
    //  권한 표시는 '없음·false' 가 아니면 모두 해당 계정으로 취급한다(true 가 아닌 값으로 검사를 비켜 가는 것 차단)
    if (!gate.isHrMaster && isMasterOnlyAccount(ph)) {
      return NextResponse.json({ error: 'HR 권한 계정(HR 마스터·HR 관리자)과 최고관리자 계정은 HR 마스터만 등록할 수 있습니다.' }, { status: 403 });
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

    // placeholder 내용을 로그인 계정 UID 문서로 옮긴다 — 한 트랜잭션으로 한다(2026-12-29).
    //  · 대기 문서를 다시 읽어 확인한다 — 위에서 확인한 뒤 로그인 계정을 만드는 사이에 지워졌거나(등록 취소) 권한·이메일·상태가 바뀌었으면 옮기지 않는다.
    //  · 옮길 자리(users/{로그인 계정 id})에 그 사이 문서가 생겼으면(같은 순간의 초대 수락 등) 덮어쓰지 않는다.
    //  · 초대 대기 상태에서 조직의 책임자로 지정돼 있었으면 지정을 새 계정으로 옮긴다.
    //    사용자 문서 id 가 바뀌므로(대기 문서 id → 로그인 계정 id) 그대로 두면 책임자 칸이 없는 사람을 가리키고,
    //    평가 권한을 '책임자로 지정된 사람'에게만 주는 기준(lib/approval-filters.ts)에서 그 사람은 책임자가 아닌 것으로 판정된다.
    //  · 감사 로그도 함께 남긴다 — 이 등록은 요청자가 초기 비밀번호를 아는 로그인 계정을 만드는 일이고, 책임자 지정까지 따라갈 수 있어서다.
    const newUid: string = authUid;
    const newRef = db.collection('users').doc(newUid);
    const sameDoc = placeholderId === newUid;
    // 감사 로그 문서의 id 를 미리 정해 둔다 — 트랜잭션은 반영된 뒤에도 응답을 받지 못하면(시간 초과 등) 처음부터 다시 실행된다.
    //  다시 실행됐을 때 이 문서가 있으면 앞선 실행이 이미 반영된 것이므로, 다시 쓰지 않고 같은 결과를 돌려준다.
    const auditRef = db.collection('auditLogs').doc();
    const actor = { actorId: gate.uid, actorName: gate.name || gate.uid };
    const actorLabel = gate.isHrMaster ? 'HR 마스터' : 'HR 관리자';
    type MoveOut = { ok: true } | { ok: false; status: number; error: string };
    const CHANGED: MoveOut = {
      ok: false, status: 409,
      error: '등록하는 사이에 사용자 정보가 바뀌었습니다. 목록을 새로 고친 뒤 다시 시도하세요. '
        + (linkedExisting
          ? '(이 이메일의 로그인 계정은 비밀번호가 초기 비밀번호로 바뀐 상태입니다.)'
          : '(이 이메일의 로그인 계정은 만들어진 채 남아 있습니다 — 다시 등록하면 그 계정에 연결됩니다.)'),
    };
    const TAKEN: MoveOut = {
      ok: false, status: 409,
      error: '등록하는 사이에 이 이메일의 계정이 먼저 등록되었습니다. 사용자 목록을 새로 고쳐 확인하세요. '
        + '이 요청으로 그 계정의 로그인 비밀번호가 바뀌었을 수 있습니다(첫 로그인 때 바꾸도록 표시했습니다) — 본인이 로그인하지 못하면 비밀번호 초기화를 해 주세요.',
    };
    const moveOut: MoveOut = await db.runTransaction(async (tx): Promise<MoveOut> => {
      // (트랜잭션의 읽기는 모두 쓰기보다 먼저)
      const done = await tx.get(auditRef);
      const cur = await tx.get(placeholderRef);
      const target = sameDoc ? null : await tx.get(newRef);
      const led = sameDoc ? null : await tx.get(db.collection('organizations').where('leaderId', '==', placeholderId));
      const p = cur.data() ?? {};
      // 그 로그인 계정 id 로 등록된 사용자 문서가 이미 있는가 — 같은 순간의 초대 수락·다른 요청의 직접 등록으로 생긴 문서,
      //  또는 (대기 문서가 로그인 계정 id 로 만들어져 있던 옛 자료에서) 그 문서가 그 사이 활성화된 경우
      const registered = sameDoc
        ? cur.exists && (p.isActive !== false || p.wasActivated === true)
        : target?.exists === true;
      if (done.exists) {
        // 앞선 실행이 이미 반영됐다 — 다시 쓰지 않고 같은 결과를 돌려준다
        if (done.data()?.action === 'USER_REGISTER') return { ok: true };
        return registered ? TAKEN : CHANGED;
      }
      // 이 요청은 위에서 그 이메일의 로그인 계정을 이미 건드렸다. 등록하지 못하는 경우에도 그 사실은 감사 로그에 남긴다.
      const touched = linkedExisting ? '의 비밀번호를 초기 비밀번호로 초기화함(사용 중지 상태였다면 해제됨)' : '을 초기 비밀번호로 새로 만듦';

      // 먼저 등록된 계정이 있다 — 덮어쓰지 않는다. 대기 문서 확인보다 먼저 본다(초대 수락이 먼저 끝나면 대기 문서는 이미 정리돼 있다).
      //  비밀번호만 바뀌고 아무 표시도 없는 계정이 되지 않게, 첫 로그인 때 바꾸도록 표시한다(비밀번호 초기화와 같은 처리).
      if (registered) {
        const reg = (sameDoc ? p : target?.data()) ?? {};
        tx.update(newRef, { mustChangePassword: true, updatedAt: FieldValue.serverTimestamp() });
        tx.set(auditRef, {
          action: 'PASSWORD_RESET',
          ...actor,
          targetId: newUid,
          targetName: typeof reg.name === 'string' ? reg.name : '',
          details: `${actorLabel} 직접 등록 도중 같은 이메일(${email})의 계정이 먼저 등록됨 — 이 요청은 등록하지 않음. `
            + `그 전에 이 요청이 그 로그인 계정${touched}. 첫 로그인 때 비밀번호를 바꾸도록 표시함`,
          createdAt: FieldValue.serverTimestamp(),
        });
        return TAKEN;
      }

      if (!cur.exists || p.isActive !== false || p.wasActivated === true
        || String(p.email ?? '').trim().toLowerCase() !== email.toLowerCase()
        || (!gate.isHrMaster && isMasterOnlyAccount(p))) {
        tx.set(auditRef, {
          action: 'PASSWORD_RESET',
          ...actor,
          targetId: newUid,
          targetName: typeof p.name === 'string' ? p.name : '',
          details: `${actorLabel} 직접 등록 도중 등록 대기 정보가 바뀌어(삭제·이메일·상태·권한) 등록하지 않음. `
            + `그 전에 이 요청이 ${email} 의 로그인 계정${touched}. 등록되지 않은 로그인 계정으로 남음`,
          createdAt: FieldValue.serverTimestamp(),
        });
        return CHANGED;
      }
      tx.set(newRef, {
        ...p,
        id: newUid,
        email,
        isActive: true,
        wasActivated: true,
        mustChangePassword: true,
        createdAt: p.createdAt ?? FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const movedSeats: string[] = [];
      for (const d of led?.docs ?? []) {
        tx.update(d.ref, { leaderId: newUid, updatedAt: FieldValue.serverTimestamp() });
        movedSeats.push(String(d.data()?.name ?? d.id));
      }
      if (!sameDoc) tx.delete(placeholderRef);
      tx.set(auditRef, {
        action: 'USER_REGISTER',
        ...actor,
        targetId: newUid,
        targetName: typeof p.name === 'string' ? p.name : '',
        details: `${actorLabel} 직접 등록 · ${email} · 역할 ${String(p.role ?? '')}`
          + ` · ${linkedExisting ? '있던 로그인 계정에 연결(비밀번호 초기화)' : '로그인 계정 새로 만듦'}`
          + (movedSeats.length > 0 ? ` · 책임자 지정 옮김: ${movedSeats.join(', ')}` : ''),
        createdAt: FieldValue.serverTimestamp(),
      });
      return { ok: true };
    });
    // 옮기지 못한 경우에도 로그인 계정은 그대로 둔다(파일 머리말 참고) — 다시 등록하면 그 계정에 연결된다.
    if (!moveOut.ok) return NextResponse.json({ error: moveOut.error }, { status: moveOut.status });

    return NextResponse.json({ ok: true, uid: authUid, password, linkedExisting });
  } catch (e: any) {
    console.error('[link-auth] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
