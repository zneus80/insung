import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

/**
 * 서버 Route Handler 공용 권한 검증.
 * Authorization: Bearer <Firebase ID Token> 를 검증하고 호출자의 HR 권한을 확인한다.
 * Admin SDK 는 Firestore 규칙을 우회하므로, 특권 API 는 반드시 이 가드를 통과시켜야 한다.
 */

function adminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

/**
 * HR 마스터만 다룰 수 있는 계정인가 — HR 관리자(마스터 아님)가 비밀번호 초기화·삭제를 할 수 없는 대상.
 *  · HR 마스터, 최고관리자(role CEO), CEO 조회 권한(isCeoViewer) 계정
 *    — HR 관리자가 이 계정들의 비밀번호를 초기화하면 그 계정으로 로그인해 상위 권한·전사 평가 등급을 얻게 된다.
 *  · HR 관리자 계정(isHrAdmin, 옛 role HR_ADMIN)
 *    — HR 권한의 부여·해제는 HR 마스터의 일이고, 관리자끼리 서로의 계정으로 로그인하면 누가 한 일인지 가릴 수 없다.
 *  · 표시 값이 false 가 아니면 모두 해당 계정으로 취급한다(true 가 아닌 값으로 검사를 비켜 가는 것 차단)
 */
export function isMasterOnlyAccount(u: Record<string, unknown> | null | undefined): boolean {
  if (!u) return false;
  const flagged = (v: unknown) => v !== undefined && v !== null && v !== false;
  return flagged(u.isHrMaster) || flagged(u.isCeoViewer) || flagged(u.isHrAdmin)
    || u.role === 'CEO' || u.role === 'HR_ADMIN';
}

export type AuthResult =
  | { ok: true; uid: string; isHrAdmin: boolean; isHrMaster: boolean; name: string }
  | { ok: false; status: number; error: string };

/**
 * 요청자를 검증한다.
 *  - opts.master=true  → HR 마스터만 통과
 *  - 그 외             → HR 관리자(또는 마스터) 통과
 */
export async function requireHr(req: Request, opts: { master?: boolean } = {}): Promise<AuthResult> {
  const authHeader = req.headers.get('authorization') ?? '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!token) return { ok: false, status: 401, error: 'unauthorized' };

  let uid: string;
  try {
    uid = (await getAuth(adminApp()).verifyIdToken(token)).uid;
  } catch {
    return { ok: false, status: 401, error: 'invalid token' };
  }

  const snap = await getFirestore(adminApp()).collection('users').doc(uid).get();
  const u = snap.data();
  // 직원 정보가 없거나 비활성화된 계정은 HR 권한이 남아 있어도 통과시키지 않는다
  if (!u || u.isActive === false) return { ok: false, status: 403, error: 'forbidden: inactive user' };
  const isHrAdmin = u?.isHrAdmin === true || u?.isHrMaster === true || u?.role === 'HR_ADMIN';
  const isHrMaster = u?.isHrMaster === true;

  if (opts.master && !isHrMaster) {
    return { ok: false, status: 403, error: 'forbidden: HR master required' };
  }
  if (!opts.master && !isHrAdmin) {
    return { ok: false, status: 403, error: 'forbidden: HR admin required' };
  }
  return { ok: true, uid, isHrAdmin, isHrMaster, name: u?.name ?? '' };
}
