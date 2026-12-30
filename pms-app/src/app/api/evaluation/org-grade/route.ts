export const dynamic = 'force-dynamic';

/**
 * 조직평가등급 읽기 프록시 (§6-1).
 *  - Firestore 규칙에서 orgEvaluations 직접 읽기는 HR·CEO 만 허용한다(기존: 로그인한 누구나 전 조직 등급 열람 가능).
 *  - 그 외 사용자는 이 API 로만 읽는다:
 *      · '조직평가결과 공개'(orgEvalPublish/{year}.published) 이전 → 빈 배열
 *      · 공개 이후 → 본인 소속 조직의 상위 체인(팀→본부→부문) + 본인이 책임자인 조직의 평가만
 *    즉, 남의 부문/공장 등급은 어떤 경우에도 내려가지 않는다.
 */
import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getEffectiveEvalRole, isLeaderlessHome } from '@/lib/approval-filters';
import { isEvalUnitOrg } from '@/lib/org-eval';
import type { Organization } from '@/types';

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

function iso(v: any): string | undefined {
  if (!v) return undefined;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (typeof v.toDate === 'function') return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  return undefined;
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

    const body = await req.json().catch(() => ({}));
    const year = Number(body.year);
    if (!Number.isFinite(year)) return NextResponse.json({ error: 'year 필요' }, { status: 400 });

    const me = (await db.collection('users').doc(uid).get()).data();
    if (!me || me.isActive === false) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    // 전체 열람은 HR마스터·CEO 만 — HR관리자(마스터 아님)는 일반 직원과 같은 범위(§6-1)
    const allAccess = me.isHrMaster === true || me.role === 'CEO';

    // ── 등급 쿼터(배분표) 조회 — body.kind === 'quotas' ──
    //  배분표 문서에는 조직등급(orgGrade)이 함께 들어 있어, 직접 읽기를 열어 두면 공개 전 조직등급이 전 직원에게 새어 나간다.
    //  · HR·CEO: 전체
    //  · 팀장·임원(평가 작성자): 본인 책임 조직(그 상위 체인·산하)의 배분표만 — 평가 작성 참고용(§6-1 부수 원칙).
    //    본인 소속 조직의 상위 체인은 다른 사람이 책임자인 조직에 소속만 된 경우에는 넣지 않는다(차순위 임원의 소속 부문은 설계된 범위라 넣는다)
    //    지금 평가 단위인 조직의 표만 — 단위 지정을 푼 조직에 남은 옛 표는 주지 않는다
    //  · 팀원: 없음
    if (body.kind === 'quotas') {
      const qSnap = await db.collection('divisionGradeQuotas').where('cycleYear', '==', year).get();
      let quotas = qSnap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));
      if (!allAccess) {
        if (me.role !== 'TEAM_LEAD' && me.role !== 'EXECUTIVE') return NextResponse.json({ quotas: [] });
        const orgSnap = await db.collection('organizations').get();
        const orgs = new Map(orgSnap.docs.map(d => [d.id, d.data() as any]));
        // 역할만 있고 평가 권한이 없는 계정(다른 사람이 책임자인 조직에 소속만 된 팀장·임원 역할)은 평가 작성자가 아니다 — 배분표 없음(2026-12-29)
        const orgList = orgSnap.docs.map(d => ({ id: d.id, ...d.data() })) as Organization[];
        const eff = getEffectiveEvalRole(uid, me.role, me.organizationId ?? undefined, orgList);
        if (eff === 'MEMBER') {
          return NextResponse.json({ quotas: [] });
        }
        const allowed = new Set<string>();
        const addChain = (start: string | null | undefined) => {
          let cur = start;
          for (let guard = 0; cur && guard < 20 && !allowed.has(cur); guard++) {
            allowed.add(cur);
            cur = orgs.get(cur)?.parentId;
          }
        };
        // 평가 단위(배분표가 달리는 조직)는 책임 조직의 '산하'일 수도 있으므로 산하 조직도 포함
        const addDescendants = (rootId: string) => {
          const stack = [rootId];
          const seen = new Set<string>();
          while (stack.length) {
            const cur = stack.pop()!;
            if (seen.has(cur)) continue;
            seen.add(cur); allowed.add(cur);
            orgs.forEach((o, id) => { if (o.parentId === cur) stack.push(id); });
          }
        };
        const ledIds: string[] = [];
        orgs.forEach((o, id) => { if (o.leaderId === uid) ledIds.push(id); });
        ledIds.forEach(id => addChain(id));
        ledIds.forEach(id => addDescendants(id));
        // 소속 조직을 통한 배분표 — 다른 사람이 책임자인 조직에 소속만 된 사람에게는 주지 않는다(2026-12-29).
        //  다른 조직의 책임자이면서 소속은 남의 조직인 겸직자는 소속 조직에서는 팀원과 같다 — 평가하지 않는 소속 부문의 배분표(조직 등급 포함)를 받지 않는다.
        //  (종전에는 소속 조직의 상위 체인을 조건 없이 넣어, 다른 부문의 팀을 맡은 사람이 본인 소속 부문의 배분표까지 받았다)
        //  · 본인이 책임자인 소속 조직은 위 ledIds 로 이미 들어 있다.
        //  · 차순위 임원(부문 소속 비책임 임원 — CLAUDE.md §2 케이스 B 의 설계된 역할)은 소속 부문의 책임자가 있어도 그 부문의 표를 받는다.
        //  · 책임자가 비어 있는 소속 조직은 종전대로다(책임자 미지정 보정).
        const homeOrg = me.organizationId ? orgs.get(me.organizationId) : undefined;
        const homeLedByOther = !!homeOrg?.leaderId && homeOrg.leaderId !== uid;
        const homeOpen = !!homeOrg && (!homeLedByOther || eff === 'EXEC_SUB');
        if (homeOpen) addChain(me.organizationId);
        // 임원 역할 — 소속 조직 산하의 평가 단위: 차순위 임원의 소속 부문, 그 밖에는 책임자가 비어 있는 소속 팀·본부일 때만(책임자 미지정 보정)
        if (homeOpen && me.role === 'EXECUTIVE' && homeOrg && (homeOrg.type === 'DIVISION' || isLeaderlessHome(homeOrg))) addDescendants(me.organizationId);
        // 지금 평가 단위가 아닌 조직에 남아 있는 배분표(조직평가 단위 지정을 푼 뒤 남은 옛 문서)는 내려주지 않는다(2026-12-29).
        //  배분표는 평가 단위에 달리고 팀원평가·평가등급확정 화면도 평가 단위의 표만 쓴다 — 단위가 아닌 조직의 표는 어느 화면에도 쓰이지 않으면서
        //  그 조직의 등급 글자만 조직평가결과 공개 전에 실어 보내게 된다.
        const unitIds = new Set(orgList.filter(o => isEvalUnitOrg(o, orgList)).map(o => o.id));
        quotas = quotas.filter(q => allowed.has(q.organizationId) && unitIds.has(q.organizationId));
      }
      return NextResponse.json({
        quotas: quotas.map(q => ({ ...q, updatedAt: iso(q.updatedAt), confirmedAt: iso(q.confirmedAt) })),
      });
    }

    const snap = await db.collection('orgEvaluations').where('cycleYear', '==', year).get();
    let docs = snap.docs.map(d => ({ id: d.id, ...(d.data() as any) }));

    if (!allAccess) {
      const pub = await db.collection('orgEvalPublish').doc(String(year)).get();
      if (!(pub.exists && pub.data()?.published === true)) return NextResponse.json({ evals: [] });

      const orgSnap = await db.collection('organizations').get();
      const orgs = new Map(orgSnap.docs.map(d => [d.id, d.data() as any]));
      const allowed = new Set<string>();
      // 본인 소속 조직의 상위 체인
      let cur: string | null | undefined = me.organizationId;
      for (let guard = 0; cur && guard < 20 && !allowed.has(cur); guard++) {
        allowed.add(cur);
        cur = orgs.get(cur)?.parentId;
      }
      // 본인이 책임자인 조직
      orgs.forEach((o, id) => { if (o.leaderId === uid) allowed.add(id); });
      docs = docs.filter(e => allowed.has(e.organizationId) && e.status === 'APPROVED');
    }

    const evals = docs.map(e => ({
      ...e,
      createdAt: iso(e.createdAt) ?? new Date().toISOString(),
      updatedAt: iso(e.updatedAt) ?? new Date().toISOString(),
      approvedAt: iso(e.approvedAt),
    }));
    return NextResponse.json({ evals });
  } catch (err) {
    console.error('[org-grade] 실패:', err);
    return NextResponse.json({ error: 'internal error' }, { status: 500 });
  }
}
