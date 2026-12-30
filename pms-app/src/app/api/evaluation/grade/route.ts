export const dynamic = 'force-dynamic';

/**
 * 개인평가 쓰기(의견·등급 배정·확정) — 서버에서만 수행.
 *
 * 왜: 규칙만으로는 "누가 이 사람의 등급을 확정할 수 있는가"(평가 단위·가장 가까운 상위 임원)를 판정할 수 없어,
 *     평가자의 직접 쓰기를 열어 두면 팀장이 팀원 문서에 최종 등급·확정 상태를 써넣거나 확정된 등급을 바꿀 수 있었다.
 *     그래서 등급 문서(individualEvaluations)는 서버와 HR마스터·CEO 만 쓰고(firestore.rules),
 *     평가자의 모든 쓰기는 이 API 가 '화면이 허용하는 사람·대상·단계'인지 확인한 뒤 대신 기록한다.
 *     권한 판정은 lib/eval-write-authz.ts(두 평가 화면의 규칙을 옮긴 것)를 따른다.
 *
 * 인증: Authorization: Bearer <Firebase ID Token>
 * body: { op, year, ... } — year 는 현재 평가 연도(활성 연도)여야 하고 확정(잠금)된 연도가 아니어야 한다.
 *   opinion         { userId, grade, comment, kind? }  1차(팀장)·2차(본부장) 의견 제출·수정
 *   withdrawOpinion { userId, kind? }                  의견 회수
 *                   (수정·회수는 그 의견을 쓴 사람만 — 쓴 사람이 이 대상자의 평가 권한을 잃었으면 지금의 자격자가 이어받는다)
 *   assign          { userId, grade, comment }         등급 배정(평가 단위 확정자, 확정 전까지 수정 가능)
 *   unassign        { userId }                         등급 배정 해제(확정 전까지 — 가득 찬 등급의 자리를 비워 맞바꿀 수 있게 한다)
 *   unitConfirm     { unitId, role? }                  평가완료(단독) / 본부 확정(1차) / 최종 확정(2차)
 *   revise          { unitId, comment }                최종 확정자의 수정요청(본부 확정 해제)
 *   selfSubmit      {}                                 본인 자기평가 제출에 따른 상태 표시
 * 응답: { ok: true, ... } 또는 { error: '사유' }(4xx). 등급·의견 내용은 돌려주지 않는다.
 */

import { NextRequest, NextResponse } from 'next/server';
import { initializeApp, getApps, getApp, cert, ServiceAccount } from 'firebase-admin/app';
import {
  getFirestore, FieldValue, Timestamp,
  type Firestore, type Transaction, type DocumentReference, type DocumentData,
} from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import {
  buildEvalWriteCtx, isFinalStatus, isUnitConfirmed, unitConfirmBinds, opinionAuthorHolds,
  type EvalPerson, type OpinionKind,
} from '@/lib/eval-write-authz';
import { evalExclusionReason, evalExclusionText } from '@/lib/eval-exclusion';
import type { Organization } from '@/types';

const COL = 'individualEvaluations';
const GRADES = ['A', 'B', 'C', 'D', 'E'] as const;
type Grade = typeof GRADES[number];
const OPS = new Set(['opinion', 'withdrawOpinion', 'assign', 'unassign', 'unitConfirm', 'revise', 'selfSubmit']);
const MAX_COMMENT = 10000;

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

/** 평가 문서 한 건의 위치 — data 가 null 이면 아직 문서가 없다(ref 는 새로 만들 자리) */
interface IeSlot { ref: DocumentReference; data: DocumentData | null }

const byDocId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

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

    const meRaw = (await db.collection('users').doc(uid).get()).data();
    if (!meRaw || meRaw.isActive === false) return fail(403, '권한이 없습니다.');

    const body = await req.json().catch(() => ({}));
    const op = typeof body?.op === 'string' ? body.op : '';
    const year = Number(body?.year);
    if (!OPS.has(op)) return fail(400, '잘못된 요청입니다.');
    if (!Number.isInteger(year)) return fail(400, '평가 연도가 필요합니다.');

    const [userSnap, orgSnap, settingsSnap, periodSnap] = await Promise.all([
      db.collection('users').get(),
      db.collection('organizations').get(),
      db.collection('systemSettings').doc('global').get(),
      db.collection('evaluationPeriods').doc(String(year)).get(),
    ]);

    // ── 연도: 화면은 항상 활성 연도로 쓴다. 다른 연도·확정(잠금) 연도에는 기록하지 않는다 ──
    const settings = settingsSnap.data() ?? {};
    const activeYear = typeof settings.activeYear === 'number' ? settings.activeYear : new Date().getFullYear();
    if (year !== activeYear) {
      return fail(409, `평가 연도가 바뀌었습니다(현재 ${activeYear}년). 화면을 새로고침한 뒤 다시 시도해 주세요.`);
    }
    if (Array.isArray(settings.lockedYears) && settings.lockedYears.includes(year)) {
      return fail(409, `${year}년은 확정된 연도입니다. 평가를 변경할 수 없습니다.`);
    }
    // 평가기간 시작 전에는 제출·배정·확정 불가(회수·수정요청은 화면과 같이 허용)
    const startTs = periodSnap.exists ? periodSnap.data()?.startDate : null;
    const startMs = startTs && typeof startTs.toDate === 'function' ? (startTs.toDate() as Date).getTime() : null;
    const beforePeriod = startMs !== null && Date.now() < startMs;

    // ── 사용자·조직 ──
    const toPerson = (id: string, x: DocumentData): EvalPerson => ({
      id,
      role: typeof x.role === 'string' ? x.role : 'MEMBER',
      organizationId: typeof x.organizationId === 'string' && x.organizationId ? x.organizationId : null,
      isActive: !!x.isActive,
      hireDate: typeof x.hireDate === 'string' ? x.hireDate : null,
      isOnLeave: x.isOnLeave === true,
      name: typeof x.name === 'string' ? x.name : '',
    });
    /** 평가 제외 대상(휴직자·하반기 입사자)이면 거절 문구, 아니면 null — 화면과 같은 기준(lib/eval-exclusion.ts) */
    const excludedMessage = (p: EvalPerson): string | null => {
      const reason = evalExclusionReason(p, year);
      return reason ? `평가 제외 대상입니다. (${evalExclusionText(reason, year)})` : null;
    };
    // 표시범위 잠금이 켜져 있으면 화면 명단에서 빠지는 인원은 평가 대상에서도 제외(화면과 동일)
    const hideTagged = settings.viewScopeLocked === true;
    const people = userSnap.docs
      .filter(d => !(hideTagged && d.data().viewTag))
      .map(d => toPerson(d.id, d.data()));
    const personById = new Map(people.map(p => [p.id, p]));
    const actor = toPerson(uid, meRaw);
    const actorName = actor.name || uid;
    const allOrgs = orgSnap.docs.map(d => ({ id: d.id, ...d.data() })) as Organization[];
    const orgById = new Map(allOrgs.map(o => [o.id, o]));
    const ctx = buildEvalWriteCtx(actor, allOrgs, people);
    // 평가 권한은 대상자의 '지금 소속'으로 정한다(ctx). 평가 문서는 사람을 따라간다(2026-12-30 개발자 원칙) —
    //  문서에 적힌 소속(organizationId)이 옛 조직으로 남아 있어도 지금 그 사람을 평가하는 자리의 사람이 이어서 쓴다.
    //  (종전에는 문서에 적힌 소속이 요청자의 조회 범위 밖이면 "평가 문서의 조직이 대상자의 현재 소속과 다릅니다"로 거절해서,
    //   소속을 옮기며 '평가 자료 소속 이전'을 하지 않은 사람은 새 팀장도 옛 팀장도 평가하지 못했다.)

    // 열람 목록(viewableBy) — 본인 + 소속 조직에서 루트까지 각 조직의 책임자·소속 팀장/임원 (lib/firestore.ts computeViewableBy 와 동일 규칙)
    const leadersByOrg = new Map<string, string[]>();
    userSnap.docs.forEach(d => {
      const u = d.data();
      if (u.isActive === false || !u.organizationId) return;
      if (u.role !== 'TEAM_LEAD' && u.role !== 'EXECUTIVE') return;
      leadersByOrg.set(u.organizationId, [...(leadersByOrg.get(u.organizationId) ?? []), d.id]);
    });
    function viewersOf(userId: string, organizationId: string | null | undefined): string[] {
      const viewers = new Set<string>([userId]);
      const seen = new Set<string>();
      let cur: string | null = organizationId ?? null;
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const org = orgById.get(cur);
        if (!org) break;
        if (org.leaderId) viewers.add(org.leaderId);
        (leadersByOrg.get(cur) ?? []).forEach(id => viewers.add(id));
        cur = org.parentId ?? null;
      }
      return Array.from(viewers);
    }

    // ── 평가 문서 조회·기록 도우미(트랜잭션 안에서 사용) ──
    /** 한 사람의 해당 연도 평가 문서. 없으면 새로 만들 자리(userId_연도)를 잡아 동시 생성으로 중복되지 않게 한다 */
    async function findIe(tx: Transaction, userId: string): Promise<IeSlot> {
      const snap = await tx.get(db.collection(COL).where('userId', '==', userId).where('cycleYear', '==', year));
      const docs = [...snap.docs].sort(byDocId);
      if (docs.length > 1) console.warn(`[evaluation/grade] 평가 문서 중복: ${userId} ${year} (${docs.length}건)`);
      if (docs.length > 0) return { ref: docs[0].ref, data: docs[0].data() };
      const ref = db.collection(COL).doc(`${userId}_${year}`);
      const one = await tx.get(ref);
      return { ref, data: one.exists ? (one.data() ?? null) : null };
    }
    /** 해당 연도 평가 문서 전체(사람별 1건) — 평가 단위 집계용 */
    async function loadYear(tx: Transaction): Promise<Map<string, IeSlot>> {
      const snap = await tx.get(db.collection(COL).where('cycleYear', '==', year));
      const map = new Map<string, IeSlot>();
      for (const d of [...snap.docs].sort(byDocId)) {
        const data = d.data();
        if (typeof data.userId === 'string' && !map.has(data.userId)) map.set(data.userId, { ref: d.ref, data });
      }
      return map;
    }
    function writeIe(tx: Transaction, slot: IeSlot, target: EvalPerson, patch: Record<string, unknown>) {
      const now = FieldValue.serverTimestamp();
      if (slot.data) {
        // 문서에 적힌 소속은 대상자의 '지금 소속'으로 맞춘다 — 이 경로는 진행 중인 연도에만 쓰고, 쓰는 사람은 지금 그 사람을 평가하는 자리에 있다.
        //  (소속이 비어 있던 문서 보강 + 옛 조직으로 남아 있던 문서 정리. 대상자의 소속이 비어 있으면 적혀 있던 값을 그대로 둔다)
        const orgId: string | null = target.organizationId || slot.data.organizationId || null;
        const extra: Record<string, unknown> = { updatedAt: now };
        if (orgId && slot.data.organizationId !== orgId) extra.organizationId = orgId;
        if (orgId) extra.viewableBy = viewersOf(target.id, orgId);
        tx.update(slot.ref, { ...patch, ...extra });
      } else {
        tx.set(slot.ref, {
          userId: target.id,
          cycleYear: year,
          status: 'NOT_STARTED',
          organizationId: target.organizationId,
          ...patch,
          viewableBy: viewersOf(target.id, target.organizationId),
          createdAt: now,
          updatedAt: now,
        });
      }
    }
    function audit(tx: Transaction, targetId: string, targetName: string, details: string) {
      tx.set(db.collection('auditLogs').doc(), {
        action: 'EVAL_GRADE_CHANGE',
        actorId: uid,
        actorName,
        targetId,
        targetName,
        details: `${year}년 평가 / ${details}`,
        createdAt: FieldValue.serverTimestamp(),
      });
    }
    /** 평가 대상자가 자기평가·육성면담서를 모두 제출했는가 — 의견·배정의 전제(화면과 동일) */
    async function isReady(userId: string): Promise<boolean> {
      const [se, mf] = await Promise.all([
        db.collection('selfEvaluations').doc(`${userId}_${year}`).get(),
        db.collection('mentoringForms').doc(`${userId}_${year}`).get(),
      ]);
      return se.data()?.status === 'SUBMITTED' && mf.data()?.status === 'SUBMITTED';
    }
    /** 감사 로그 덧말 — 단독 확정 단위에 남아 있던 본부 확정 표식을 확정자가 넘겨받아 고친 경우(lib/eval-write-authz.ts unitConfirmBinds) */
    const carriedNote = (e: DocumentData | null): string =>
      isUnitConfirmed(e) ? ' (본부 확정 표식이 남아 있던 평가 — 단독 확정 단위라 지금의 확정자가 다시 정함)' : '';
    function parseGrade(v: unknown): Grade | null {
      return typeof v === 'string' && (GRADES as readonly string[]).includes(v) ? (v as Grade) : null;
    }
    function parseComment(v: unknown): string | null {
      if (v === undefined || v === null) return '';
      if (typeof v !== 'string' || v.length > MAX_COMMENT) return null;
      return v;
    }
    function done(result: unknown, okBody: Record<string, unknown> = {}) {
      if (isRefusal(result)) return fail(result.refuse[0], result.refuse[1]);
      return NextResponse.json({ ok: true, ...okBody, ...(result && typeof result === 'object' ? result : {}) });
    }

    // ───────────────────────── 본인 자기평가 제출 표시 ─────────────────────────
    if (op === 'selfSubmit') {
      // 자기평가가 실제로 제출 상태일 때만 표시한다
      const se = await db.collection('selfEvaluations').doc(`${uid}_${year}`).get();
      if (se.data()?.status !== 'SUBMITTED') return fail(409, '자기평가가 제출 상태가 아닙니다.');
      if (!actor.organizationId) return fail(409, '소속 조직이 지정되지 않았습니다. HR 담당자에게 문의해 주세요.');
      const result = await db.runTransaction(async tx => {
        const slot = await findIe(tx, uid);
        const st = slot.data?.status;
        // 팀장 의견 이후 단계에서는 상태를 되돌리지 않는다
        if (slot.data && st !== undefined && st !== 'NOT_STARTED' && st !== 'SELF_SUBMITTED') return { changed: false };
        writeIe(tx, slot, actor, { status: 'SELF_SUBMITTED' });
        return { changed: true };
      });
      return done(result);
    }

    // ───────────────────────── 의견 제출·회수 (팀원평가 화면) ─────────────────────────
    if (op === 'opinion' || op === 'withdrawOpinion') {
      const targetId = typeof body.userId === 'string' ? body.userId : '';
      const target = personById.get(targetId);
      const kind: OpinionKind | null = target ? ctx.opinionKindFor(target) : null;
      if (!target || !kind) return fail(403, '이 대상자의 평가 의견을 작성할 권한이 없습니다.');
      if (body.kind !== undefined && body.kind !== kind) {
        return fail(409, '권한 정보가 바뀌었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.');
      }
      const label = kind === 'HQ' ? '본부장' : '팀장';
      // 화면의 '상위 검토 진행됨(수정 불가)' 판정 + 본부 확정 이후 잠금
      //  · 최종 확정 이후: 누구도 불가
      //  · 본부 확정(1차) 이후: 불가 — 의견을 고치거나 회수하면 확정 상태가 조용히 풀리던 문제 차단
      //  · 팀장·차순위 임원: 본부장 2차 의견이 제출된 뒤에는 불가 / 본부장: 최종 확정 전까지 가능
      const lockedReason = (e: DocumentData | null): string | null => {
        if (!e) return null;
        if (isFinalStatus(e.status)) return '이미 최종 확정된 평가입니다.';
        if (isUnitConfirmed(e)) return '상위 확정이 진행되어 의견을 수정·회수할 수 없습니다.';
        if (!ctx.isHqHead && e.status === 'HQ_REVIEWED') return '상위 검토가 진행되어 의견을 수정·회수할 수 없습니다.';
        return null;
      };
      // ── 추천(의견)은 쓴 사람의 것이다 (2026-12-30 개발자 결정) ──
      //  같은 대상자의 같은 칸을 쓸 수 있는 평가자가 둘 이상일 수 있다(차순위 임원과 팀장, 본부가 아닌 상위 조직의 책임자와 그 아래 팀의 팀장 등).
      //  종전에는 자격만 확인해서, 한 사람이 쓴 추천을 다른 자격자가 덮어쓰거나 회수할 수 있었고 의견 글만 바꾸면 기록도 남지 않았다.
      //  · 다른 사람이 써 둔 추천은 그 사람이 지금도 이 대상자의 같은 칸을 쓸 수 있는 동안에는 수정·회수할 수 없다.
      //  · 쓴 사람이 자리를 옮기거나 비활성화·삭제되어 더는 쓸 수 없게 됐으면 지금의 자격자가 이어받는다(감사 로그에 남긴다).
      //  쓴 사람의 자격은 요청자와 같은 판정(lib/eval-write-authz.ts)·같은 자료(이 요청이 읽은 사용자·조직)로 본다.
      //  (표시범위 잠금으로 명단에서 빠진 계정도 평가자로서는 그대로 쓸 수 있으므로, 작성자는 숨김 여부와 무관하게 사용자 문서로 판정한다)
      //  '더는 쓸 수 없다'는 평가 권한이 아예 없다는 뜻이 아니다 — 팀장이 본부장이 되어 같은 대상자의 2차 의견·확정을 맡게 된 경우도
      //  1차 추천 칸은 새 팀장이 이어받는다. 그래서 기록 문구는 '지금 이 추천을 쓸 자격이 없음'이다.
      const gradeField = kind === 'HQ' ? 'hqGrade' : 'leadGrade';
      type OtherAuthor = { blocked: string } | { takeover: string };
      const otherAuthorOf = (e: DocumentData | null): OtherAuthor | null => {
        const raw = kind === 'HQ' ? e?.hqReviewedBy : e?.leadSubmittedBy;
        const authorId = typeof raw === 'string' ? raw : '';
        if (!authorId || authorId === uid) return null;
        const a = userSnap.docs.find(d => d.id === authorId)?.data();
        const name = typeof a?.name === 'string' ? a.name : '';
        const holds = opinionAuthorHolds(a && a.isActive !== false ? toPerson(authorId, a) : null, target, kind, allOrgs, people);
        if (holds) {
          // 거절 문구는 요청자의 화면에 뜬다 — 표시범위 잠금으로 가려진 계정의 이름은 넣지 않는다(화면도 '다른 평가자'로만 보여 준다)
          const shown = name && !(hideTagged && a?.viewTag) ? name : '다른 평가자';
          return { blocked: `${shown}님이 작성한 추천입니다. 작성한 사람만 수정·회수할 수 있습니다.` };
        }
        // 이어받기 — 누구의 추천이었는지는 감사 로그(HR 기록)에 남긴다. 이름을 알 수 없으면(계정 삭제 등) 계정 id 를 남긴다.
        return { takeover: name || `사용자 정보 없는 계정 ${authorId}` };
      };

      if (op === 'opinion') {
        if (beforePeriod) return fail(409, '아직 평가기간이 아닙니다. 제출은 평가기간에만 할 수 있습니다.');
        const grade = parseGrade(body.grade);
        const comment = parseComment(body.comment);
        if (!grade) return fail(400, '등급 의견을 선택해 주세요.');
        if (comment === null) return fail(400, '의견이 너무 깁니다.');
        const excluded = excludedMessage(target);
        if (excluded) return fail(409, excluded);
        if (!(await isReady(targetId))) {
          return fail(409, '평가 대상자가 자기평가와 육성면담서를 모두 제출해야 의견을 제출할 수 있습니다.');
        }
        const result = await db.runTransaction(async tx => {
          const slot = await findIe(tx, targetId);
          const e = slot.data;
          const locked = lockedReason(e);
          if (locked) return refuse(409, locked);
          if (kind === 'HQ' && !e?.leadSubmittedBy) return refuse(409, '팀장 의견 제출이 먼저 필요합니다.');
          const other = otherAuthorOf(e);
          if (other && 'blocked' in other) return refuse(409, other.blocked);
          const now = Timestamp.now();
          const before = e?.[gradeField];
          const beforeComment = kind === 'HQ' ? e?.hqComment : e?.leadComment;
          writeIe(tx, slot, target, kind === 'HQ'
            ? { hqGrade: grade, hqComment: comment, hqReviewedBy: uid, hqReviewedAt: now, status: 'HQ_REVIEWED' }
            : { leadGrade: grade, leadComment: comment, leadSubmittedBy: uid, leadSubmittedAt: now, status: 'LEAD_REVIEWED' });
          // 감사 로그 — 등급이 바뀐 것 · 등급은 그대로 두고 의견 글만 고친 것 · 다른 사람이 쓴 추천을 이어받은 것(의견 글 자체는 남기지 않는다)
          const notes: string[] = [];
          if (before !== grade) notes.push(`${gradeField}: ${before ?? '∅'} → ${grade}`);
          else if ((typeof beforeComment === 'string' ? beforeComment : '') !== comment) notes.push(`${label} 의견 글 수정 (${gradeField}: ${grade} 유지)`);
          if (other) notes.push(`작성자 변경: ${other.takeover} → ${actorName} (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`);
          if (notes.length > 0) audit(tx, target.id, target.name ?? '', notes.join(' · '));
          return {};
        });
        return done(result, { kind });
      }

      // 회수
      const result = await db.runTransaction(async tx => {
        const slot = await findIe(tx, targetId);
        const e = slot.data;
        if (!e) return refuse(409, '회수할 의견이 없습니다.');
        const locked = lockedReason(e);
        if (locked) return refuse(409, locked);
        const other = otherAuthorOf(e);
        if (other && 'blocked' in other) return refuse(409, other.blocked);
        // 다른 사람이 쓴 의견을 이어받아 회수한 경우 — 누구의 의견이었는지 남긴다
        const takeoverNote = other ? ` · 작성자 ${other.takeover}(지금 이 추천을 쓸 자격이 없음)의 의견을 ${actorName} 이(가) 회수` : '';
        const del = FieldValue.delete();
        if (kind === 'HQ') {
          if (!e.hqReviewedBy) return refuse(409, '회수할 의견이 없습니다.');
          writeIe(tx, slot, target, {
            status: e.leadSubmittedBy ? 'LEAD_REVIEWED' : 'SELF_SUBMITTED',
            hqGrade: del, hqComment: del, hqReviewedBy: del, hqReviewedAt: del,
          });
          if (e.hqGrade || other) audit(tx, target.id, target.name ?? '', `${label} 의견 회수 (hqGrade: ${e.hqGrade ?? '∅'} → ∅)${takeoverNote}`);
        } else {
          if (!e.leadSubmittedBy) return refuse(409, '회수할 의견이 없습니다.');
          // 자기평가 제출 상태로 복귀 — 평가 대상자가 자기평가도 회수할 수 있게 한다
          writeIe(tx, slot, target, {
            status: 'SELF_SUBMITTED',
            leadGrade: del, leadComment: del, leadSubmittedBy: del, leadSubmittedAt: del,
          });
          if (e.leadGrade || other) audit(tx, target.id, target.name ?? '', `${label} 의견 회수 (leadGrade: ${e.leadGrade ?? '∅'} → ∅)${takeoverNote}`);
        }
        return {};
      });
      return done(result, { kind });
    }

    // ───────────────────────── 등급 배정 (평가등급확정 화면) ─────────────────────────
    if (op === 'assign') {
      const targetId = typeof body.userId === 'string' ? body.userId : '';
      const target = personById.get(targetId);
      const unitId = target ? ctx.unitOf(target) : null;
      const role = unitId ? ctx.confirmRoleOfUnit(unitId) : null;
      const isTarget = !!target && !!target.isActive && (target.role === 'MEMBER' || target.role === 'TEAM_LEAD');
      // 배정 권한은 평가 단위의 확정자(단독·본부 확정자)만 — 최종 확정자(상위 임원)는 배정하지 않는다
      if (!target || !isTarget || !unitId || !ctx.canConfirm || (role !== 'SOLE' && role !== 'UNIT')) {
        return fail(403, '이 대상자의 등급을 배정할 권한이 없습니다.');
      }
      if (targetId === uid) return fail(403, '본인의 등급은 직접 배정할 수 없습니다.');
      if (beforePeriod) return fail(409, '아직 평가기간이 아닙니다. 등급 배정은 평가기간에만 할 수 있습니다.');
      const grade = parseGrade(body.grade);
      const comment = parseComment(body.comment);
      if (!grade) return fail(400, '등급을 선택해 주세요.');
      if (comment === null) return fail(400, '의견이 너무 깁니다.');
      const excluded = excludedMessage(target);
      if (excluded) return fail(409, excluded);
      if (!(await isReady(targetId))) {
        return fail(409, '평가 대상자가 자기평가와 육성면담서를 모두 제출해야 등급을 배정할 수 있습니다.');
      }
      const result = await db.runTransaction(async tx => {
        const quota = (await tx.get(db.collection('divisionGradeQuotas').doc(`${unitId}_${year}`))).data();
        if (!quota || quota.status !== 'CONFIRMED') {
          return refuse(409, '해당 평가단위의 조직 평가 등급(쿼터)이 확정되지 않았습니다. HR 관리자가 등급 쿼터를 확정한 후 등급을 배정할 수 있습니다.');
        }
        const all = await loadYear(tx);
        let slot = all.get(targetId);
        if (!slot) slot = await findIe(tx, targetId);
        const e = slot.data;
        // 본부 확정 표식은 2단계 단위의 본부 확정자만 묶는다 — 단독 확정 단위에 남아 있는 표식(다른 평가 단위에서 본부 확정을 받고
        //  옮겨 온 사람)은 배정된(확정 전) 등급으로 본다. 풀어 줄 최종 확정자가 없는 단위라서다(unitConfirmBinds).
        if (e && (unitConfirmBinds(e, role) || isFinalStatus(e.status))) {
          return refuse(409, '이미 확정되어 수정할 수 없습니다. (수정요청 또는 HR 쿼터 재조정 필요)');
        }
        // 배분표 잔여 — 다른 등급으로 바꾸거나 새로 배정할 때만 확인(이미 그 등급인 사람은 그대로 저장 가능)
        if ((e?.execGrade ?? null) !== grade) {
          const limit = Number(quota[`quota${grade}`] ?? 0);
          let used = 0;
          for (const { person, exempt } of ctx.membersOfUnit(unitId, year)) {
            // 평가 제외 대상(배정 뒤 휴직 처리된 사람 등)에게 남아 있는 등급은 자리를 차지하지 않는다 — 확정 집계와 같은 기준
            if (exempt || person.id === targetId) continue;
            const other = all.get(person.id)?.data ?? null;
            if (other && other.execGrade === grade) used++;
          }
          if (used >= limit) return refuse(409, `${grade}등급은 배분 인원(${limit}명)이 모두 배정되어 있습니다.`);
        }
        writeIe(tx, slot, target, { execGrade: grade, execComment: comment });
        if ((e?.execGrade ?? undefined) !== grade) {
          audit(tx, target.id, target.name ?? '', `execGrade: ${e?.execGrade ?? '∅'} → ${grade}${carriedNote(e)}`);
        }
        return {};
      });
      return done(result);
    }

    // ───────────────────────── 등급 배정 해제 (평가등급확정 화면) ─────────────────────────
    //  배분 인원이 모두 찬 뒤에는 한 사람의 배정을 풀어 자리를 비워야 두 사람의 등급을 맞바꿀 수 있다(2026-12-24).
    //  등급만 지우고 의견(execComment)은 남긴다 — 다시 배정할 때 그대로 쓸 수 있게.
    if (op === 'unassign') {
      const targetId = typeof body.userId === 'string' ? body.userId : '';
      const target = personById.get(targetId);
      const unitId = target ? ctx.unitOf(target) : null;
      const role = unitId ? ctx.confirmRoleOfUnit(unitId) : null;
      // 해제 권한은 배정 권한과 같다 — 평가 단위의 확정자(단독·본부 확정자)만, 배정 대상(재직 중인 팀원·팀장)에게만.
      //  퇴사(비활성)한 사람의 평가 문서는 확정자에게 내려주지 않으므로(api/evaluation/individual) 읽지 못하는 문서를 고치지도 못하게 한다.
      //  배정 대상이 아닌 사람(퇴사자·임원 역할 계정)에게 남은 등급은 배분 자리를 차지하지 않는다(membersOfUnit — 풀어야 할 일이 없다).
      //  평가 제외 대상(휴직자 등 — 재직 중)에게 남은 등급은 종전대로 푼다.
      const isTarget = !!target && !!target.isActive && (target.role === 'MEMBER' || target.role === 'TEAM_LEAD');
      if (!target || !isTarget || !unitId || !ctx.canConfirm || (role !== 'SOLE' && role !== 'UNIT')) {
        return fail(403, '이 대상자의 등급 배정을 해제할 권한이 없습니다.');
      }
      if (targetId === uid) return fail(403, '본인의 등급은 직접 변경할 수 없습니다.');
      const result = await db.runTransaction(async tx => {
        const slot = await findIe(tx, targetId);
        const e = slot.data;
        if (!e || !e.execGrade) return refuse(409, '배정된 등급이 없습니다. 화면을 새로고침해 주세요.');
        if (unitConfirmBinds(e, role) || isFinalStatus(e.status)) {
          return refuse(409, '이미 확정되어 수정할 수 없습니다. (수정요청 또는 HR 쿼터 재조정 필요)');
        }
        writeIe(tx, slot, target, { execGrade: FieldValue.delete() });
        audit(tx, target.id, target.name ?? '', `execGrade: ${e.execGrade} → ∅ (배정 해제)${carriedNote(e)}`);
        return {};
      });
      return done(result);
    }

    // ───────────────────────── 평가 단위 확정·수정요청 (평가등급확정 화면) ─────────────────────────
    const unitId = typeof body.unitId === 'string' ? body.unitId : '';
    const role = unitId ? ctx.confirmRoleOfUnit(unitId) : null;
    if (!unitId || !ctx.canConfirm || !role) return fail(403, '이 평가 단위를 확정할 권한이 없습니다.');
    const unitName = orgById.get(unitId)?.name ?? '';
    /** 평가 단위의 평가 대상(휴직자·하반기 입사자 제외)과 그 문서 — 문서는 사람을 따라간다(적힌 소속과 무관하게 지금 이 단위 사람의 문서다) */
    const targetsOf = (all: Map<string, IeSlot>) => ctx.membersOfUnit(unitId, year)
      .filter(m => !m.exempt)
      .map(m => {
        const slot = all.get(m.person.id) ?? null;
        return { person: m.person, slot, e: slot ? slot.data : null };
      });

    if (op === 'unitConfirm') {
      if (body.role !== undefined && body.role !== role) {
        return fail(409, '권한 정보가 바뀌었습니다. 화면을 새로고침한 뒤 다시 시도해 주세요.');
      }
      if (beforePeriod) return fail(409, '아직 평가기간이 아닙니다. 확정은 평가기간에만 할 수 있습니다.');
      const result = await db.runTransaction(async tx => {
        const quota = (await tx.get(db.collection('divisionGradeQuotas').doc(`${unitId}_${year}`))).data();
        if (!quota || quota.status !== 'CONFIRMED') return refuse(409, '조직 평가 등급(쿼터)이 확정되지 않았습니다.');
        const targets = targetsOf(await loadYear(tx));
        if (targets.length === 0) return refuse(409, '확정할 평가 대상자가 없습니다.');
        const now = Timestamp.now();

        if (role === 'FINAL') {
          const waiting = targets.filter(t => !isUnitConfirmed(t.e) && !isFinalStatus(t.e?.status));
          if (waiting.length > 0) {
            return refuse(409, `본부 확정 대기 중입니다. (미확정 ${waiting.length}명) 본부 임원의 본부 확정 후 최종 확정할 수 있습니다.`);
          }
          const todo = targets.filter(t => isUnitConfirmed(t.e));
          if (todo.length === 0) return refuse(409, '이미 최종 확정되었습니다.');
          for (const t of todo) {
            writeIe(tx, t.slot!, t.person, {
              status: 'EXEC_CONFIRMED', execConfirmedBy: uid, execConfirmedAt: now, execComment: t.e!.execComment ?? '',
            });
          }
          audit(tx, unitId, unitName, `${unitName} 최종 확정 ${todo.length}명`);
          return { role, count: todo.length, total: targets.length };
        }

        // 단독 확정(SOLE) / 본부 확정(UNIT) — 전원 배정 필요
        const unassigned = targets.filter(t => !t.e?.execGrade);
        if (unassigned.length > 0) {
          return refuse(409, `미배정 ${unassigned.length}명 — 전원에게 등급을 배정해야 확정할 수 있습니다.`);
        }
        // 단독 확정 단위에서는 본부 확정 표식이 남아 있는 사람(다른 평가 단위에서 본부 확정을 받고 옮겨 온 사람)도 함께 최종 확정한다 —
        //  종전에는 그 사람만 조용히 빠져 확정되지 않은 채 남았다. 본부 확정(UNIT)은 종전대로 이미 본부 확정된 사람을 건너뛴다.
        const todo = targets.filter(t => !unitConfirmBinds(t.e, role) && !isFinalStatus(t.e?.status));
        if (todo.length === 0) return refuse(409, '이미 확정되었습니다.');
        // 배분표 초과 확인 — 배정 뒤 배분표가 줄어든 경우 등, 등급별 인원이 배분 인원을 넘으면 확정하지 않는다
        const over: string[] = [];
        for (const g of GRADES) {
          const n = targets.filter(t => t.e?.execGrade === g).length;
          const limit = Number(quota[`quota${g}`] ?? 0);
          if (n > limit) over.push(`${g}등급 ${n}명(배분 ${limit}명)`);
        }
        if (over.length > 0) {
          return refuse(409, `배분표를 넘는 등급이 있습니다 — ${over.join(', ')}. 등급을 조정한 뒤 확정해 주세요.`);
        }
        for (const t of todo) {
          writeIe(tx, t.slot!, t.person, role === 'SOLE'
            ? { status: 'EXEC_CONFIRMED', execConfirmedBy: uid, execConfirmedAt: now, execComment: t.e!.execComment ?? '' }
            : { status: 'HQ_REVIEWED', unitConfirmedBy: uid, unitConfirmedAt: now, execComment: t.e!.execComment ?? '' });
        }
        const carried = todo.filter(t => isUnitConfirmed(t.e)).length;
        audit(tx, unitId, unitName, `${unitName} ${role === 'SOLE' ? '평가완료(최종 확정)' : '본부 확정'} ${todo.length}명`
          + (carried > 0 ? ` (본부 확정 표식이 남아 있던 ${carried}명 포함)` : ''));
        return { role, count: todo.length, total: targets.length };
      });
      return done(result);
    }

    // 수정요청 — 최종 확정자가 본부 확정을 풀어 본부 임원이 다시 배정하게 한다
    if (role !== 'FINAL') return fail(403, '수정요청은 최종 확정자만 할 수 있습니다.');
    const comment = parseComment(body.comment);
    if (comment === null) return fail(400, '의견이 너무 깁니다.');
    const result = await db.runTransaction(async tx => {
      const todo = targetsOf(await loadYear(tx)).filter(t => isUnitConfirmed(t.e));
      if (todo.length === 0) return refuse(409, '본부 확정된 인원이 없어 수정요청할 수 없습니다.');
      const now = Timestamp.now();
      for (const t of todo) {
        writeIe(tx, t.slot!, t.person, {
          status: 'LEAD_REVIEWED',
          unitConfirmedBy: '',   // 본부 확정 표식 해제 — 이후 본부장 의견(HQ_REVIEWED)이 다시 들어와도 '확정'으로 오인되지 않게
          reviseComment: comment.trim(),
          reviseBy: uid,
          reviseAt: now,
        });
      }
      audit(tx, unitId, unitName, `${unitName} 수정요청 ${todo.length}명(본부 확정 해제)`);
      return { count: todo.length };
    });
    return done(result);
  } catch (e) {
    const err = e as { message?: string; stack?: string };
    console.error('[evaluation/grade] failed:', err?.message, err?.stack);
    return fail(500, '서버 오류가 발생했습니다.');
  }
}
