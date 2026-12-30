export const dynamic = 'force-dynamic';

/**
 * 근태현황(attendances — 연도별 개인 지각·결근 횟수, HR 입력) 읽기 (2026-12-30 개발자 결정).
 *
 * 왜: 종전에는 규칙이 '로그인한 재직자 누구나 읽기'였다. 화면은 평가자가 평가할 때만 보여 주지만,
 *     화면을 거치지 않고 직접 조회하면 일반 팀원도 전 직원의 지각·결근 횟수를 받을 수 있었다.
 *     그래서 규칙은 본인·HR·최고관리자만 직접 읽게 잠그고(firestore.rules), 평가자는 이 API 가 범위를 확인한 뒤 내려준다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { year, userId? }
 *   userId 있음 → 그 사람의 그 해 근태 한 건(없거나 볼 수 없으면 빈 목록 — 둘을 구분해 알려 주지 않는다)
 *   userId 없음 → 그 해 근태 가운데 요청자가 볼 수 있는 것 전부
 * 응답: { docs: [{ id, userId, organizationId, year, latenessCount, absenceCount, updatedAt }] }
 *
 * 볼 수 있는 사람:
 *   · 본인
 *   · HR 관리자·HR 마스터(근태 입력 담당) · 최고관리자(조회 권한 계정 포함 — 근태 관리 화면을 읽기 전용으로 본다)
 *   · 그 사람의 '지금 소속'이 요청자의 평가 자료 읽기 범위 안에 있는 평가자(팀장·본부장·임원)
 *     — 자기평가·육성면담서와 같은 범위 판정이다(lib/eval-authz.ts computeEvalReadScopeOrgIds · evalOwnerOrgId).
 *       근태는 그 해 평가의 참고 자료이므로 평가 자료와 같은 사람에게만 보인다.
 *       2026-12-30 개발자 원칙: 열람은 사람의 현재 소속 기준이고 기록은 사람을 따라간다 — 근태 문서에 적힌 소속(입력할 때의 소속)은
 *       판정에 쓰지 않는다. 떠난 사람의 근태(지난 연도 포함)는 새 조직의 평가자가 보고, 퇴사(비활성)한 사람의 근태는 본인·전체 열람자만 본다.
 * 입력한 사람(updatedBy)은 HR·최고관리자에게만 내려준다.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, Timestamp, type DocumentData } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { computeEvalReadScopeOrgIds, evalOwnerOrgId, isPlainDocId } from '@/lib/eval-authz';
import type { Organization } from '@/types';

const COL = 'attendances';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

function iso(v: unknown): string | null {
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v && typeof (v as { toDate?: unknown }).toDate === 'function') return ((v as { toDate: () => Date }).toDate()).toISOString();
  return null;
}

/** 내려줄 모양 — 횟수와 누구의 어느 해 것인지만. 입력한 사람은 전체 열람자에게만 */
function shape(id: string, d: DocumentData, full: boolean) {
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    id,
    userId: typeof d.userId === 'string' ? d.userId : '',
    organizationId: typeof d.organizationId === 'string' ? d.organizationId : '',
    year: d.year,
    latenessCount: count(d.latenessCount),
    absenceCount: count(d.absenceCount),
    updatedAt: iso(d.updatedAt),
    ...(full && typeof d.updatedBy === 'string' ? { updatedBy: d.updatedBy } : {}),
  };
}

export async function POST(req: NextRequest) {
  try {
    const app = getAdminApp();
    const db = getFirestore(app);

    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
    let uid: string;
    try { uid = (await getAuth(app).verifyIdToken(token)).uid; }
    catch { return NextResponse.json({ error: 'invalid token' }, { status: 401 }); }

    const me = (await db.collection('users').doc(uid).get()).data();
    // 직원 정보가 없거나 비활성화된 계정은 받지 않는다(다른 평가 읽기 경로와 같은 기준 — 정확히 false 일 때만 비활성)
    if (!me || me.isActive === false) return NextResponse.json({ error: 'user not found' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    // 연도는 2000~2100 의 정수만(다른 평가 경로와 같은 범위 — null·빈 값이 0 으로 읽혀 통과하지 않게)
    const year = Number(body?.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return NextResponse.json({ error: 'year 필요' }, { status: 400 });
    const hasTarget = body?.userId !== undefined && body?.userId !== null;
    const targetId = typeof body?.userId === 'string' ? body.userId : '';
    if (hasTarget && (!targetId || targetId.length > 128 || targetId.includes('/'))) {
      return NextResponse.json({ error: 'userId 형식이 올바르지 않습니다.' }, { status: 400 });
    }

    const role: string = typeof me.role === 'string' ? me.role : 'MEMBER';
    const orgId: string | undefined = typeof me.organizationId === 'string' && me.organizationId ? me.organizationId : undefined;
    // 전체 열람: HR 관리자·HR 마스터(옛 역할값 HR_ADMIN 포함) · 최고관리자(조회 권한 계정 포함)
    const allAccess = me.isHrMaster === true || me.isHrAdmin === true || role === 'HR_ADMIN' || role === 'CEO';

    // 평가 자료 읽기 범위 — 전체 열람자가 아닐 때, 남의 문서를 판정해야 할 때만 한 번 계산한다
    let scope: Set<string> | null = null;
    async function getScope(): Promise<Set<string>> {
      if (!scope) {
        const snap = await db.collection('organizations').get();
        const allOrgs = snap.docs.map(d => ({ id: d.id, ...d.data() })) as Organization[];
        scope = new Set(computeEvalReadScopeOrgIds(uid, role, orgId, allOrgs));
      }
      return scope;
    }
    // 근태 주인의 '지금 소속' — 계정이 없거나 비활성(퇴사)·소속 없음이면 null.
    //  한 건 조회는 그 사용자 문서 한 건만, 목록은 사용자 전체를 한 번 읽는다.
    const ownerOrgCache = new Map<string, string | null>();
    let allOwnersLoaded = false;
    async function ownerOrgOf(userId: unknown, list: boolean): Promise<string | null> {
      if (!isPlainDocId(userId)) return null;
      if (!ownerOrgCache.has(userId) && !allOwnersLoaded) {
        if (list) {
          const snap = await db.collection('users').get();
          snap.docs.forEach(u => ownerOrgCache.set(u.id, evalOwnerOrgId(u.data())));
          allOwnersLoaded = true;
        } else {
          const snap = await db.collection('users').doc(userId).get();
          ownerOrgCache.set(userId, snap.exists ? evalOwnerOrgId(snap.data()) : null);
        }
      }
      return ownerOrgCache.get(userId) ?? null;
    }
    // 문서에 적힌 소속이 아니라 주인의 지금 소속으로 본다(기록은 사람을 따라간다)
    async function canRead(d: DocumentData, list: boolean): Promise<boolean> {
      if (allAccess || d.userId === uid) return true;
      const s = await getScope();
      if (s.size === 0) return false;
      const ownerOrg = await ownerOrgOf(d.userId, list);
      return !!ownerOrg && s.has(ownerOrg);
    }

    if (hasTarget) {
      const snap = await db.collection(COL).doc(`${targetId}_${year}`).get();
      const d = snap.data();
      // 문서의 주인·연도가 요청과 다르면(문서 ID 와 내용이 어긋난 자료) 내려주지 않는다
      if (!snap.exists || !d || d.userId !== targetId || d.year !== year) return NextResponse.json({ docs: [] });
      if (!(await canRead(d, false))) return NextResponse.json({ docs: [] });
      return NextResponse.json({ docs: [shape(snap.id, d, allAccess)] });
    }

    const snap = await db.collection(COL).where('year', '==', year).get();
    const docs: ReturnType<typeof shape>[] = [];
    for (const s of snap.docs) {
      const d = s.data();
      // 한 건 조회와 같은 기준 — 문서 ID 와 내용(주인·연도)이 어긋난 자료는 누구에게도 내려주지 않는다
      //  (화면은 목록을 사람별로 묶어 쓰므로, 어긋난 문서가 섞이면 그 사람의 진짜 근태를 가릴 수 있다)
      if (s.id !== `${d.userId}_${year}`) continue;
      if (await canRead(d, true)) docs.push(shape(s.id, d, allAccess));
    }
    return NextResponse.json({ docs });
  } catch (e: unknown) {
    console.error('[evaluation/attendance] failed:', e instanceof Error ? e.message : e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
