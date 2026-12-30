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
 *  - org:    특정 조직에 '지금 소속된 사람들'의 해당 연도 평가 목록
 *  - all:    해당 연도 전체(권한 범위 내)
 *
 * 【열람 기준 — 2026-12-30 개발자 원칙】 다른 사람의 문서는 **그 사람의 지금 소속**이 요청자의 범위 안일 때만 내려준다.
 *   기록은 사람을 따라간다 — 문서에 적힌 소속(organizationId)은 판정에 쓰지 않는다(lib/eval-authz.ts evalOwnerOrgId).
 *   그래서 조직을 떠난 사람의 문서(지난 연도 포함)는 옛 조직의 책임자에게 내려가지 않고 새 조직의 책임자에게 내려가며,
 *   퇴사(비활성)한 사람의 문서는 본인·전체 열람자만 받는다. 아래 범위는 모두 '사람의 지금 소속'에 대한 것이다.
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
import { computeEvalReadScopeOrgIds, evalOwnerOrgId, isPlainDocId } from '@/lib/eval-authz';
import { getEffectiveEvalRole, getDescendantOrgIds, isLeaderUnset } from '@/lib/approval-filters';
import { isEvalUnitOrg, nearestEvalUnitId } from '@/lib/org-eval';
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
  // 공개 + '최종 확정'된 평가만 — 배정만 되고 확정 전인 등급은 공개 후에도 결과로 내주지 않는다
  if (published && isFinalEval(e)) {
    if (e.execGrade !== undefined) out.execGrade = e.execGrade;
    if (e.execComment !== undefined) out.execComment = e.execComment;
  }
  return out;
}

/** 최종 확정된 평가인가 — 배정만 된 상태(execGrade 는 있으나 확정 전)는 결과가 아니다 */
function isFinalEval(e: any): boolean {
  return e?.status === 'EXEC_CONFIRMED' || e?.status === 'PUBLISHED';
}

/** 임원 배정·확정 관련 필드 — 그 문서의 확정자가 아니면 '공개 + 최종 확정' 전에는 주지 않는다 */
const EXEC_FIELDS = [
  'execGrade', 'execComment', 'execConfirmedBy', 'execConfirmedAt',
  'unitConfirmedBy', 'unitConfirmedAt', 'reviseComment', 'reviseBy', 'reviseAt',
] as const;
/**
 * 그중 '공개 + 최종 확정' 뒤에도 확정자가 아니면 주지 않는 필드 — 결과로 내려가는 것은 최종 등급·의견(execGrade·execComment)뿐이다.
 * 수정요청 사유(reviseComment)는 확정 전에 임원끼리 주고받은 글인데 다시 확정해도 문서에 남으므로,
 * 여기서 빼지 않으면 공개 뒤 팀장·본부장에게 함께 내려간다(2026-12-29). 확정자·확정 시각도 결과가 아니다.
 */
const EXEC_PRIVATE_FIELDS = EXEC_FIELDS.filter(k => k !== 'execGrade' && k !== 'execComment');
/** 본부장 2차 의견 필드 — 2차 의견 작성자(본부장)·확정자가 아니면 주지 않는다(팀장에게 비노출) */
const HQ_FIELDS = ['hqGrade', 'hqComment', 'hqReviewedBy', 'hqReviewedAt'] as const;

function omitFields(e: any, keys: readonly string[]): any {
  const out = { ...e };
  for (const k of keys) delete out[k];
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
    // 조직 목록은 요청 1회당 한 번만 읽는다
    let orgsCache: Organization[] | null = null;
    async function getOrgs(): Promise<Organization[]> {
      if (!orgsCache) orgsCache = await loadAllOrgs(db);
      return orgsCache;
    }

    // ── 자료 주인의 '지금 소속' (기록은 사람을 따라간다 — 2026-12-30 개발자 원칙) ──
    //  한 사람 것만 필요하면 그 사용자 문서 한 건, 목록이면 사용자 전체를 한 번 읽는다. 계정이 없거나 비활성·소속 없음이면 null.
    const ownerOrgCache = new Map<string, string | null>();
    let allOwnersLoaded = false;
    async function loadAllOwners(): Promise<void> {
      if (allOwnersLoaded) return;
      const snap = await db.collection('users').get();
      snap.docs.forEach(d => ownerOrgCache.set(d.id, evalOwnerOrgId(d.data())));
      allOwnersLoaded = true;
    }
    async function ownerOrgOf(userId: unknown): Promise<string | null> {
      if (!isPlainDocId(userId)) return null;
      if (!ownerOrgCache.has(userId)) {
        if (allOwnersLoaded) return null;   // 전체를 읽었는데 없으면 계정이 없는 것이다
        const snap = await db.collection('users').doc(userId).get();
        ownerOrgCache.set(userId, snap.exists ? evalOwnerOrgId(snap.data()) : null);
      }
      return ownerOrgCache.get(userId) ?? null;
    }

    // 요청자와 문서의 관계 판정(문서별) — 화면의 권한 규칙과 동일하게 맞춘다. 조직은 '문서 주인의 지금 소속'을 넣는다.
    //  · confirms   : 그 문서(소속 평가 단위)의 등급 배정·확정자인가 — 평가등급확정 화면의 SOLE/UNIT/FINAL 과 같은 규칙
    //                 (평가 단위 리더, 또는 단위 위쪽에서 가장 가까운 임원 리더). 임원 역할이라도
    //                 평가 단위 아래의 본부장·부공장장·차순위 임원은 해당하지 않는다(§6-1).
    //  · reviewsAsHq: 그 문서의 2차(본부장) 의견 작성자인가 — 팀원평가 화면의 본부장 판별과 같은 규칙
    interface ViewerCtx { confirms(orgId?: string | null): boolean; reviewsAsHq(orgId?: string | null): boolean }
    let viewerCtx: ViewerCtx | null = null;
    async function getViewerCtx(): Promise<ViewerCtx> {
      if (viewerCtx) return viewerCtx;
      const allOrgs = await getOrgs();
      const activeOrgs = allOrgs.filter(o => !o.archivedAt);
      const byId = new Map(activeOrgs.map(o => [o.id, o]));

      const roleCache = new Map<string, string | null>();
      async function roleOf(userId: string): Promise<string | null> {
        if (userId === uid) return requester.role;
        if (!roleCache.has(userId)) {
          const snap = await db.collection('users').doc(userId).get();
          roleCache.set(userId, snap.exists ? ((snap.data()?.role as string | undefined) ?? null) : null);
        }
        return roleCache.get(userId) ?? null;
      }
      // 단위 위쪽에서 가장 가까운 임원(EXECUTIVE) 리더 — 없으면 null(단위 리더 단독 확정)
      async function higherExecOf(unit: Organization): Promise<string | null> {
        let cur = unit.parentId ? byId.get(unit.parentId) : undefined;
        for (let guard = 0; cur && guard < 20; guard++) {
          if (cur.leaderId && (await roleOf(cur.leaderId)) === 'EXECUTIVE') return cur.leaderId;
          cur = cur.parentId ? byId.get(cur.parentId) : undefined;
        }
        return null;
      }

      const ledIds = new Set(activeOrgs.filter(o => o.leaderId === uid).map(o => o.id));
      const confirmUnits = new Set<string>();
      if (ledIds.size > 0) {
        for (const unit of activeOrgs.filter(o => isEvalUnitOrg(o, activeOrgs))) {
          if (unit.leaderId === uid) { confirmUnits.add(unit.id); continue; }
          if (requester.role !== 'EXECUTIVE') continue;
          // 내가 이 단위의 상위 조직 리더일 때만 '가장 가까운 상위 임원'인지 확인한다
          let leadsAncestor = false;
          let cur = unit.parentId ? byId.get(unit.parentId) : undefined;
          for (let guard = 0; cur && guard < 20; guard++) {
            if (ledIds.has(cur.id)) { leadsAncestor = true; break; }
            cur = cur.parentId ? byId.get(cur.parentId) : undefined;
          }
          if (leadsAncestor && (await higherExecOf(unit)) === uid) confirmUnits.add(unit.id);
        }
      }
      // 관여 단위가 하나도 없는 최상위 임원 — 확정 화면이 본인 소속 평가 단위를 맡기는 것과 동일(책임자 미지정 보정).
      //  본인 소속 조직이 곧 평가 단위이고 그 책임자가 비어 있을 때만 — 다른 사람이 책임자인 단위, 소속 조직 위쪽의 단위를
      //  소속만으로 맡지 않는다(lib/eval-write-authz.ts 와 같은 기준).
      if (confirmUnits.size === 0 && requester.orgId
        && getEffectiveEvalRole(uid, requester.role, requester.orgId, allOrgs) === 'EXEC_TOP') {
        const fb = nearestEvalUnitId(requester.orgId, activeOrgs);
        if (fb && fb === requester.orgId && isLeaderUnset(byId.get(fb))) confirmUnits.add(fb);
      }
      const unitOfOrg = new Map<string, string | null>();
      function confirms(orgId?: string | null): boolean {
        if (!orgId || confirmUnits.size === 0) return false;
        if (!unitOfOrg.has(orgId)) unitOfOrg.set(orgId, nearestEvalUnitId(orgId, allOrgs));
        const unit = unitOfOrg.get(orgId);
        return !!unit && confirmUnits.has(unit);
      }

      // 본부장 판별: 본부(HEADQUARTERS) 리더, 또는 책임자가 비어 있는 본부에 소속된 임원·팀장(책임자 미지정 보정)
      const ledHq = allOrgs.filter(o => o.leaderId === uid && o.type === 'HEADQUARTERS');
      const home = requester.orgId ? allOrgs.find(o => o.id === requester.orgId) : undefined;
      const hqRoots = ledHq.length > 0
        ? ledHq
        : (home?.type === 'HEADQUARTERS' && isLeaderUnset(home)
            && (requester.role === 'EXECUTIVE' || requester.role === 'TEAM_LEAD')) ? [home] : [];
      const hqScope = new Set(hqRoots.flatMap(o => getDescendantOrgIds(o.id, allOrgs)));
      function reviewsAsHq(orgId?: string | null): boolean {
        return !!orgId && hqScope.has(orgId);
      }

      viewerCtx = { confirms, reviewsAsHq };
      return viewerCtx;
    }

    // HR마스터·CEO 가 아니면 문서별로 가린다:
    //  · 본인 문서 — 항상 마스킹(공개 + 최종 확정 후의 최종 등급·의견만)
    //  · 그 문서의 확정자 — 전부 제공(배정·확정 업무)
    //  · 그 외 평가자(팀장·본부장·차순위 임원)
    //      - 임원 배정/확정 정보는 '공개 + 최종 확정' 후에만 (§6-1: 확정 등급·배정 현황은 팀원·팀장·본부장에게 비노출)
    //        공개 뒤에도 최종 등급·의견만 — 확정자·수정요청 사유는 주지 않는다
    //      - 본부장 2차 의견은 2차 의견 작성자 본인 범위에서만(팀장에게는 주지 않는다)
    //    상태(status)와 본인이 쓴 의견은 유지.
    //  확정자·2차 의견 작성자 판정도 '문서 주인의 지금 소속'으로 한다 — 옮겨 온 사람의 문서는 지금 그 사람을 평가하는 자리의 사람이 받는다.
    async function protectSelf(list: any[]): Promise<any[]> {
      if (allAccess || list.length === 0) return list;
      const pub = await isPublished();
      if (list.every(e => e.userId === uid)) return list.map(e => maskForSelf(e, pub));
      const ctx = await getViewerCtx();
      const result: typeof list = [];
      for (const e of list) {
        if (e.userId === uid) { result.push(maskForSelf(e, pub)); continue; }
        const ownerOrg = await ownerOrgOf(e.userId);
        if (ctx.confirms(ownerOrg)) { result.push(e); continue; }
        let out = e;
        out = omitFields(out, pub && isFinalEval(e) ? EXEC_PRIVATE_FIELDS : EXEC_FIELDS);
        if (!(ctx.reviewsAsHq(ownerOrg) || e.hqReviewedBy === uid)) out = omitFields(out, HQ_FIELDS);
        result.push(out);
      }
      return result;
    }
    // 조직 스코프는 필요할 때만 계산 (allAccess 면 불필요)
    let scope: Set<string> | null = null;
    async function getScope(): Promise<Set<string>> {
      if (!scope) {
        const allOrgs = await getOrgs();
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
      // 권한: 본인 OR HR/CEO OR 그 사람의 '지금 소속'이 내 스코프 내(문서에 적힌 소속이 아니다)
      if (allAccess) return NextResponse.json({ evals: docs });
      if (targetUserId === uid) return NextResponse.json({ evals: await protectSelf(docs) });
      const s = await getScope();
      const ownerOrg = s.size > 0 ? await ownerOrgOf(targetUserId) : null;
      const allowed = ownerOrg && s.has(ownerOrg) ? docs : [];
      return NextResponse.json({ evals: await protectSelf(allowed) });
    }

    if (mode === 'org') {
      const orgId: string = body.orgId;
      if (!orgId) return NextResponse.json({ error: 'orgId 필요' }, { status: 400 });
      if (!allAccess) {
        const s = await getScope();
        if (!s.has(orgId)) return NextResponse.json({ evals: [] });
      }
      // 그 조직에 '지금 소속된 사람들'의 그 해 문서 — 문서에 적힌 소속으로 고르지 않는다.
      //  (옮겨 온 사람의 문서는 옛 조직이 적혀 있어도 들어오고, 떠난 사람의 문서는 이 조직이 적혀 있어도 빠진다)
      //  전체 열람자가 아니면 재직 중인 사람만 — 퇴사(비활성)한 사람의 문서는 책임자 라인에 내려주지 않는다.
      const [memberSnap, yearSnap] = await Promise.all([
        db.collection('users').where('organizationId', '==', orgId).get(),
        db.collection(COLLECTION).where('cycleYear', '==', year).get(),
      ]);
      const memberIds = new Set<string>();
      memberSnap.docs.forEach(d => {
        const ownerOrg = evalOwnerOrgId(d.data());
        ownerOrgCache.set(d.id, ownerOrg);
        if (allAccess || ownerOrg === orgId) memberIds.add(d.id);
      });
      const evals = yearSnap.docs
        .filter(d => memberIds.has(d.data().userId))
        .map(d => serializeEval(d.id, d.data()));
      return NextResponse.json({ evals: await protectSelf(evals) });
    }

    if (mode === 'all') {
      const snap = await db.collection(COLLECTION).where('cycleYear', '==', year).get();
      const all = snap.docs.map(d => serializeEval(d.id, d.data()));
      if (allAccess) return NextResponse.json({ evals: all });
      // 비-HR/CEO: 본인 평가 + '지금 소속'이 내 스코프 안인 사람의 평가만
      const s = await getScope();
      if (s.size > 0) await loadAllOwners();
      const inScope = (userId: unknown): boolean => {
        const ownerOrg = isPlainDocId(userId) ? ownerOrgCache.get(userId) : null;
        return !!ownerOrg && s.has(ownerOrg);
      };
      const evals = all.filter(e => e.userId === uid || inScope(e.userId));
      return NextResponse.json({ evals: await protectSelf(evals) });
    }

    return NextResponse.json({ error: 'invalid mode' }, { status: 400 });
  } catch (e: any) {
    console.error('[evaluation/individual] failed:', e?.message, e?.stack);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
