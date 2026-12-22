export const dynamic = 'force-dynamic';

/**
 * 개인평가(individualEvaluations) 읽기 프록시 (옵션 E).
 *
 * 클라이언트가 Firestore 를 직접 조회하지 않고 이 API 를 경유하게 하여,
 * 콘솔·curl 등 우회 경로를 서버에서 차단할 수 있는 기반을 만든다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 *
 * body: { mode: 'single' | 'org' | 'all', userId?, orgId?, year }
 *  - single: 특정 사용자의 해당 연도 평가 1건
 *  - org:    특정 조직의 해당 연도 평가 목록
 *  - all:    해당 연도 전체(권한 범위 내)
 *
 * 【Phase 2a】 조직 체인 스코프 기반 권한:
 *   - HR(관리자·마스터)·CEO → 전체
 *   - 팀장 → home팀 ∪ 본인 leader 조직 산하
 *   - 본부장(HQ_HEAD) → 본인 HQ 산하 (비-leader 면 home HQ 산하)
 *   - 차순위임원(EXEC_SUB) → home부문 산하 ∪ led 산하
 *   - 최상위임원(EXEC_TOP) → 본인 leader 조직 산하만 (home 제외, §6-1)
 *   - 그 외(MEMBER) → 본인 평가만
 *   클라이언트 화면(evaluation/team·result 등)의 scopeOrgIds 계산과 동일.
 *
 * 【Phase 2b 예정】 화면 검증 후 firestore.rules individualEvaluations read 를
 *   `if isHrAdmin()` 로 잠가 비-HR 의 콘솔·curl 직접 조회를 차단.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, Firestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { computeEvalReadScopeOrgIds } from '@/lib/eval-authz';
import { leadsAnyEvalUnit } from '@/lib/org-eval';
import type { Organization } from '@/types';

const COLLECTION = 'individualEvaluations';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

/** Firestore Timestamp → ISO 문자열 (클라이언트가 Date 로 복원) */
function iso(v: any): string | undefined {
  if (!v) return undefined;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v.toDate) return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  return undefined;
}

/** Admin SDK doc → 클라이언트 평가 객체(날짜 필드 ISO 직렬화) */
function serializeEval(id: string, d: any) {
  return {
    ...d,
    id,
    createdAt: iso(d.createdAt) ?? new Date().toISOString(),
    updatedAt: iso(d.updatedAt) ?? new Date().toISOString(),
    leadSubmittedAt: iso(d.leadSubmittedAt),
    hqReviewedAt: iso(d.hqReviewedAt),
    execConfirmedAt: iso(d.execConfirmedAt),
  };
}

/**
 * 본인 평가 문서 마스킹 — 평가 대상자 본인에게는 '최종 등급·의견(exec*)만, 그것도 개인평가결과 공개 후에만' 보인다(§6·§6-1).
 * 중간 단계(팀장·본부장) 등급/의견과 확정자 정보는 공개 후에도 본인에게 주지 않는다.
 * 화면(evaluation/result)만 가리면 본인이 이 API 를 직접 호출해 공개 전 등급을 볼 수 있으므로 서버에서 제거한다.
 * 자기평가 제출 흐름에 필요한 식별·상태 필드(id·organizationId·status 등)는 유지.
 */
function maskForSelf(e: any, published: boolean) {
  const out: any = {
    id: e.id, userId: e.userId, organizationId: e.organizationId, cycleYear: e.cycleYear,
    status: e.status, createdAt: e.createdAt, updatedAt: e.updatedAt,
  };
  if (published) {
    if (e.execGrade !== undefined) out.execGrade = e.execGrade;
    if (e.execComment !== undefined) out.execComment = e.execComment;
  }
  return out;
}

interface Requester {
  uid: string;
  role: string;
  orgId: string | undefined;
  isHr: boolean;
}

/** HR마스터·CEO 는 전체 열람 */
function isAllAccess(r: Requester): boolean {
  return r.isHr || r.role === 'CEO';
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
      const decoded = await auth.verifyIdToken(token);
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: 'invalid token' }, { status: 401 });
    }

    const userSnap = await db.collection('users').doc(uid).get();
    const userData = userSnap.data();
    if (!userData || userData.isActive === false) return NextResponse.json({ error: 'user not found' }, { status: 403 });
    const requester: Requester = {
      uid,
      role: userData.role ?? 'MEMBER',
      orgId: userData.organizationId ?? undefined,
      // 전체 열람은 HR마스터(와 CEO)만 — HR관리자(마스터 아님)는 본인 역할 범위로만 본다(§6-1)
      isHr: userData.isHrMaster === true,
    };

    const body = await req.json().catch(() => ({}));
    const mode: string = body.mode;
    const year = Number(body.year);
    if (!Number.isFinite(year)) return NextResponse.json({ error: 'year 필요' }, { status: 400 });

    const allAccess = isAllAccess(requester);
    // 본인 문서 마스킹용 — 해당 연도 개인평가결과 공개 여부(필요할 때 1회 조회)
    let publishedCache: boolean | null = null;
    async function isPublished(): Promise<boolean> {
      if (publishedCache === null) {
        const p = await db.collection('evaluationPeriods').doc(String(year)).get();
        publishedCache = p.exists && p.data()?.isPublished === true;
      }
      return publishedCache;
    }
    // HR·CEO 가 아니면:
    //  · 결과에 섞인 '본인 문서'는 항상 마스킹(팀장이 자기 조직 스코프로 자기 평가를 받아가는 경우 포함)
    //  · 임원(등급 배정·확정자)이 아닌 평가자(팀장·본부장)에게는 공개 전 '임원 배정/확정 등급'을 주지 않는다
    //    (§6-1: 평가확정된 개인의 등급·배정 현황은 팀원·팀장·본부장에게 비노출). 상태(status)와 본인이 쓴 의견은 유지.
    async function protectSelf(list: any[]): Promise<any[]> {
      if (allAccess || list.length === 0) return list;
      // 등급 배정·확정자 = 임원 역할 또는 평가단위 조직의 리더(임원이 아닌 본부장·팀장이 평가단위를 맡은 경우 포함)
      let hideExec = requester.role !== 'EXECUTIVE';
      if (hideExec) {
        const orgs = await loadAllOrgs(db);
        if (leadsAnyEvalUnit(uid, orgs)) hideExec = false;
      }
      if (!hideExec && !list.some(e => e.userId === uid)) return list;
      const pub = await isPublished();
      return list.map(e => {
        if (e.userId === uid) return maskForSelf(e, pub);
        if (hideExec && !pub) {
          const { execGrade, execComment, execConfirmedBy, execConfirmedAt, unitConfirmedBy, unitConfirmedAt, reviseComment, reviseBy, reviseAt, ...rest } = e;
          return rest;
        }
        return e;
      });
    }
    // 조직 스코프는 필요할 때만 계산 (allAccess 면 불필요)
    let scope: Set<string> | null = null;
    async function getScope(): Promise<Set<string>> {
      if (!scope) {
        const allOrgs = await loadAllOrgs(db);
        scope = new Set(computeEvalReadScopeOrgIds(requester.uid, requester.role, requester.orgId, allOrgs));
      }
      return scope;
    }

    if (mode === 'single') {
      const targetUserId: string = body.userId;
      if (!targetUserId) return NextResponse.json({ error: 'userId 필요' }, { status: 400 });
      const snap = await db.collection(COLLECTION)
        .where('userId', '==', targetUserId)
        .where('cycleYear', '==', year)
        .get();
      const docs = snap.docs.map(d => serializeEval(d.id, d.data()));
      // 권한: 본인 OR HR/CEO OR 대상 평가의 조직이 내 스코프 내
      if (allAccess) return NextResponse.json({ evals: docs });
      if (targetUserId === uid) return NextResponse.json({ evals: await protectSelf(docs) });
      const s = await getScope();
      const allowed = docs.filter(e => s.has(e.organizationId));
      return NextResponse.json({ evals: await protectSelf(allowed) });
    }

    if (mode === 'org') {
      const orgId: string = body.orgId;
      if (!orgId) return NextResponse.json({ error: 'orgId 필요' }, { status: 400 });
      if (!allAccess) {
        const s = await getScope();
        if (!s.has(orgId)) return NextResponse.json({ evals: [] });
      }
      const snap = await db.collection(COLLECTION)
        .where('organizationId', '==', orgId)
        .where('cycleYear', '==', year)
        .get();
      const evals = snap.docs.map(d => serializeEval(d.id, d.data()));
      return NextResponse.json({ evals: await protectSelf(evals) });
    }

    if (mode === 'all') {
      const snap = await db.collection(COLLECTION).where('cycleYear', '==', year).get();
      const all = snap.docs.map(d => serializeEval(d.id, d.data()));
      if (allAccess) return NextResponse.json({ evals: all });
      // 비-HR/CEO: 본인 스코프 조직 + 본인 평가만
      const s = await getScope();
      const evals = all.filter(e => e.userId === uid || s.has(e.organizationId));
      return NextResponse.json({ evals: await protectSelf(evals) });
    }

    return NextResponse.json({ error: 'invalid mode' }, { status: 400 });
  } catch (e: any) {
    console.error('[evaluation/individual] failed:', e?.message, e?.stack);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
