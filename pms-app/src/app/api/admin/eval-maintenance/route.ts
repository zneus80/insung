export const dynamic = 'force-dynamic';

/**
 * 평가 문서 유지보수(HR 전용) — 서버에서만 수행.
 *
 * HR관리자(마스터 아님)는 개인평가·자기평가 내용을 볼 권한이 없다(§6-1). 그런데 조직 이동·책임자 변경·
 * 평가 대상자 등록·자기평가 수정요청 처리는 HR관리자의 정상 업무이고, 이 작업들은 평가 문서의
 * '조직·열람 목록·상태'를 고쳐야 한다. 그래서 내용은 돌려주지 않고 필요한 필드만 서버가 대신 고친다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token> — HR관리자·HR마스터·CEO(조회 권한 isCeoViewer 계정 제외)
 * body.op:
 *   recomputeUser        { userId }                  사용자 평가 문서 4종의 열람 목록 재계산
 *   recomputeOrgTree     { orgId }                   조직과 산하 조직 소속 전원 재계산
 *   migrateYear          { userId, newOrgId, year }  진행 중인 연도의 평가 문서(와 그 해 근태현황)를 그 사람의 '현재 소속 조직'으로 이전
 *                                                    (newOrgId 는 현재 소속과 같아야 한다 · 감사 로그 EVAL_ORG_MOVE)
 *   seed                 { year }                    평가 대상자 등록(없는 사람만 미시작 문서 생성)
 *   selfEvalEditPending  { userId, year }            자기평가 수정요청이 아직 대기 중인지(true/false 만)
 *   resolveSelfEvalEdit  { userId, year, approve }   자기평가 수정요청 허가/거절(대기 중일 때만 처리)
 *   orgRefCounts         { orgId }                   조직을 참조하는 문서 수(조직 삭제 시 보관/삭제 판단용)
 * 응답에는 건수·상태만 담는다(평가 내용·등급 없음).
 *
 * ⚠️ migrateYear 는 평가 문서에 적힌 소속(organizationId)을 바꾼다.
 *    (1) 옮길 곳은 그 사람의 현재 소속뿐이고 (2) 진행 중인 연도(활성 연도이면서 확정되지 않은 연도)만 되며
 *    (3) 실제로 소속이 바뀐 문서가 있으면 같은 묶음 쓰기로 감사 로그를 남긴다(2026-12-29).
 *    2026-12-30 부터 평가 자료의 열람·평가는 문서에 적힌 소속이 아니라 **사람의 현재 소속**으로 판정한다(기록은 사람을 따라간다 —
 *    lib/eval-authz.ts evalOwnerOrgId · api/evaluation/*). 그래서 이 이전은 누가 읽는지를 바꾸지 않고 '소속 표시'만 맞춘다
 *    — 사용자 관리에서 소속을 바꾸면 묻지 않고 항상 부른다. 위의 (1)~(3) 제한은 그대로 둔다(표시가 아무 조직·아무 연도로 옮겨지지 않게).
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, FieldValue, type Firestore, type DocumentReference } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { isCeoWriter } from '@/lib/ceo-viewer';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

const EVAL_COLLECTIONS = ['individualEvaluations', 'selfEvaluations', 'yearEndEvals', 'mentoringForms'] as const;

interface Caches {
  orgs: Map<string, { name: string; parentId: string | null; leaderId: string | null }>;
  leadersByOrg: Map<string, string[]>;
  users: Map<string, any>;
}

async function loadCaches(db: Firestore): Promise<Caches> {
  const [orgSnap, userSnap] = await Promise.all([db.collection('organizations').get(), db.collection('users').get()]);
  const orgs: Caches['orgs'] = new Map();
  orgSnap.docs.forEach(d => {
    const o = d.data();
    orgs.set(d.id, { name: typeof o.name === 'string' ? o.name : '', parentId: o.parentId ?? null, leaderId: o.leaderId ?? null });
  });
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
    // 최고관리자는 '쓰기 자격이 있는 최고관리자'만 — 조회 권한(isCeoViewer) 계정은 평가 문서를 고치는 이 경로를 쓸 수 없다(2026-12-24)
    const allowed = me.isHrAdmin === true || me.isHrMaster === true || me.role === 'HR_ADMIN' || isCeoWriter(me);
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
      const target = c.users.get(userId);
      if (!target || !c.orgs.has(newOrgId)) return NextResponse.json({ error: 'not found' }, { status: 404 });
      // (1) 옮길 곳은 그 사람의 현재 소속뿐 — 소속을 바꾼 뒤 그 조직으로 평가 문서를 따라가게 하는 용도로만 쓴다
      if (target.organizationId !== newOrgId) {
        return NextResponse.json({ error: '평가 자료는 그 사람의 현재 소속 조직으로만 이전할 수 있습니다.' }, { status: 409 });
      }
      // (2) 진행 중인 연도만 — 지난 연도·확정된 연도의 문서는 작성 시점 조직을 보존한다
      const settings = (await db.collection('systemSettings').doc('global').get()).data() ?? {};
      const activeYear: number = typeof settings.activeYear === 'number' ? settings.activeYear : new Date().getFullYear();
      const lockedYears: unknown[] = Array.isArray(settings.lockedYears) ? settings.lockedYears : [];
      if (year !== activeYear || lockedYears.includes(year)) {
        return NextResponse.json({ error: '평가 자료 이전은 진행 중인 연도에서만 할 수 있습니다.' }, { status: 409 });
      }
      const patch = { organizationId: newOrgId, viewableBy: computeViewableBy(userId, newOrgId, c), updatedAt: FieldValue.serverTimestamp() };
      const refs: DocumentReference[] = [];
      const movedFrom = new Set<string>();   // 실제로 소속이 바뀌는 문서의 이전 소속
      let moved = 0;                         // 실제로 소속이 바뀌는 문서 수 — 감사 로그에는 이 수를 적는다(이미 그 소속인 문서는 세지 않는다)
      const take = (ref: DocumentReference, data: FirebaseFirestore.DocumentData | undefined) => {
        refs.push(ref);
        const prev = typeof data?.organizationId === 'string' ? data.organizationId : '';
        if (prev !== newOrgId) { movedFrom.add(prev); moved += 1; }
      };
      const ieSnap = await db.collection('individualEvaluations').where('userId', '==', userId).where('cycleYear', '==', year).get();
      ieSnap.docs.forEach(d => take(d.ref, d.data()));
      const formSnaps = await db.getAll(...['selfEvaluations', 'mentoringForms', 'yearEndEvals'].map(col => db.collection(col).doc(`${userId}_${year}`)));
      formSnaps.forEach(s => { if (s.exists) take(s.ref, s.data()); });
      // 근태현황(그 해 지각·결근 횟수)도 평가 참고 자료라 같은 범위로 읽힌다(api/evaluation/attendance) — 소속이 다를 때만 함께 옮긴다.
      //  횟수·입력한 사람·입력 시각은 그대로 두고 소속만 바꾼다(열람 목록 viewableBy 는 근태에 쓰지 않는다).
      const attSnap = await db.collection('attendances').doc(`${userId}_${year}`).get();
      const attData = attSnap.exists ? attSnap.data() : undefined;
      const attPrev = typeof attData?.organizationId === 'string' ? attData.organizationId : '';
      const attMoves = attSnap.exists && attPrev !== newOrgId;
      if (attMoves) { movedFrom.add(attPrev); moved += 1; }
      // 고쳐 쓰는 문서 수(응답의 updated) — 평가 문서는 이미 그 소속이어도 열람 목록을 새로 맞추므로 모두 센다(종전과 같다)
      const total = refs.length + (attMoves ? 1 : 0);
      if (total === 0) return NextResponse.json({ updated: 0 });
      // (3) 문서 수정과 감사 로그를 한 묶음으로 — 로그 없이 옮겨지는 일이 없게 한다(한 사람·한 해의 문서는 몇 건뿐이라 한 묶음에 든다)
      const batch = db.batch();
      refs.forEach(ref => batch.update(ref, patch));
      if (attMoves) batch.update(attSnap.ref, { organizationId: newOrgId });
      if (movedFrom.size > 0) {
        const orgName = (id: string) => (id ? (c.orgs.get(id)?.name || id) : '(소속 없음)');
        batch.set(db.collection('auditLogs').doc(), {
          action: 'EVAL_ORG_MOVE',
          actorId: uid,
          actorName: typeof me.name === 'string' && me.name ? me.name : uid,
          targetId: userId,
          targetName: typeof target.name === 'string' ? target.name : '',
          details: `${year}년 평가 자료 ${moved}건${attMoves ? '(근태현황 1건 포함)' : ''} 소속 이전: ${[...movedFrom].map(orgName).join(', ')} → ${orgName(newOrgId)}`,
          createdAt: FieldValue.serverTimestamp(),
        });
      }
      await batch.commit();
      return NextResponse.json({ updated: total });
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

    // 자기평가 수정요청이 아직 대기 중인가 — HR관리자(마스터 아님)는 자기평가를 읽을 수 없으므로 여부만 알려 준다
    if (op === 'selfEvalEditPending') {
      const userId = str(body.userId); const year = yearOf(body.year);
      if (!userId || year === null) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const se = await db.collection('selfEvaluations').doc(`${userId}_${year}`).get();
      return NextResponse.json({ pending: se.exists && se.data()?.editRequestPending === true });
    }

    // 조직을 참조하는 문서 수 — 화면(호출자) 권한으로는 일부 컬렉션을 읽지 못해 0 으로 보이므로 서버에서 센다
    if (op === 'orgRefCounts') {
      const orgId = str(body.orgId);
      if (!orgId) return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const count = async (col: string, field = 'organizationId') =>
        (await db.collection(col).where(field, '==', orgId).count().get()).data().count;
      const [goals, weeklyTasks, annualGoals, orgEvaluations, users, childOrgs, individualEvals, selfEvals,
        mentoringForms, yearEndEvals, oneOnOnes, orgGradeHistories, divisionGradeQuotas] = await Promise.all([
        count('goals'), count('weeklyTasks'), count('annualGoals'), count('orgEvaluations'), count('users'),
        count('organizations', 'parentId'), count('individualEvaluations'), count('selfEvaluations'),
        count('mentoringForms'), count('yearEndEvals'), count('oneOnOnes'), count('orgGradeHistories'),
        count('divisionGradeQuotas'),
      ]);
      // 간편평가 업무목표계획서 — 작성 당시 소속(organizationId) 또는 지정 조직(rootOrgId)으로 이 조직을 가리키는 문서
      const [sheetsByOrg, sheetsByRoot] = await Promise.all([
        db.collection('simpleEvalSheets').where('organizationId', '==', orgId).select().get(),
        db.collection('simpleEvalSheets').where('rootOrgId', '==', orgId).select().get(),
      ]);
      const simpleEvalSheets = new Set([...sheetsByOrg.docs, ...sheetsByRoot.docs].map(d => d.id)).size;
      return NextResponse.json({
        goals, weeklyTasks, annualGoals, orgEvaluations, users, childOrgs, individualEvals, selfEvals,
        mentoringForms, yearEndEvals, oneOnOnes, orgGradeHistories, divisionGradeQuotas, simpleEvalSheets,
      });
    }

    if (op === 'resolveSelfEvalEdit') {
      const userId = str(body.userId); const year = yearOf(body.year);
      if (!userId || year === null || typeof body.approve !== 'boolean') return NextResponse.json({ error: 'bad request' }, { status: 400 });
      const approve: boolean = body.approve;
      const seRef = db.collection('selfEvaluations').doc(`${userId}_${year}`);
      // 대기 중인 요청만 처리 — 이미 처리됐거나 본인이 회수한 요청을 다시 승인해 제출된 자기평가가 풀리는 일을 막는다.
      //  확인과 변경을 한 트랜잭션으로 묶어, 두 사람이 동시에 눌러도 한 번만 처리된다.
      const outcome = await db.runTransaction(async tx => {
        const se = await tx.get(seRef);
        if (!se.exists) return 'not-found' as const;
        if (se.data()?.editRequestPending !== true) return 'not-pending' as const;
        if (!approve) {
          tx.update(seRef, {
            editRequestPending: false, editRequestReason: FieldValue.delete(), editRequestedAt: FieldValue.delete(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        } else {
          tx.update(seRef, {
            status: 'DRAFT', editRequestPending: false,
            editRequestReason: FieldValue.delete(), editRequestedAt: FieldValue.delete(),
            editRequestApprovedBy: uid, editRequestApprovedAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
          });
        }
        return 'done' as const;
      });
      if (outcome === 'not-found') return NextResponse.json({ error: 'not found' }, { status: 404 });
      if (outcome === 'not-pending') return NextResponse.json({ ok: false, reason: 'not-pending' });
      if (!approve) return NextResponse.json({ ok: true });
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
