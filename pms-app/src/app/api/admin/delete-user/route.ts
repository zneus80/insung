export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { adminAuth } from '@/lib/firebase-admin';
import { requireHr, isMasterOnlyAccount } from '@/lib/api-auth';
import { initializeApp, getApps, getApp, cert } from 'firebase-admin/app';
import { getFirestore, Firestore, FieldValue } from 'firebase-admin/firestore';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const serviceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_KEY
    ? JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY)
    : null;
  if (!serviceAccount) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(serviceAccount) });
}

const adminDb = () => getFirestore(getAdminApp());

// 사용자가 만든 historical 데이터를 가지는 컬렉션 (userId 필드 기준)
// v0.76: goals 는 별도 처리 — 활성 목표는 팀장에게 이관, 종료 목표만 백업+삭제
const USER_DATA_COLLECTIONS = [
  'weeklyTasks',
  'selfEvaluations',
  'individualEvaluations',
  'mentoringForms',
  'yearEndEvals',     // 연말평가(옛 양식) — 빠져 있어 삭제된 계정의 문서가 남았다(2026-12-29)
  'progressUpdates',
  'notifications',
  'awards',
  'simpleEvalSheets', // 간편평가 업무목표계획서(2026-12-28)
  'attendances',      // 근태현황(연도별 지각·결근 횟수) — 빠져 있어 삭제된 계정의 문서가 남았다(2026-12-30)
];

// 이관 대상 활성 목표 상태 (이외 상태는 백업+삭제)
const ACTIVE_GOAL_STATUSES = new Set([
  'PENDING_APPROVAL', 'LEAD_APPROVED', 'APPROVED', 'IN_PROGRESS',
  'COMPLETED', 'PENDING_COMPLETION', 'PENDING_MODIFY', 'PENDING_ABANDON',
]);

/** 삭제 대상 사용자 → 이관 받을 수행자 ID 결정. 팀장 → 본부장 → 부문/공장 임원 순.
 *  leaderId 가 명시되지 않은 환경 fallback: 해당 조직 소속 사용자 중 TEAM_LEAD / EXECUTIVE 첫 사람.
 */
async function resolveTransferTarget(db: Firestore, userId: string, userOrgId: string): Promise<{ targetUserId: string; targetOrgId: string } | null> {
  const orgsSnap = await db.collection('organizations').get();
  const orgsById = new Map<string, any>();
  orgsSnap.docs.forEach(d => orgsById.set(d.id, { id: d.id, ...d.data() }));

  // 전체 사용자 로드 (작은 규모 가정) — leaderId 미설정 fallback 용
  const usersSnap = await db.collection('users').get();
  const allUsers = usersSnap.docs.map(d => ({ id: d.id, ...d.data() } as any));

  function findLeaderInOrg(orgId: string): string | null {
    // 1) 해당 조직 소속이고 role 이 TEAM_LEAD/EXECUTIVE 인 사용자 (삭제 대상 제외)
    const cand = allUsers.find(u =>
      u.id !== userId &&
      u.organizationId === orgId &&
      u.isActive !== false &&
      (u.role === 'TEAM_LEAD' || u.role === 'EXECUTIVE'),
    );
    return cand?.id ?? null;
  }

  let current = orgsById.get(userOrgId);
  while (current) {
    // 1) 명시적 leaderId 우선
    if (current.leaderId && current.leaderId !== userId) {
      return { targetUserId: current.leaderId, targetOrgId: current.id };
    }
    // 2) fallback: 그 조직에 속한 TEAM_LEAD/EXECUTIVE 사용자
    const fb = findLeaderInOrg(current.id);
    if (fb) {
      return { targetUserId: fb, targetOrgId: current.id };
    }
    // 3) 부모 조직으로 이동
    if (!current.parentId) break;
    current = orgsById.get(current.parentId);
  }
  return null;
}

/**
 * 사용자 + 해당 사용자의 historical data 를 backups 컬렉션으로 이관 후 원본 삭제 (v0.75 B13).
 *
 * 흐름:
 *  1) 사용자 데이터 fetch (users / goals / weeklyTasks / mentoringForms / ...)
 *  2) userDataBackups/{uid} 문서로 저장 (deletedAt, deletedBy 포함)
 *  3) historical 데이터 원본 삭제
 *  4) Firestore users 문서 삭제
 *  5) Firebase Auth 계정 삭제 (uid 또는 email 로 식별)
 *
 * 입력: { uid: string, email?: string, forceDeleteGoals?: boolean }
 *
 * 권한(2026-12-24 — 종전에는 HR 마스터 전용): HR 관리자·HR 마스터.
 *  · HR 관리자(마스터 아님)는 직원 정보가 있는 일반 계정만 삭제할 수 있다.
 *    HR 권한 계정(HR 마스터·HR 관리자)·최고관리자·CEO 조회 계정, 그리고 본인 계정은 삭제할 수 없다(lib/api-auth isMasterOnlyAccount).
 *    본인 소속 조직의 책임자 계정도 삭제할 수 없다 — 삭제하면 책임자 칸이 비워져 본인이 그 조직의 평가 권한을 얻을 수 있어서다.
 *  · 삭제자(deletedBy)는 요청 값이 아니라 인증된 호출자로 기록한다.
 *  · 로그인 계정을 이메일로 찾아 지우는 보조 경로는 직원 정보에 적힌 이메일만 쓰고,
 *    HR 관리자의 요청에서는 그 로그인 계정이 다른 직원의 것이면 지우지 않는다(남의 로그인 계정 삭제 차단).
 *  · 감사 로그(USER_DELETE)는 서버가 남긴다 — 화면을 거치지 않은 호출도 기록된다.
 */
async function fetchUserDocuments(db: Firestore, userId: string) {
  const results: Record<string, any[]> = {};
  for (const col of USER_DATA_COLLECTIONS) {
    const snap = await db.collection(col).where('userId', '==', userId).get();
    if (snap.size > 0) {
      results[col] = snap.docs.map(d => ({ _id: d.id, ...d.data() }));
    }
  }
  // mileages 는 document id = userId 패턴
  const mileageDoc = await db.collection('mileages').doc(userId).get();
  if (mileageDoc.exists) {
    results['mileages'] = [{ _id: mileageDoc.id, ...mileageDoc.data() }];
  }
  // 1on1 (leaderId 또는 memberId)
  const [leaderSnap, memberSnap] = await Promise.all([
    db.collection('oneOnOnes').where('leaderId', '==', userId).get(),
    db.collection('oneOnOnes').where('memberId', '==', userId).get(),
  ]);
  const oneOnOnesArr = [
    ...leaderSnap.docs.map(d => ({ _id: d.id, ...d.data() })),
    ...memberSnap.docs.map(d => ({ _id: d.id, ...d.data() })),
  ];
  if (oneOnOnesArr.length > 0) results['oneOnOnes'] = oneOnOnesArr;
  return results;
}

async function deleteUserDocuments(db: Firestore, userId: string, snapshot: Record<string, any[]>) {
  const tasks: Promise<any>[] = [];
  for (const col of USER_DATA_COLLECTIONS) {
    if (!snapshot[col]) continue;
    for (const item of snapshot[col]) {
      tasks.push(db.collection(col).doc(item._id).delete());
    }
  }
  // 종료된 goals (활성 목표는 이관되었고 snapshot.goals 에는 종료된 것만 있음)
  if (snapshot['goals']) {
    for (const item of snapshot['goals']) {
      tasks.push(db.collection('goals').doc(item._id).delete());
    }
  }
  if (snapshot['mileages']) {
    tasks.push(db.collection('mileages').doc(userId).delete());
  }
  if (snapshot['oneOnOnes']) {
    for (const item of snapshot['oneOnOnes']) {
      tasks.push(db.collection('oneOnOnes').doc(item._id).delete());
    }
  }
  await Promise.all(tasks);
}

export async function POST(req: NextRequest) {
  try {
    const gate = await requireHr(req);
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });

    const body = await req.json().catch(() => ({}));
    const uid = typeof body?.uid === 'string' ? body.uid : '';
    const forceDeleteGoals = body?.forceDeleteGoals === true;
    if (!uid || uid.length > 128 || uid.includes('/')) return NextResponse.json({ error: 'uid 필요' }, { status: 400 });
    // 삭제자는 인증된 호출자로 기록한다(요청 값은 쓰지 않는다)
    const deletedBy = gate.uid;

    const db = adminDb();
    const auth = adminAuth.getAuth();

    // 0) 사용자 정보 가져오기 (백업 메타데이터용)
    const userSnap = await db.collection('users').doc(uid).get();
    const userData = userSnap.exists ? userSnap.data() : null;
    const userOrgId = userData?.organizationId ?? '';
    const userName = userData?.name ?? '';

    // 0-0) HR 관리자(마스터 아님)의 삭제 범위 — 아무것도 바꾸기 전에 확인한다
    if (!gate.isHrMaster) {
      if (!userData) return NextResponse.json({ error: '직원 정보가 없는 계정은 HR 마스터만 삭제할 수 있습니다.' }, { status: 403 });
      if (isMasterOnlyAccount(userData)) {
        return NextResponse.json({ error: 'HR 권한 계정(HR 마스터·HR 관리자)과 최고관리자 계정은 HR 마스터만 삭제할 수 있습니다.' }, { status: 403 });
      }
      if (uid === gate.uid) return NextResponse.json({ error: '본인 계정은 삭제할 수 없습니다.' }, { status: 403 });
      // 본인 소속 조직의 책임자 계정 — 삭제하면 아래 정리 단계에서 그 조직의 책임자 칸이 비워지고,
      //  '책임자 미지정 보정'(lib/approval-filters.ts)으로 요청자 본인이 그 조직의 평가 권한을 얻을 수 있다.
      //  조직 관리에서 본인 소속 조직의 책임자를 바꾸지 못하게 한 것(firestore.rules organizations)과 같은 기준이다(2026-12-29).
      const meSnap = await db.collection('users').doc(gate.uid).get();
      const myOrgId = meSnap.data()?.organizationId;
      if (typeof myOrgId === 'string' && myOrgId && !myOrgId.includes('/')) {
        const myOrgSnap = await db.collection('organizations').doc(myOrgId).get();
        if (myOrgSnap.exists && myOrgSnap.data()?.leaderId === uid) {
          return NextResponse.json({ error: '본인 소속 조직의 책임자 계정은 HR 마스터만 삭제할 수 있습니다.' }, { status: 403 });
        }
      }
    }
    // 로그인 계정을 이메일로 찾을 때 쓸 값 — 직원 정보의 이메일. 직원 정보가 없는 계정(HR 마스터만 가능)은 요청 값을 쓴다.
    const docEmail = typeof userData?.email === 'string' ? userData.email.trim() : '';
    const email: string = docEmail || (gate.isHrMaster && typeof body?.email === 'string' ? body.email.trim() : '');

    // 0-1) 활성 목표 이관 (v0.76) — 팀장(→본부장→임원) 에게 이관 후 수행자 재지정 대기
    let transferTarget: { targetUserId: string; targetOrgId: string } | null = null;
    let transferredGoalIds: string[] = [];
    let archivedGoals: any[] = [];
    let notifSentCount = 0;
    if (userOrgId && !forceDeleteGoals) {
      // forceDeleteGoals=true 면 이관 시도 안 함 → 활성 목표도 백업 후 삭제
      transferTarget = await resolveTransferTarget(db, uid, userOrgId);
    }
    {
      const goalsSnap = await db.collection('goals').where('userId', '==', uid).get();
      const allGoals = goalsSnap.docs.map(d => ({ _id: d.id, ...d.data() } as any));
      // 활성/종료 분리
      const activeGoals = allGoals.filter(g =>
        ACTIVE_GOAL_STATUSES.has(g.status) && !g.trashedAt && !g.softDeletedAt,
      );
      const inactiveGoals = allGoals.filter(g => !activeGoals.includes(g));
      if (transferTarget && activeGoals.length > 0) {
        // ① 목표 이관 + 이력 기록 (알림과 분리 — 이관은 반드시 완료)
        const transferTasks: Promise<any>[] = [];
        for (const g of activeGoals) {
          const newRelated = Array.from(new Set([...(g.relatedOrgIds ?? []), transferTarget.targetOrgId, userOrgId]));
          transferTasks.push(db.collection('goals').doc(g._id).update({
            userId: transferTarget.targetUserId,
            organizationId: transferTarget.targetOrgId,
            relatedOrgIds: newRelated,
            previousOwnerId: uid,
            previousOwnerName: userName,
            transferredAt: FieldValue.serverTimestamp(),
            needsReassignment: true,
            updatedAt: FieldValue.serverTimestamp(),
          }));
          transferTasks.push(db.collection('goalHistories').add({
            goalId: g._id,
            changedBy: deletedBy,
            changeType: 'OWNER_TRANSFERRED',
            previousStatus: g.status,
            newStatus: g.status,
            comment: `사용자 삭제로 인한 이관: ${userName} → 수행자 재지정 대기`,
            createdAt: FieldValue.serverTimestamp(),
          }));
          transferredGoalIds.push(g._id);
        }
        await Promise.all(transferTasks);

        // ② 이관 알림: 목표 이관 완료 후 별도 발송 (실패해도 이관에 영향 없음)
        for (const g of activeGoals) {
          try {
            await db.collection('notifications').add({
              userId: transferTarget.targetUserId,
              category: 'GOAL',
              title: g.title ?? '핵심목표',
              message: `${userName}님의 삭제로 '${g.title ?? '목표'}' 핵심목표가 이관되었습니다. 수행자 재지정이 필요합니다.`,
              link: `/goals/${g._id}`,
              read: false,
              createdAt: FieldValue.serverTimestamp(),
            });
            notifSentCount++;
          } catch (notifErr) {
            console.error(`[알림] 이관 알림 발송 실패 (goalId: ${g._id}):`, notifErr);
          }
        }
        console.log(`[이관] 목표 ${transferredGoalIds.length}건 이관, 알림 ${notifSentCount}건 발송 → ${transferTarget.targetUserId}`);
        archivedGoals = inactiveGoals;
      } else {
        // 이관 대상 없음 — 활성 목표도 백업+삭제 (orphan 방지)
        archivedGoals = allGoals;
      }
    }

    // 1) historical 데이터 수집
    const snapshot = await fetchUserDocuments(db, uid);
    if (archivedGoals.length > 0) snapshot['goals'] = archivedGoals;  // 종료 goals 백업 포함
    const counts = Object.fromEntries(Object.entries(snapshot).map(([k, v]) => [k, v.length]));
    counts['goalsTransferred'] = transferredGoalIds.length;
    const totalDocs = Object.values(counts).reduce((s, n) => s + n, 0);

    // 2) backup 문서 저장 (userDataBackups/{uid})
    if (totalDocs > 0 || userData) {
      await db.collection('userDataBackups').doc(uid).set({
        userId: uid,
        userName: userData?.name ?? '',
        email: userData?.email ?? email ?? '',
        originalOrganizationId: userData?.organizationId ?? '',
        originalRole: userData?.role ?? '',
        deletedAt: new Date(),
        deletedBy,
        userData: userData ?? null,
        data: snapshot,           // {goals:[...], weeklyTasks:[...], ...}
        counts,                   // {goals: 5, weeklyTasks: 30, ...}
      });
    }

    // 3) 원본 historical 데이터 삭제
    await deleteUserDocuments(db, uid, snapshot);

    // 3-1) 고아 참조 정리 — 다른 doc 에 남는 삭제된 userId 제거
    const orphanCleanup: Promise<any>[] = [];
    let orphanCounts = { collaborator: 0, innovation: 0, orgLeader: 0 };

    // (a) goals.collaboratorIds 에서 제거
    {
      const collabSnap = await db.collection('goals').where('collaboratorIds', 'array-contains', uid).get();
      collabSnap.docs.forEach(d => {
        orphanCleanup.push(d.ref.update({ collaboratorIds: FieldValue.arrayRemove(uid), updatedAt: FieldValue.serverTimestamp() }));
        orphanCounts.collaborator++;
      });
    }

    // (b) innovationActivities 의 pmIds / performerIds / memberIds 배열 + 단일 필드 정리
    {
      const innovSnap = await db.collection('innovationActivities').get();
      for (const d of innovSnap.docs) {
        const data = d.data();
        const patch: Record<string, any> = {};
        for (const field of ['pmIds', 'performerIds', 'memberIds']) {
          if (Array.isArray(data[field]) && data[field].includes(uid)) {
            patch[field] = FieldValue.arrayRemove(uid);
          }
        }
        for (const field of ['pmId', 'performerId', 'instructorId']) {
          if (data[field] === uid) patch[field] = FieldValue.delete();
        }
        if (Object.keys(patch).length > 0) {
          patch.updatedAt = FieldValue.serverTimestamp();
          orphanCleanup.push(d.ref.update(patch));
          orphanCounts.innovation++;
        }
      }
    }

    // (c) organizations.leaderId 가 삭제 대상이면 null 로
    {
      const ledSnap = await db.collection('organizations').where('leaderId', '==', uid).get();
      ledSnap.docs.forEach(d => {
        orphanCleanup.push(d.ref.update({ leaderId: null, updatedAt: FieldValue.serverTimestamp() }));
        orphanCounts.orgLeader++;
      });
    }

    await Promise.all(orphanCleanup);

    // 4) Firestore users 문서 삭제
    await db.collection('users').doc(uid).delete();

    // 5) Firebase Auth 계정 삭제
    let deletedAuthUid: string | null = null;
    try {
      await auth.deleteUser(uid);
      deletedAuthUid = uid;
    } catch {
      if (email) {
        try {
          const u = await auth.getUserByEmail(email);
          // HR 관리자의 요청: 그 이메일의 로그인 계정이 다른 직원(직원 정보가 따로 있는 계정)의 것이면 지우지 않는다.
          //  (초대 대기 문서의 이메일을 남의 것으로 바꿔 두고 삭제해 그 사람의 로그인 계정을 지우는 것 차단)
          const ownedByOther = !gate.isHrMaster && (await db.collection('users').doc(u.uid).get()).exists;
          if (!ownedByOther) {
            await auth.deleteUser(u.uid);
            deletedAuthUid = u.uid;
          }
        } catch { /* Auth 계정 없으면 패스 */ }
      }
    }

    // 6) 감사 로그 — 서버가 남긴다(실패해도 삭제 결과는 그대로 돌려준다)
    try {
      const backupSummary = Object.entries(counts).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(', ');
      let transferMsg = '';
      if (transferredGoalIds.length > 0 && transferTarget) {
        const targetSnap = await db.collection('users').doc(transferTarget.targetUserId).get();
        transferMsg = ` · 활성 목표 ${transferredGoalIds.length}건 → ${targetSnap.data()?.name ?? '수행자'} 이관`;
      } else if (!transferTarget) {
        transferMsg = ' · 이관 대상자 없음 (모두 백업)';
      }
      await db.collection('auditLogs').add({
        action: 'USER_DELETE',
        actorId: gate.uid,
        actorName: gate.name || gate.uid,
        targetId: uid,
        targetName: userName,
        details: `${gate.isHrMaster ? 'HR 마스터' : 'HR 관리자'} 실행 · ${docEmail || email || '(이메일 없음)'} 삭제`
          + `${backupSummary ? ` (백업: ${backupSummary})` : ''}${transferMsg}`,
        createdAt: FieldValue.serverTimestamp(),
      });
    } catch (logErr) {
      console.error('[delete-user] 감사 로그 실패:', logErr);
    }

    return NextResponse.json({
      ok: true,
      deletedAuthUid,
      backedUp: totalDocs > 0,
      counts,
      transferTarget,           // { targetUserId, targetOrgId } 또는 null
      transferredGoalCount: transferredGoalIds.length,
      notifSentCount,           // 알림 발송 건수 (0이면 발송 실패)
      orphanCounts,             // 고아 참조 정리 건수 (collaborator/innovation/orgLeader)
    });
  } catch (e: any) {
    console.error('[delete-user] 실패:', e);
    return NextResponse.json({ error: '서버 오류가 발생했습니다.' }, { status: 500 });
  }
}
