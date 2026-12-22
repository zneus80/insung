export const dynamic = 'force-dynamic';

/**
 * 평가 문서 유지보수(HR 전용) — 서버에서만 수행.
 *
 * HR관리자(마스터 아님)는 개인평가·자기평가 내용을 볼 권한이 없다(§6-1). 그런데 조직 이동·책임자 변경·
 * 평가 대상자 등록·자기평가 수정요청 처리는 HR관리자의 정상 업무이고, 이 작업들은 평가 문서의
 * '조직·열람 목록·상태'를 고쳐야 한다. 그래서 내용은 돌려주지 않고 필요한 필드만 서버가 대신 고친다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token> — HR관리자·HR마스터·CEO
 * body.op:
 *   recomputeUser        { userId }                  사용자 평가 문서 4종의 열람 목록 재계산
 *   recomputeOrgTree     { orgId }                   조직과 산하 조직 소속 전원 재계산
 *   migrateYear          { userId, newOrgId, year }  당해년도 평가 문서를 새 조직으로 이전
 *   seed                 { year }                    평가 대상자 등록(없는 사람만 미시작 문서 생성)
 *   resolveSelfEvalEdit  { userId, year, approve }   자기평가 수정요청 허가/거절
 * 응답에는 건수만 담는다(평가 내용·등급 없음).
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, FieldValue, type Firestore, type DocumentReference } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

const EVAL_COLLECTIONS = ['individualEvaluations', 'selfEvaluations', 'yearEndEvals', 'mentoringForms'] as const;

interface Caches {
  orgs: Map<string, { parentId: string | null; leaderId: string | null }>;
  leadersByOrg: Map<string, string[]>;
  users: Map<string, any>;
}

async function loadCaches(db: Firestore): Promise<Caches> {
  const [orgSnap, userSnap] = await Promise.all([db.collection('organizations').get(), db.collection('users').get()]);
  const orgs: Caches['orgs'] = new Map();
  orgSnap.docs.forEach(d => { const o = d.data(); orgs.set(d.id, { parentId: o.parentId ?? null, leaderId: o.leaderId ?? null }); });
  const leadersByOrg: Caches['leadersByOrg'] = new Map();
  const users: Caches['users'] = new Map();
  userSnap.docs.forEach(d => {
    const u = d.data();
    users.set(d.id, u);
    if (u.isActive === false) return;
    if (u.role !== 'TEAM_LEAD' && u.role !== 'EXECUTIVE') return;
    if (!u.organizationId) return;
    leadersByOrg.set(u.organizationId, [...(leadersByOrg.get(u.organizationId) ?? []), d.id]);
  });
  return { orgs, leadersByOrg, users };
}

/** 열람 목록 — 본인 + 소속 조직에서 루트까지 각 조직의 책임자·소속 팀장/임원 (lib/firestore.ts computeViewableBy 와 동일 규칙) */
function computeViewableBy(userId: string, organizationId: string | undefined | null, c: Caches): string[] {
  const viewers = new Set<string>([userId]);
  const visited = new Set<string>();
  let cur: string | null = organizationId ?? null;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const org = c.orgs.get(cur);
    if (!org) break;
    if (org.leaderId) viewers.add(org.leaderId);
    (c.leadersByOrg.get(cur) ?? []).forEach(id => viewers.add(id));
    cur = org.parentId;
  }
  return Array.from(viewers);
}

async function commitUpdates(db: Firestore, updates: { ref: DocumentReference; data: Record<string, unknown> }[]) {
  for (let i = 0; i < updates.length; i += 400) {
    const batch = db.batch();
    updates.slice(i, i + 400).forEach(u => batch.update(u.ref, u.data));
    await batch.commit();
  }
}

async function recomputeUser(db: Firestore, userId: string, c: Caches): Promise<number> {
  const user = c.users.get(userId);
  if (!user) return 0;
  const snaps = await Promise.all(EVAL_COLLECTIONS.map(col => db.collection(col).where('userId', '==', userId).get()));
  const updates: { ref: DocumentReference; data: Record<string, unknown> }[] = [];
  for (const snap of snaps) for (const d of snap.docs) {
    const orgId = (d.data().organizationId as string | undefined) ?? user.organizationId;   // 문서의 조직 우선(다년도 보존)
    updates.push({ ref: d.ref, data: { viewableBy: computeViewableBy(userId, orgId, c), updatedAt: FieldValue.serverTimestamp() } });
  }
  await commitUpdates(db, updates);
  return updates.length;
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
    if (!me || me.isActive === false) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    const allowed = me.isHrAdmin === true || me.isHrMaster === true || me.role === 'HR_ADMIN' || me.role === 'CEO';
    if (!allowed) return NextResponse.json({ error: 'forbidden' }, { status: 403 });

    const body = await req.json().catch(() => ({}));
    const op: string = body.op;
    const str = (v: unknown) => (typeof v === 'string' && v.length > 0 && v.length <= 200 && !v.includes('/') ? v : null);
    const yearOf = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 2000 && n <= 2100 ? n : null; };

    if (op === 'recomputeUser') {
      const userId = str(body.userId);
      if (!userId) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const updated = await recomputeUser(db, userId, await loadCaches(db));
      return NextResponse.json({ updated });
    }

    if (op === 'recomputeOrgTree') {
      const orgId = str(body.orgId);
      if (!orgId) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const c = await loadCaches(db);
      const ids = new Set<string>([orgId]);
      let changed = true;
      while (changed) {
        changed = false;
        c.orgs.forEach((o, id) => { if (!ids.has(id) && o.parentId && ids.has(o.parentId)) { ids.add(id); changed = true; } });
      }
      const affected = [...c.users.entries()].filter(([, u]) => u.organizationId && ids.has(u.organizationId)).map(([id]) => id);
      let docs = 0;
      for (const id of affected) docs += await recomputeUser(db, id, c);
      return NextResponse.json({ users: affected.length, docs });
    }

    if (op === 'migrateYear') {
      const userId = str(body.userId); const newOrgId = str(body.newOrgId); const year = yearOf(body.year);
      if (!userId || !newOrgId || year === null) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const c = await loadCaches(db);
      if (!c.users.has(userId) || !c.orgs.has(newOrgId)) return NextResponse.json({ error: 'not found' }, { status: 404 });
      const patch = { organizationId: newOrgId, viewableBy: computeViewableBy(userId, newOrgId, c), updatedAt: FieldValue.serverTimestamp() };
      const updates: { ref: DocumentReference; data: Record<string, unknown> }[] = [];
      const ieSnap = await db.collection('individualEvaluations').where('userId', '==', userId).where('cycleYear', '==', year).get();
      ieSnap.docs.forEach(d => updates.push({ ref: d.ref, data: patch }));
      const formSnaps = await db.getAll(...['selfEvaluations', 'mentoringForms', 'yearEndEvals'].map(col => db.collection(col).doc(`${userId}_${year}`)));
      formSnaps.forEach(s => { if (s.exists) updates.push({ ref: s.ref, data: patch }); });
      await commitUpdates(db, updates);
      return NextResponse.json({ updated: updates.length });
    }

    if (op === 'seed') {
      const year = yearOf(body.year);
      if (year === null) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const c = await loadCaches(db);
      const ieSnap = await db.collection('individualEvaluations').where('cycleYear', '==', year).get();
      const have = new Set(ieSnap.docs.map(d => d.data().userId));
      let created = 0, skipped = 0;
      let batch = db.batch(); let inBatch = 0;
      for (const [id, u] of c.users) {
        // CEO·임원은 평가 권한자이지 평가 대상자가 아님 — 제외
        if (u.isActive === false || u.role === 'CEO' || u.role === 'EXECUTIVE' || !u.organizationId || have.has(id)) { skipped++; continue; }
        batch.set(db.collection('individualEvaluations').doc(), {
          userId: id, cycleYear: year, organizationId: u.organizationId, status: 'NOT_STARTED',
          viewableBy: computeViewableBy(id, u.organizationId, c),
          createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(),
        });
        created++; inBatch++;
        if (inBatch >= 400) { await batch.commit(); batch = db.batch(); inBatch = 0; }
      }
      if (inBatch > 0) await batch.commit();
      return NextResponse.json({ created, skipped });
    }

    if (op === 'resolveSelfEvalEdit') {
      const userId = str(body.userId); const year = yearOf(body.year);
      if (!userId || year === null || typeof body.approve !== 'boolean') return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const seRef = db.collection('selfEvaluations').doc(`${userId}_${year}`);
      const se = await seRef.get();
      if (!se.exists) return NextResponse.json({ error: 'not found' }, { status: 404 });
      if (!body.approve) {
        await seRef.update({
          editRequestPending: false, editRequestReason: FieldValue.delete(), editRequestedAt: FieldValue.delete(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        return NextResponse.json({ ok: true });
      }
      await seRef.update({
        status: 'DRAFT', editRequestPending: false,
        editRequestReason: FieldValue.delete(), editRequestedAt: FieldValue.delete(),
        editRequestApprovedBy: uid, editRequestApprovedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      // 자기평가가 작성 중으로 돌아가므로, 아직 자기평가 단계에 머문 개인평가는 미시작으로 복귀(팀장 검토 이후면 그대로)
      const ieSnap = await db.collection('individualEvaluations').where('userId', '==', userId).where('cycleYear', '==', year).get();
      const ie = ieSnap.docs[0];
      if (ie && ie.data().status === 'SELF_SUBMITTED') {
        await ie.ref.update({ status: 'NOT_STARTED', updatedAt: FieldValue.serverTimestamp() });
      }
      return NextResponse.json({ ok: true });
    }

    return NextResponse.json({ error: 'invalid op' }, { status: 400 });
  } catch (e: any) {
    console.error('[admin/eval-maintenance] 실패:', e?.message, e?.stack);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
