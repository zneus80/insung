export const dynamic = 'force-dynamic';

/**
 * 간편평가 업무목표계획서 — 읽기·쓰기 모두 이 서버 경로에서만 한다. (2026-12-28)
 *
 * 왜 서버에서만: 계획서는 본인·승인 단계의 책임자·HR 마스터·최고관리자만 봐야 하고, 연말에는 같은 문서에
 *   팀장·실장의 점수(본인에게 보이지 않음, 실장 점수는 팀장에게 보이지 않음)가 붙는다. 보는 사람에 따라
 *   내려줄 칸이 달라 보안 규칙만으로는 가릴 수 없으므로, 컬렉션(simpleEvalSheets)은 규칙에 열어 두지 않고
 *   (규칙에 없는 컬렉션은 화면에서 읽고 쓸 수 없다) 서버가 요청자를 확인한 뒤 필요한 칸만 내려준다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { op, year?, ... }
 *   읽기
 *     mine      { year }                 내 계획서와 승인 단계
 *     get       { userId, year }         다른 사람의 계획서 — 승인 단계의 책임자, HR 마스터, 최고관리자
 *     list      { year }                 승인·조회 목록 — 책임자는 본인이 승인 단계에 든 대상자, HR 마스터·최고관리자는 전체
 *     summary   { year }                 메뉴 배지·대시보드용 — 내 상태, 내 승인 대기 건수
 *     lockInfo  { orgId }                조직 관리용 — 그 조직 범위에서 올해 승인 요청·확정된 계획서 수(HR·최고관리자)
 *   쓰기(활성 연도이면서 확정되지 않은 연도만)
 *     save      { year, items }          임시저장 — 본인, 작성 중·반려 상태
 *     submit    { year, items }          승인 요청 — 검증 통과 시. 위에 승인자가 없는 사람(지정 조직의 책임자)은 바로 확정
 *     withdraw  { year }                 회수 — 본인, 승인 요청 중 → 작성 중
 *     reopen    { year }                 수정 — 본인, 확정 → 작성 중(다시 승인받아야 한다)
 *     approve   { userId, year }         승인 — 지금 차례인 책임자만
 *     reject    { userId, year, reason } 반려 — 지금 차례인 책임자만, 사유 필수
 * 응답: { ok: true, ... } 또는 { error: '사유' }(4xx)
 *
 * 대상자·승인 단계·검증 기준은 lib/simple-eval.ts 한곳의 판정을 쓴다(화면과 같은 기준).
 * 작성 중·반려 상태의 내용은 본인만 본다 — 다른 사람에게는 상태만 내려준다.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp, type Firestore, type DocumentData } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { isCeoWriter } from '@/lib/ceo-viewer';
import {
  isSimpleEvalTarget, isSimpleEvalTop, isSimpleEvalApproverOf, leadsSimpleEvalOrg,
  simpleEvalRoot, simpleEvalSteps, simpleEvalStepStates, nextSimpleEvalStep,
  simpleEvalSectionWeights, parseSectionWeights, sanitizeSimplePlanItems, validateSimplePlan,
  SIMPLE_PLAN_LIMITS,
  type SimpleOrg, type SimplePerson, type SimpleEvalStep, type SectionWeights,
} from '@/lib/simple-eval';
import type { SimplePlanItem, SimplePlanStatus } from '@/types';

const COL = 'simpleEvalSheets';
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_HISTORY = 40;

function getAdminApp() {
  if (getApps().length > 0) return getApp();
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_KEY 환경변수가 없습니다.');
  return initializeApp({ credential: cert(JSON.parse(raw) as ServiceAccount) });
}

function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status });
}

/** 트랜잭션 안에서 판정한 거절 사유 */
interface Refusal { refuse: [number, string] }
const refuse = (status: number, error: string): Refusal => ({ refuse: [status, error] });
function isRefusal(v: unknown): v is Refusal {
  return !!v && typeof v === 'object' && 'refuse' in (v as Record<string, unknown>);
}

/** Firestore Timestamp 를 ISO 문자열로 깊은 변환(화면이 Date 로 복원) */
function serialize(v: unknown): unknown {
  if (v === null || v === undefined) return v;
  if (v instanceof Timestamp) return v.toDate().toISOString();
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(serialize);
  if (typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = serialize(val);
    return out;
  }
  return v;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

interface Person extends SimplePerson {
  name: string;
  position: string;
  hidden: boolean; // 표시범위 잠금 대상(viewTag)
}
function toPerson(id: string, d: DocumentData | undefined): Person | null {
  if (!d) return null;
  return {
    id, role: d.role, organizationId: d.organizationId, isActive: d.isActive,
    name: str(d.name), position: str(d.position), hidden: d.viewTag === true,
  };
}

async function loadOrgs(db: Firestore): Promise<SimpleOrg[]> {
  const snap = await db.collection('organizations').get();
  return snap.docs.map(d => {
    const o = d.data();
    return {
      id: d.id, name: o.name, type: o.type, parentId: o.parentId ?? null, leaderId: o.leaderId ?? null,
      isSimpleEval: o.isSimpleEval, simpleEvalWeights: o.simpleEvalWeights, archivedAt: o.archivedAt ?? null,
    };
  });
}

/** 사용자 이름 조회(단계 표시용) — 없는 사람은 빈 이름 */
async function loadNames(db: Firestore, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(id => ID_RE.test(id)))];
  const out = new Map<string, string>();
  if (uniq.length === 0) return out;
  const snaps = await db.getAll(...uniq.map(id => db.collection('users').doc(id)));
  snaps.forEach(s => out.set(s.id, str(s.data()?.name)));
  return out;
}

const STATUSES: SimplePlanStatus[] = ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED'];
const statusOf = (d: DocumentData | null | undefined): SimplePlanStatus | null =>
  d && STATUSES.includes(d.status) ? (d.status as SimplePlanStatus) : null;
const approvedOrgIdsOf = (d: DocumentData | null | undefined): string[] =>
  Array.isArray(d?.approvals) ? d.approvals.map((a: { orgId?: unknown }) => str(a?.orgId)).filter(Boolean) : [];

interface ViewCtx {
  orgs: SimpleOrg[];
  names: Map<string, string>;
  viewerUid: string;
  writable: boolean;
}

/** 한 사람의 계획서를 보는 사람에 맞춰 내려줄 모양으로 만든다 */
function buildView(owner: Person, sheet: DocumentData | null, c: ViewCtx) {
  const isOwner = owner.id === c.viewerUid;
  const target = isSimpleEvalTarget(owner, c.orgs);
  const root = simpleEvalRoot(owner.organizationId, c.orgs);
  const steps = target ? simpleEvalSteps(owner, c.orgs) : [];
  const top = target && isSimpleEvalTop(owner, c.orgs);
  const status = statusOf(sheet);
  const approved = approvedOrgIdsOf(sheet);
  const states = simpleEvalStepStates(status, steps, approved);
  const next = status === 'PENDING' ? nextSimpleEvalStep(steps, approved) : null;
  const ownOrg = c.orgs.find(o => o.id === owner.organizationId);
  // 구분별 가중치 — 승인 요청·확정된 계획서는 그때 값, 작성 중·반려는 지금 조직 설정
  const frozen = status === 'PENDING' || status === 'APPROVED' ? parseSectionWeights(sheet?.sectionWeights) : null;
  const sectionWeights: SectionWeights = frozen ?? simpleEvalSectionWeights(root);
  // 작성 중·반려 상태의 내용은 본인만 본다
  const contentHidden = !isOwner && (status === 'DRAFT' || status === 'REJECTED');
  const editable = isOwner && target && c.writable && (status === null || status === 'DRAFT' || status === 'REJECTED');

  return {
    owner: {
      id: owner.id, name: owner.name, position: owner.position, role: str(owner.role),
      orgId: str(owner.organizationId), orgName: str(ownOrg?.name),
    },
    target,
    top,
    rootOrgId: root?.id ?? null,
    rootOrgName: str(root?.name),
    sectionWeights,
    steps: steps.map((s, i) => ({
      orgId: s.orgId, orgName: s.orgName, label: s.label,
      leaderId: s.leaderId, leaderName: c.names.get(s.leaderId) ?? '', state: states[i],
    })),
    nextApproverId: next?.leaderId ?? null,
    writable: c.writable,
    contentHidden,
    sheet: sheet ? serialize({
      id: `${owner.id}_${sheet.cycleYear}`,
      userId: owner.id,
      cycleYear: sheet.cycleYear,
      status,
      items: contentHidden ? [] : (Array.isArray(sheet.items) ? sheet.items : []),
      approvals: Array.isArray(sheet.approvals) ? sheet.approvals : [],
      rejection: sheet.rejection ?? null,
      submittedAt: sheet.submittedAt ?? null,
      approvedAt: sheet.approvedAt ?? null,
      history: Array.isArray(sheet.history) ? sheet.history : [],
      updatedAt: sheet.updatedAt ?? null,
    }) : null,
    can: {
      edit: editable,
      withdraw: isOwner && target && c.writable && status === 'PENDING',
      reopen: isOwner && target && c.writable && status === 'APPROVED',
      decide: !isOwner && c.writable && status === 'PENDING' && !!next && next.leaderId === c.viewerUid,
    },
  };
}

type NotifyType = 'SIMPLE_PLAN_SUBMITTED' | 'SIMPLE_PLAN_APPROVED' | 'SIMPLE_PLAN_REJECTED';
interface Notify { userId: string; type: NotifyType; title: string; message: string; link: string }

function pushHistory(prev: unknown, ev: Record<string, unknown>): unknown[] {
  const list = Array.isArray(prev) ? prev : [];
  return [...list, ev].slice(-MAX_HISTORY);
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

    const [meSnap, settingsSnap] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('systemSettings').doc('global').get(),
    ]);
    const meData = meSnap.data();
    const me = toPerson(uid, meData);
    if (!me || !meData || meData.isActive === false) return fail(403, '권한이 없습니다.');

    const settings = settingsSnap.data() ?? {};
    const activeYear: number = typeof settings.activeYear === 'number' ? settings.activeYear : new Date().getFullYear();
    const lockedYears: number[] = Array.isArray(settings.lockedYears) ? settings.lockedYears : [];
    const viewScopeLocked = settings.viewScopeLocked === true;

    const body = await req.json().catch(() => ({}));
    const op: string = typeof body?.op === 'string' ? body.op : '';
    const year = body?.year === undefined ? activeYear : Number(body.year);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) return fail(400, '연도가 올바르지 않습니다.');
    const writable = year === activeYear && !lockedYears.includes(year);

    // 전체 열람: HR 마스터·최고관리자(읽기만). HR 관리자(마스터 아님)는 본인 역할 범위로만 본다.
    const allAccess = meData.isHrMaster === true || meData.role === 'CEO';
    const orgs = await loadOrgs(db);
    const sheetRef = (userId: string) => db.collection(COL).doc(`${userId}_${year}`);
    const ctxFor = async (owner: Person): Promise<ViewCtx> => ({
      orgs,
      names: await loadNames(db, simpleEvalSteps(owner, orgs).map(s => s.leaderId)),
      viewerUid: uid,
      writable,
    });

    // ───────── 읽기 ─────────
    if (op === 'mine') {
      const snap = await sheetRef(uid).get();
      return NextResponse.json({ ok: true, activeYear, view: buildView(me, snap.exists ? snap.data()! : null, await ctxFor(me)) });
    }

    if (op === 'get') {
      const userId = str(body?.userId);
      if (!ID_RE.test(userId)) return fail(400, '잘못된 요청입니다.');
      const owner = userId === uid ? me : toPerson(userId, (await db.collection('users').doc(userId).get()).data());
      if (!owner) return fail(404, '사용자를 찾을 수 없습니다.');
      if (owner.id !== uid) {
        if (viewScopeLocked && owner.hidden) return fail(404, '사용자를 찾을 수 없습니다.');
        if (!allAccess && !isSimpleEvalApproverOf(uid, owner, orgs)) return fail(403, '이 계획서를 볼 권한이 없습니다.');
      }
      const snap = await sheetRef(owner.id).get();
      return NextResponse.json({ ok: true, activeYear, view: buildView(owner, snap.exists ? snap.data()! : null, await ctxFor(owner)) });
    }

    if (op === 'list') {
      const leads = leadsSimpleEvalOrg(uid, orgs);
      if (!allAccess && !leads) return NextResponse.json({ ok: true, activeYear, scope: 'NONE', rows: [] });
      const [usersSnap, sheetsSnap] = await Promise.all([
        db.collection('users').get(),
        db.collection(COL).where('cycleYear', '==', year).get(),
      ]);
      const people = usersSnap.docs.map(d => toPerson(d.id, d.data())).filter((p): p is Person => !!p);
      const names = new Map(people.map(p => [p.id, p.name]));
      const sheets = new Map(sheetsSnap.docs.map(d => [str(d.data().userId), d.data()]));
      const orgName = new Map(orgs.map(o => [o.id, str(o.name)]));
      const rows = people
        .filter(p => isSimpleEvalTarget(p, orgs) && !(viewScopeLocked && p.hidden))
        .filter(p => allAccess || (p.id !== uid && isSimpleEvalApproverOf(uid, p, orgs)))
        .map(p => {
          const sheet = sheets.get(p.id) ?? null;
          const status = statusOf(sheet);
          const steps = simpleEvalSteps(p, orgs);
          const approved = approvedOrgIdsOf(sheet);
          const states = simpleEvalStepStates(status, steps, approved);
          const next = status === 'PENDING' ? nextSimpleEvalStep(steps, approved) : null;
          return {
            userId: p.id, name: p.name, position: p.position, role: str(p.role),
            orgId: str(p.organizationId), orgName: orgName.get(str(p.organizationId)) ?? '',
            top: isSimpleEvalTop(p, orgs),
            status: status ?? 'NONE',
            submittedAt: serialize(sheet?.submittedAt ?? null),
            approvedAt: serialize(sheet?.approvedAt ?? null),
            steps: steps.map((s, i) => ({ label: s.label, leaderName: names.get(s.leaderId) ?? '', state: states[i] })),
            nextLabel: next?.label ?? null,
            nextApproverName: next ? (names.get(next.leaderId) ?? '') : null,
            awaitingMe: writable && !!next && next.leaderId === uid,
          };
        })
        .sort((a, b) =>
          a.orgName.localeCompare(b.orgName, 'ko')
          || Number(b.role === 'TEAM_LEAD') - Number(a.role === 'TEAM_LEAD')
          || a.name.localeCompare(b.name, 'ko'));
      return NextResponse.json({ ok: true, activeYear, scope: allAccess ? 'ALL' : 'LED', rows });
    }

    if (op === 'summary') {
      const target = isSimpleEvalTarget(me, orgs);
      const leads = leadsSimpleEvalOrg(uid, orgs);
      let myStatus: string | null = null;
      if (target) myStatus = statusOf((await sheetRef(uid).get()).data()) ?? 'NONE';
      let pendingMine = 0;
      if (leads && writable) {
        const pend = (await db.collection(COL).where('cycleYear', '==', year).get()).docs
          .map(d => d.data()).filter(d => d.status === 'PENDING' && ID_RE.test(str(d.userId)) && d.userId !== uid);
        if (pend.length > 0) {
          const ownerSnaps = await db.getAll(...pend.map(d => db.collection('users').doc(str(d.userId))));
          pend.forEach((d, i) => {
            const owner = toPerson(ownerSnaps[i].id, ownerSnaps[i].data());
            if (!owner || !isSimpleEvalTarget(owner, orgs) || (viewScopeLocked && owner.hidden)) return;
            const next = nextSimpleEvalStep(simpleEvalSteps(owner, orgs), approvedOrgIdsOf(d));
            if (next?.leaderId === uid) pendingMine++;
          });
        }
      }
      return NextResponse.json({ ok: true, activeYear, target, leads, myStatus, pendingMine });
    }

    if (op === 'lockInfo') {
      // 조직 관리에서 간편평가 체크·가중치를 바꿔도 되는지 — 건수만 돌려준다
      const canManageOrgs = meData.isHrAdmin === true || meData.isHrMaster === true || isCeoWriter(meData);
      if (!canManageOrgs) return fail(403, '권한이 없습니다.');
      const orgId = str(body?.orgId);
      if (!ID_RE.test(orgId)) return fail(400, '잘못된 요청입니다.');
      const subtree = new Set<string>();
      const walk = (id: string, depth: number) => {
        if (subtree.has(id) || depth > 12) return;
        subtree.add(id);
        orgs.filter(o => o.parentId === id).forEach(c => walk(c.id, depth + 1));
      };
      walk(orgId, 0);
      const docs = (await db.collection(COL).where('cycleYear', '==', activeYear).get()).docs.map(d => d.data());
      const submitted = docs.filter(d =>
        (d.status === 'PENDING' || d.status === 'APPROVED')
        && (subtree.has(str(d.organizationId)) || d.rootOrgId === orgId)).length;
      return NextResponse.json({ ok: true, year: activeYear, submitted });
    }

    // ───────── 쓰기 ─────────
    const WRITE_OPS = ['save', 'submit', 'withdraw', 'reopen', 'approve', 'reject'];
    if (!WRITE_OPS.includes(op)) return fail(400, '잘못된 요청입니다.');
    if (lockedYears.includes(year)) return fail(409, `${year}년은 확정된 연도입니다. 계획서를 바꿀 수 없습니다.`);
    if (year !== activeYear) return fail(409, `지금은 ${activeYear}년 계획서만 작성·승인할 수 있습니다.`);

    const now = FieldValue.serverTimestamp();
    const stamp = Timestamp.now(); // 배열 안에는 서버 시각 표시를 넣을 수 없어 요청 처리 시각을 쓴다
    const notify: Notify[] = [];

    // ── 본인 작업 ──
    if (op === 'save' || op === 'submit' || op === 'withdraw' || op === 'reopen') {
      if (!isSimpleEvalTarget(me, orgs)) return fail(403, '간편평가 대상이 아닙니다.');
      const root = simpleEvalRoot(me.organizationId, orgs)!;
      const weights = simpleEvalSectionWeights(root);
      const ref = sheetRef(uid);
      const actor = { by: uid, byName: me.name, at: stamp };

      let items: SimplePlanItem[] = [];
      let steps: SimpleEvalStep[] = [];
      if (op === 'save' || op === 'submit') {
        const clean = sanitizeSimplePlanItems(body?.items);
        if (!clean) return fail(400, '계획서 내용이 올바르지 않습니다. 화면을 새로 고친 뒤 다시 시도해 주세요.');
        items = clean;
      }
      if (op === 'submit') {
        const errors = validateSimplePlan(items, weights);
        if (errors.length > 0) return fail(400, errors[0], { errors });
        steps = simpleEvalSteps(me, orgs);
        if (steps.length === 0 && !isSimpleEvalTop(me, orgs)) {
          return fail(409, '승인할 책임자가 지정되어 있지 않습니다. 인사팀에 조직 책임자 지정을 요청해 주세요.');
        }
      }

      const result = await db.runTransaction(async tx => {
        const snap = await tx.get(ref);
        const cur = snap.exists ? snap.data()! : null;
        const status = statusOf(cur) ?? 'DRAFT';
        const base = {
          userId: uid, cycleYear: year,
          organizationId: str(me.organizationId), rootOrgId: root.id,
          updatedAt: now,
        };

        if (op === 'save' || op === 'submit') {
          if (status !== 'DRAFT' && status !== 'REJECTED') {
            return refuse(409, '승인 요청 중이거나 확정된 계획서는 바로 고칠 수 없습니다. 회수하거나 수정으로 되돌린 뒤 고쳐 주세요.');
          }
          const content = { ...base, sectionWeights: weights, items };
          if (op === 'save') {
            if (cur) tx.update(ref, content);
            else tx.set(ref, { ...content, status: 'DRAFT', approvals: [], rejection: null, history: [], createdAt: now });
            return {};
          }
          // submit — 위에 승인자가 없는 사람(지정 조직의 책임자)은 제출로 확정
          const direct = steps.length === 0;
          const next = {
            ...content,
            status: direct ? 'APPROVED' : 'PENDING',
            approvals: [],
            rejection: null,
            submittedAt: now,
            approvedAt: direct ? now : null,
            history: pushHistory(cur?.history, { type: 'SUBMITTED', ...actor, ...(direct ? { note: '위 승인자가 없어 바로 확정' } : {}) }),
          };
          if (cur) tx.update(ref, next);
          else tx.set(ref, { ...next, createdAt: now });
          return {};
        }

        if (!cur) return refuse(404, '계획서가 없습니다.');
        if (op === 'withdraw') {
          if (status !== 'PENDING') return refuse(409, '승인 요청 중인 계획서만 회수할 수 있습니다.');
          tx.update(ref, {
            ...base, status: 'DRAFT', approvals: [], submittedAt: null,
            history: pushHistory(cur.history, { type: 'WITHDRAWN', ...actor }),
          });
          return {};
        }
        // reopen
        if (status !== 'APPROVED') return refuse(409, '확정된 계획서만 수정으로 되돌릴 수 있습니다.');
        tx.update(ref, {
          ...base, status: 'DRAFT', approvals: [], submittedAt: null, approvedAt: null,
          history: pushHistory(cur.history, { type: 'REOPENED', ...actor }),
        });
        return {};
      });
      if (isRefusal(result)) return fail(result.refuse[0], result.refuse[1]);

      if (op === 'submit' && steps.length > 0) {
        notify.push({
          userId: steps[0].leaderId, type: 'SIMPLE_PLAN_SUBMITTED',
          title: '업무목표계획서 승인 요청',
          message: `${me.name}님이 ${year}년 업무목표계획서 승인을 요청했습니다.`,
          link: `/simple-plan?user=${uid}`,
        });
      }
      const fresh = await ref.get();
      return NextResponse.json({ ok: true, activeYear, notify, view: buildView(me, fresh.exists ? fresh.data()! : null, await ctxFor(me)) });
    }

    // ── 승인·반려 ──
    const userId = str(body?.userId);
    if (!ID_RE.test(userId)) return fail(400, '잘못된 요청입니다.');
    if (userId === uid) return fail(403, '본인의 계획서는 직접 승인·반려할 수 없습니다.');
    const owner = toPerson(userId, (await db.collection('users').doc(userId).get()).data());
    if (!owner || (viewScopeLocked && owner.hidden)) return fail(404, '사용자를 찾을 수 없습니다.');
    if (!isSimpleEvalTarget(owner, orgs)) return fail(409, '간편평가 대상이 아닌 사람의 계획서입니다.');
    const steps = simpleEvalSteps(owner, orgs);
    if (!steps.some(s => s.leaderId === uid)) return fail(403, '이 계획서의 승인자가 아닙니다.');

    let reason = '';
    if (op === 'reject') {
      reason = str(body?.reason).trim();
      if (!reason) return fail(400, '반려 사유를 적어 주세요.');
      if (reason.length > SIMPLE_PLAN_LIMITS.reason) return fail(400, `반려 사유는 ${SIMPLE_PLAN_LIMITS.reason}자까지 적을 수 있습니다.`);
    }

    const ref = sheetRef(userId);
    const result = await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const cur = snap.exists ? snap.data()! : null;
      if (!cur || statusOf(cur) !== 'PENDING') return refuse(409, '승인 요청 중인 계획서가 아닙니다. 화면을 새로 고쳐 주세요.');
      const approved = approvedOrgIdsOf(cur);
      const step = nextSimpleEvalStep(steps, approved);
      if (!step || step.leaderId !== uid) return refuse(409, '지금은 승인할 차례가 아닙니다. 화면을 새로 고쳐 주세요.');
      const actor = { by: uid, byName: me.name, at: stamp };

      if (op === 'reject') {
        tx.update(ref, {
          status: 'REJECTED', approvals: [],
          rejection: { orgId: step.orgId, label: step.label, ...actor, reason },
          updatedAt: now,
          history: pushHistory(cur.history, { type: 'REJECTED', ...actor, label: step.label, note: reason }),
        });
        return { after: null as SimpleEvalStep | null, step };
      }
      const approvals = [...(Array.isArray(cur.approvals) ? cur.approvals : []), { orgId: step.orgId, label: step.label, ...actor }];
      const after = nextSimpleEvalStep(steps, [...approved, step.orgId]);
      tx.update(ref, {
        approvals,
        ...(after ? {} : { status: 'APPROVED', approvedAt: now }),
        updatedAt: now,
        history: pushHistory(cur.history, { type: 'APPROVED', ...actor, label: step.label }),
      });
      return { after, step };
    });
    if (isRefusal(result)) return fail(result.refuse[0], result.refuse[1]);

    if (op === 'reject') {
      const short = reason.length > 200 ? `${reason.slice(0, 200)}…` : reason;
      notify.push({
        userId, type: 'SIMPLE_PLAN_REJECTED',
        title: '업무목표계획서 반려',
        message: `${year}년 업무목표계획서가 반려되었습니다. 사유: ${short}`,
        link: '/simple-plan',
      });
    } else if (result.after) {
      notify.push({
        userId: result.after.leaderId, type: 'SIMPLE_PLAN_SUBMITTED',
        title: '업무목표계획서 승인 요청',
        message: `${owner.name}님의 ${year}년 업무목표계획서가 ${result.step.label} 승인을 거쳐 올라왔습니다.`,
        link: `/simple-plan?user=${userId}`,
      });
    } else {
      notify.push({
        userId, type: 'SIMPLE_PLAN_APPROVED',
        title: '업무목표계획서 확정',
        message: `${year}년 업무목표계획서가 확정되었습니다.`,
        link: '/simple-plan',
      });
    }
    const fresh = await ref.get();
    return NextResponse.json({ ok: true, activeYear, notify, view: buildView(owner, fresh.exists ? fresh.data()! : null, await ctxFor(owner)) });
  } catch (e) {
    console.error('[simple-eval/plan] 실패', e);
    return fail(500, '처리 중 오류가 발생했습니다.');
  }
}
