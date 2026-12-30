export const dynamic = 'force-dynamic';

/**
 * 평가 부속 문서(자기평가·연말평가·육성면담서) 읽기 프록시 (옵션 E, Phase 3).
 * docId = `${userId}_${year}` 구조의 3개 컬렉션을 공통 처리한다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { collection, mode, userId?, userIds?, year }
 *   collection: 'selfEvaluations' | 'yearEndEvals' | 'mentoringForms'
 *   mode: 'single'  → { userId, year }
 *         'byUsers' → { userIds[], year }
 *
 * 권한: 본인(userId===요청자) OR HR(관리자·마스터)/CEO OR 문서 주인의 '지금 소속'이 내 스코프 내.
 *   (규칙은 owner/HR/CEO 직접 read 만 허용 → 팀장·임원의 타인 조회는 이 프록시 경유)
 *   2026-12-30 개발자 원칙: 열람은 사람의 현재 소속 기준이고 기록은 사람을 따라간다 — 문서에 적힌 소속(organizationId)은
 *   판정에 쓰지 않는다(lib/eval-authz.ts evalOwnerOrgId). 조직을 떠난 사람의 문서(지난 연도 포함)는 새 조직의 책임자가 받고,
 *   퇴사(비활성)한 사람의 문서는 본인·전체 열람자만 받는다.
 *
 * 제출 전 육성면담서(2026-12-29): 작성 중이거나 수정 허가로 다시 작성 중인 육성면담서의 내용은 본인과 전체 열람자만 받는다.
 *   범위 안의 평가자(팀장·본부장·임원)에게는 상태만 내려준다 — 평가 화면은 제출 전 내용을 가려 두는데,
 *   내용이 응답에 실려 있으면 같은 화면의 AI 성과 요약에 초안이 그대로 들어간다.
 *   (자기평가는 평가 화면이 '작성중'으로 표시하며 보여 주는 자료라 종전대로다)
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, Firestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { computeEvalReadScopeOrgIds, evalOwnerOrgId, isPlainDocId } from '@/lib/eval-authz';
import type { Organization } from '@/types';

const ALLOWED_COLLECTIONS = ['selfEvaluations', 'yearEndEvals', 'mentoringForms'] as const;
type FormCollection = (typeof ALLOWED_COLLECTIONS)[number];

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

/** Firestore Timestamp 를 ISO 문자열로 깊은 변환 (클라이언트가 Date 로 복원) */
function serialize(v: any): any {
  if (v == null) return v;
  if (v instanceof Timestamp || typeof v?.toDate === 'function') return v.toDate().toISOString();
  if (Array.isArray(v)) return v.map(serialize);
  if (typeof v === 'object') {
    const out: Record<string, any> = {};
    for (const k of Object.keys(v)) out[k] = serialize(v[k]);
    return out;
  }
  return v;
}

/** 제출 전 육성면담서에서 평가자에게 내려주는 칸 — 누구의 어느 해 문서이고 어떤 상태인지만(내용 없음) */
const DRAFT_STUB_FIELDS = ['userId', 'organizationId', 'cycleYear', 'status'] as const;

/** 문서를 보는 사람에 맞춰 내려줄 모양으로 만든다 */
function shapeForViewer(collection: FormCollection, id: string, data: FirebaseFirestore.DocumentData | undefined, full: boolean) {
  if (full || collection !== 'mentoringForms' || data?.status === 'SUBMITTED') return { ...serialize(data), id };
  const out: Record<string, unknown> = { id };
  for (const k of DRAFT_STUB_FIELDS) if (data?.[k] !== undefined) out[k] = data[k];
  return out;
}

async function loadAllOrgs(db: Firestore): Promise<Organization[]> {
  const snap = await db.collection('organizations').get();
  return snap.docs.map(d => ({ id: d.id, ...(d.data() as any) })) as Organization[];
}

export async function POST(req: NextRequest) {
  try {
    const app = getAdminApp();
    const auth = getAuth(app);
    const db = getFirestore(app);

    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });

    let uid: string;
    try {
      uid = (await auth.verifyIdToken(token)).uid;
    } catch {
      return NextResponse.json({ error: 'invalid token' }, { status: 401 });
    }

    const userSnap = await db.collection('users').doc(uid).get();
    const userData = userSnap.data();
    if (!userData || userData.isActive === false) return NextResponse.json({ error: 'user not found' }, { status: 403 });
    const role: string = userData.role ?? 'MEMBER';
    const orgId: string | undefined = userData.organizationId ?? undefined;
    const body = await req.json().catch(() => ({}));
    const collection: FormCollection = body.collection;
    // 전체 열람: HR마스터·CEO. HR관리자(마스터 아님)는 '육성면담서'만 전체 열람(전사 육성면담서 확인 업무) —
    // 자기평가·연말평가는 본인 역할 범위로만 본다(§6-1)
    const isHrAdminOnly = userData.isHrAdmin === true || role === 'HR_ADMIN';
    const allAccess = userData.isHrMaster === true || role === 'CEO' || (isHrAdminOnly && collection === 'mentoringForms');
    const mode: string = body.mode;
    const year = Number(body.year);
    if (!ALLOWED_COLLECTIONS.includes(collection)) return NextResponse.json({ error: 'invalid collection' }, { status: 400 });
    if (!Number.isFinite(year)) return NextResponse.json({ error: 'year 필요' }, { status: 400 });

    // 스코프는 비-allAccess 일 때만 1회 계산
    let scope: Set<string> | null = null;
    async function getScope(): Promise<Set<string>> {
      if (!scope) {
        const allOrgs = await loadAllOrgs(db);
        scope = new Set(computeEvalReadScopeOrgIds(uid, role, orgId, allOrgs));
      }
      return scope;
    }

    // 문서 주인의 '지금 소속' — 계정이 없거나 비활성(퇴사)·소속 없음이면 null (요청 한 번에 필요한 사용자 문서만 읽는다)
    const ownerOrgCache = new Map<string, string | null>();
    async function loadOwners(ids: unknown[]): Promise<void> {
      const need = Array.from(new Set(ids.filter(isPlainDocId))).filter(id => !ownerOrgCache.has(id));
      if (need.length === 0) return;
      const snaps = await db.getAll(...need.map(id => db.collection('users').doc(id)));
      snaps.forEach((snap, i) => ownerOrgCache.set(need[i], snap.exists ? evalOwnerOrgId(snap.data()) : null));
    }

    // 단일 문서 권한 판정 — 문서에 적힌 소속이 아니라 주인의 지금 소속으로 본다
    async function authorized(docUserId: unknown): Promise<boolean> {
      if (docUserId === uid || allAccess) return true;
      const s = await getScope();
      if (s.size === 0 || !isPlainDocId(docUserId)) return false;
      await loadOwners([docUserId]);
      const ownerOrg = ownerOrgCache.get(docUserId) ?? null;
      return !!ownerOrg && s.has(ownerOrg);
    }

    if (mode === 'single') {
      const targetUserId: string = body.userId;
      if (!targetUserId) return NextResponse.json({ error: 'userId 필요' }, { status: 400 });
      // 문서 경로에 넣을 수 없는 값(글자가 아닌 값, '/' 가 든 값 등)은 없는 사람으로 본다
      if (!isPlainDocId(targetUserId)) return NextResponse.json({ docs: [] });
      const snap = await db.collection(collection).doc(`${targetUserId}_${year}`).get();
      if (!snap.exists) return NextResponse.json({ docs: [] });
      const data = snap.data();
      const ownerId = data!.userId ?? targetUserId;
      if (!(await authorized(ownerId))) return NextResponse.json({ docs: [] });
      return NextResponse.json({ docs: [shapeForViewer(collection, snap.id, data, allAccess || ownerId === uid)] });
    }

    if (mode === 'byUsers') {
      // 문서 경로에 넣을 수 없는 값은 건너뛴다(한 건 때문에 요청 전체가 오류로 끝나지 않게)
      const userIds: string[] = (Array.isArray(body.userIds) ? body.userIds : []).filter(isPlainDocId);
      if (userIds.length === 0) return NextResponse.json({ docs: [] });
      const snaps = await db.getAll(...userIds.map(u => db.collection(collection).doc(`${u}_${year}`)));
      // 문서의 주인 — 문서에 적힌 userId, 그 칸이 없는 옛 문서는 문서 ID(사용자_연도)의 사용자(한 건 조회와 같은 기준).
      //  이 문서들은 본인만 자기 ID 로 만들 수 있다(firestore.rules formOwnerCreateOk).
      const ownerIdOf = (i: number): unknown => snaps[i].data()?.userId ?? userIds[i];
      // 남의 문서가 섞여 있으면 주인들의 지금 소속을 한 번에 읽어 둔다(문서마다 따로 읽지 않게)
      if (!allAccess && (await getScope()).size > 0) {
        await loadOwners(snaps.map((snap, i) => (snap.exists ? ownerIdOf(i) : uid)).filter(id => id !== uid));
      }
      const out: any[] = [];
      for (let i = 0; i < snaps.length; i++) {
        const snap = snaps[i];
        if (!snap.exists) continue;
        const ownerId = ownerIdOf(i);
        if (await authorized(ownerId)) out.push(shapeForViewer(collection, snap.id, snap.data()!, allAccess || ownerId === uid));
      }
      return NextResponse.json({ docs: out });
    }

    return NextResponse.json({ error: 'invalid mode' }, { status: 400 });
  } catch (e: any) {
    console.error('[evaluation/forms] failed:', e?.message, e?.stack);
    console.error('[evaluation/forms] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
