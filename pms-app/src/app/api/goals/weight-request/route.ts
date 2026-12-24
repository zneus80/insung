export const dynamic = 'force-dynamic';

/**
 * 핵심목표 가중치 배분 변경 요청의 승인·반려 — 서버에서만 수행.
 *
 * 왜: 승인하면 요청자의 '사람별 가중치(goals.weights[요청자])'를 여러 목표에 써야 하는데, 규칙만으로는
 *     "이 요청의 승인자가, 요청에 담긴 목표에, 요청된 값을 쓰는 것"인지 판정할 수 없다. 그래서 기존에는
 *       (1) 팀장이면 아무 목표의 가중치(weights)나 직접 쓸 수 있게 열려 있었고,
 *       (2) 요청 문서를 요청자 본인이 '승인됨'으로 바꿀 수도 있었다.
 *     이제 가중치 반영과 승인·반려 기록은 이 API 만 하고(firestore.rules), 승인자와 대상 목표를 서버가 확인한다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { op: 'approve' | 'reject', userId, year, comment? }
 *   approve  요청(userId_year)이 대기 중이고, 호출자가 그 요청의 지정 승인자이며
 *            요청자의 현재 소속 조직 또는 그 상위 조직의 책임자일 때.
 *            요청에 담긴 목표 중 '요청자가 수행자·공동수행자인 그 연도의 목표'에만 가중치를 반영한다(나머지는 건너뜀).
 *            반영과 승인 기록은 한 번에(트랜잭션) 처리 — 일부만 반영된 채 승인 처리되는 일이 없다.
 *   reject   호출자가 그 요청의 지정 승인자일 때(목표는 건드리지 않는다).
 * 응답: { ok: true, applied, skipped } 또는 { error: '사유' }(4xx)
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, FieldValue, FieldPath, type Firestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

const REQ_COL = 'weightChangeRequests';
const GOAL_COL = 'goals';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_GOALS = 200;      // 한 요청에 담길 수 있는 목표 수 상한(정상 요청은 수십 건 이하)
const MAX_COMMENT = 2000;
const MAX_CHAIN = 12;       // 조직 상위 탐색 깊이 상한

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

/** 트랜잭션 안에서 판정한 거절 사유 */
interface Refusal { refuse: [number, string] }
const refuse = (status: number, error: string): Refusal => ({ refuse: [status, error] });
function isRefusal(v: unknown): v is Refusal {
  return !!v && typeof v === 'object' && 'refuse' in (v as Record<string, unknown>);
}

/** uid 가 startOrgId 조직 또는 그 상위 조직의 책임자(leaderId)인지 */
async function leadsOrgInChain(db: Firestore, uid: string, startOrgId: string | null): Promise<boolean> {
  const seen = new Set<string>();
  let id = startOrgId;
  for (let i = 0; id && i < MAX_CHAIN && !seen.has(id); i++) {
    seen.add(id);
    const org = (await db.collection('organizations').doc(id).get()).data();
    if (!org) return false;
    if (org.leaderId === uid) return true;
    id = typeof org.parentId === 'string' && org.parentId ? org.parentId : null;
  }
  return false;
}

export async function POST(req: NextRequest) {
  try {
    const app = getAdminApp();
    const db: Firestore = getFirestore(app);

    const authHeader = req.headers.get('authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return fail(401, 'unauthorized');
    let uid: string;
    try { uid = (await getAuth(app).verifyIdToken(token)).uid; }
    catch { return fail(401, 'invalid token'); }

    const me = (await db.collection('users').doc(uid).get()).data();
    if (!me || me.isActive === false) return fail(403, '권한이 없습니다.');

    const body = await req.json().catch(() => ({}));
    const op = body?.op;
    const userId = typeof body?.userId === 'string' ? body.userId : '';
    const year = Number(body?.year);
    if (op !== 'approve' && op !== 'reject') return fail(400, '잘못된 요청입니다.');
    if (!ID_RE.test(userId)) return fail(400, '잘못된 요청입니다.');
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, '연도가 필요합니다.');
    const comment = typeof body?.comment === 'string' && body.comment.trim()
      ? body.comment.trim().slice(0, MAX_COMMENT)
      : null;

    // 본인의 요청을 본인이 처리할 수 없다(요청 문서의 승인자 칸은 요청자가 적는 값이므로 따로 막는다)
    if (userId === uid) return fail(403, '본인의 요청은 직접 승인·반려할 수 없습니다.');

    // 승인 권한: 요청자의 '현재' 소속 조직 결재선(상위 조직 포함)의 책임자여야 한다.
    //   요청 문서의 승인자(approverId)는 요청자가 제출할 때 적는 값이라 그것만으로는 권한을 인정하지 않는다.
    let canApprove = false;
    let yearLocked = false;
    if (op === 'approve') {
      const [requesterSnap, settingsSnap] = await Promise.all([
        db.collection('users').doc(userId).get(),
        db.collection('systemSettings').doc('global').get(),
      ]);
      const requester = requesterSnap.data();
      const requesterOrgId = requester && typeof requester.organizationId === 'string' && requester.organizationId
        ? requester.organizationId
        : null;
      canApprove = await leadsOrgInChain(db, uid, requesterOrgId);
      const locked = settingsSnap.data()?.lockedYears;
      yearLocked = Array.isArray(locked) && locked.includes(year);
    }

    const reqRef = db.collection(REQ_COL).doc(`${userId}_${year}`);
    const result = await db.runTransaction(async tx => {
      const snap = await tx.get(reqRef);
      if (!snap.exists) return refuse(404, '가중치 변경 요청을 찾을 수 없습니다.');
      const r = snap.data() ?? {};
      if (r.userId !== userId || r.cycleYear !== year) {
        return refuse(409, '요청 내용이 올바르지 않습니다. 요청자가 다시 제출해야 합니다.');
      }
      if (r.status !== 'PENDING') return refuse(409, '이미 처리된 요청입니다.');
      if (r.approverId !== uid) return refuse(403, '이 요청의 승인자가 아닙니다.');

      if (op === 'reject') {
        tx.update(reqRef, {
          status: 'REJECTED',
          decidedBy: uid,
          decidedAt: FieldValue.serverTimestamp(),
          comment,
          updatedAt: FieldValue.serverTimestamp(),
        });
        return { applied: 0, skipped: 0 };
      }

      // ── 승인 ──
      if (!canApprove) {
        return refuse(403, '요청자의 현재 소속 조직 책임자가 아니어서 승인할 수 없습니다. 반려하거나, 요청자가 다시 제출하도록 안내해 주세요.');
      }
      if (yearLocked) return refuse(409, `${year}년은 확정된 연도입니다. 가중치를 변경할 수 없습니다.`);

      const after: unknown = r.after;
      if (!after || typeof after !== 'object' || Array.isArray(after)) {
        return refuse(409, '요청 내용이 올바르지 않습니다. 요청자가 다시 제출해야 합니다.');
      }
      const entries = Object.entries(after as Record<string, unknown>);
      if (entries.length > MAX_GOALS) return refuse(409, '요청에 담긴 목표 수가 너무 많습니다.');
      for (const [goalId, w] of entries) {
        if (!ID_RE.test(goalId) || typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 100) {
          return refuse(409, '요청의 가중치 값이 올바르지 않습니다. 요청자가 다시 제출해야 합니다.');
        }
      }

      // 승인 시점 재확인: 제출 뒤 이관·공동수행자 해제 등으로 요청자가 더 이상 수행자·공동수행자가 아닌 목표,
      //   그 연도의 목표가 아닌 것, 없어진 목표는 건너뛴다(넘어간 업무에 가중치를 다시 써넣지 않는다).
      let applied = 0;
      let skipped = 0;
      if (entries.length > 0) {
        const goalRefs = entries.map(([goalId]) => db.collection(GOAL_COL).doc(goalId));
        const goalSnaps = await tx.getAll(...goalRefs);
        goalSnaps.forEach((gs, i) => {
          const g = gs.exists ? gs.data() : undefined;
          const collaborators: unknown = g?.collaboratorIds;
          const participates = !!g && (g.userId === userId || (Array.isArray(collaborators) && collaborators.includes(userId)));
          if (!g || !participates || g.cycleYear !== year) { skipped++; return; }
          tx.update(goalRefs[i], new FieldPath('weights', userId), entries[i][1], 'updatedAt', FieldValue.serverTimestamp());
          applied++;
        });
      }
      tx.update(reqRef, {
        status: 'APPROVED',
        decidedBy: uid,
        decidedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { applied, skipped };
    });

    if (isRefusal(result)) return fail(result.refuse[0], result.refuse[1]);
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    console.error('[weight-request] 실패', e);
    return fail(500, '처리 중 오류가 발생했습니다.');
  }
}
