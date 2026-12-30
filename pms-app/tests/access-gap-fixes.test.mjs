/**
 * 2026-12-29 점검에서 찾은 '조건이 생기면 열리는 틈'을 막은 뒤의 확인 시험.
 *
 *   ① 역할만 있고 책임자가 아닌 계정 — 다른 사람이 책임자인 조직에 소속만 된 팀장·임원 역할 계정은 평가 자료를 읽거나 쓰지 못한다.
 *      책임자가 비어 있는 팀·본부에서는 종전의 '책임자 미지정 보정'이 그대로 동작한다. 부문의 비책임 임원(차순위 임원)도 그대로다.
 *   ② 개인평가결과 공개 뒤 — 확정자가 아닌 사람에게는 최종 등급·의견만(수정요청 사유·확정자 정보 없음).
 *   ③ 제출 전 육성면담서 — 평가자에게는 상태만.
 *   ④ 평가 자료 소속 이전 — 그 사람의 현재 소속으로만, 진행 중인 연도만, 감사 로그와 함께.
 *   ⑤ 초대 수락 — 대기 문서의 인사 정보는 옮기고 권한은 옮기지 않는다. 취소된 초대·비활성화된 계정은 거절.
 *   ⑥ 틀린 토큰은 401.
 *   ⑦ 사용자 삭제 — HR 관리자는 본인 소속 조직의 책임자 계정을 삭제할 수 없다(책임자 칸을 비워 평가 권한을 얻는 길).
 *   ⑧ 직접 등록 — 초대 대기 중에 책임자로 지정된 사람은 계정을 연결해도 책임자다(초대 수락도 같다 — ⑤).
 *      옮기기는 확인과 함께 한 번에 하고, 누가 등록했고 어느 조직의 책임자 자리가 옮겨졌는지 감사 로그에 남긴다(초대 수락도 같다).
 *   ①에는 '책임자인 조직이 따로 있는 사람'도 있다 — 소속 조직을 통해서는 권한이 생기지 않고, 본인이 책임자인 조직만 보고 쓴다.
 *   ⑨ 추천(의견)은 쓴 사람의 것 — 같은 칸을 쓸 수 있는 평가자가 둘이어도 다른 사람이 쓴 추천을 덮어쓰거나 회수하지 못한다(2026-12-30).
 *      쓴 사람이 이 대상자의 평가 권한을 잃었으면 지금의 자격자가 이어받고, 의견 글만 고친 것도 감사 로그에 남는다.
 *   ⑩ 근태현황(지각·결근 횟수)은 본인·그 사람을 평가하는 사람·HR·최고관리자만 받는다(2026-12-30).
 *      범위는 자기평가·육성면담서와 같고, 사람이 소속을 옮기면 평가 자료와 함께 근태 문서의 소속 표시도 옮겨진다.
 *   ⑪ 평가 자료의 열람은 '사람의 현재 소속' 기준이고 기록은 사람을 따라간다(2026-12-30 개발자 원칙).
 *      조직을 떠난 사람의 기록(지난 연도 포함)은 새 조직의 책임자가 받고 옛 조직의 책임자는 받지 못한다 — 자기가 쓴 추천·의견·등급도.
 *      문서에 적힌 소속은 판정에 쓰지 않는다. 등급 기록(추천·배정·확정)도 지금 그 사람을 평가하는 자리의 사람이 이어서 한다.
 *      본부 확정(1차)을 받은 뒤 단독 확정 단위로 옮겨 온 사람은 새 확정자가 다시 정하고 함께 최종 확정한다(조용히 빠지지 않는다).
 *   ⑫ 권한 변경 감시 — 소속 변경은 팀원도 HR 마스터에게 알린다(소속을 바꾸는 것이 곧 그 사람의 평가 자료를 여는 일이 됐으므로).
 *      팀원의 소속 변경은 다른 변경 뒤에 두고, 감사 로그는 한 건에 다 담기지 않으면 나눠 남긴다(잘려서 사라지는 변경이 없게).
 *
 * 에뮬레이터 없이 메모리 안의 시험용 Firestore(tests/helpers/fake-admin.mjs)로 서버 경로를 그대로 부른다.
 *   npx vitest run tests/access-gap-fixes.test.mjs
 *
 * 조직: 회사(책임자 ceo) ─ A부문(임원 execA · 차순위 임원 execSub)
 *                          └ A본부(본부장 hqHead) ─ A1팀(팀장 leadA1 · 팀원 a1 a2) · A2팀(팀장 leadA2 · 팀원 a3 · HR 관리자 admin)
 *                        ─ B부문(임원 execB) ─ B1팀(팀장 leadB1[HR 관리자] · 팀원 b1 · HR 마스터 master)
 *                        ─ X팀(부문 없는 독립 팀 = 평가 단위, 팀장 leadX · 팀원 x1)
 * 역할만 있는 계정: rlLead(A1팀 소속 팀장 역할) · rlExec(A1팀 소속 임원 역할) · hqRlLead · hqRlExec(A본부 소속)
 *                  · divRlLead(A부문 소속 팀장 역할) · coExec · coLead(회사 최상위 소속) · xExec(X팀 소속 임원 역할)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('firebase-admin/app', async () => (await import('./helpers/fake-admin.mjs')).appModule);
vi.mock('firebase-admin/firestore', async () => (await import('./helpers/fake-admin.mjs')).firestoreModule);
vi.mock('firebase-admin/auth', async () => (await import('./helpers/fake-admin.mjs')).authModule);
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({}) }));
// 초기 비밀번호 값은 서버 전용 모듈에 있다 — 시험에는 값이 필요 없으므로 대역으로 바꾼다(실제 값을 시험에 싣지 않는다)
vi.mock('../src/lib/initial-password.ts', () => ({ NEW_ACCOUNT_PASSWORD: 'test-only-new', RESET_PASSWORD: 'test-only-reset' }));

import { resetStore, seed, unseed, read, readAll, seedAuthUser, hasAuthUser, authUserOf, setAuthHook, setTxRerun, Timestamp, db as fakeDb } from './helpers/fake-admin.mjs';
import { POST as individualPOST } from '../src/app/api/evaluation/individual/route.ts';
import { POST as orgGradePOST } from '../src/app/api/evaluation/org-grade/route.ts';
import { POST as formsPOST } from '../src/app/api/evaluation/forms/route.ts';
import { POST as gradePOST } from '../src/app/api/evaluation/grade/route.ts';
import { POST as attendancePOST } from '../src/app/api/evaluation/attendance/route.ts';
import { POST as maintenancePOST } from '../src/app/api/admin/eval-maintenance/route.ts';
import { POST as finalizePOST } from '../src/app/api/invite/finalize/route.ts';
import { GET as backupFileGET } from '../src/app/api/admin/backup/file/route.ts';
import { POST as backupRestorePOST } from '../src/app/api/admin/backup/restore/route.ts';
import { POST as revokePOST } from '../src/app/api/auth/revoke-sessions/route.ts';
import { POST as deleteUserPOST } from '../src/app/api/admin/delete-user/route.ts';
import { POST as linkAuthPOST } from '../src/app/api/admin/link-auth/route.ts';
import { getEffectiveEvalRole } from '../src/lib/approval-filters.ts';
import { computeEvalReadScopeOrgIds, evalOwnerOrgId, evalRecordOrgId, isPlainDocId } from '../src/lib/eval-authz.ts';
import { buildEvalWriteCtx, opinionAuthorHolds, unitConfirmBinds } from '../src/lib/eval-write-authz.ts';
import { buildPrivilegeSnapshot, diffPrivilegeSnapshots, scanPrivilegeChanges, chunkPrivilegeDetails } from '../src/lib/privilege-watch.ts';
import { buildEvalLines } from '../src/lib/eval-line.ts';

const YEAR = 2027;

const ORG = {
  co: { name: '회사', type: 'COMPANY', parentId: null, leaderId: 'ceo' },
  divA: { name: 'A부문', type: 'DIVISION', parentId: 'co', leaderId: 'execA' },
  hqA: { name: 'A본부', type: 'HEADQUARTERS', parentId: 'divA', leaderId: 'hqHead' },
  teamA1: { name: 'A1팀', type: 'TEAM', parentId: 'hqA', leaderId: 'leadA1' },
  teamA2: { name: 'A2팀', type: 'TEAM', parentId: 'hqA', leaderId: 'leadA2' },
  divB: { name: 'B부문', type: 'DIVISION', parentId: 'co', leaderId: 'execB' },
  teamB1: { name: 'B1팀', type: 'TEAM', parentId: 'divB', leaderId: 'leadB1' },
  teamX: { name: 'X팀', type: 'TEAM', parentId: 'co', leaderId: 'leadX' },
};
const USER = {
  ceo: { role: 'CEO', organizationId: 'co' },
  viewer: { role: 'CEO', organizationId: 'co', isCeoViewer: true },
  master: { role: 'MEMBER', organizationId: 'teamB1', isHrAdmin: true, isHrMaster: true },
  admin: { role: 'MEMBER', organizationId: 'teamA2', isHrAdmin: true },
  execA: { role: 'EXECUTIVE', organizationId: 'divA' },
  execSub: { role: 'EXECUTIVE', organizationId: 'divA' },
  hqHead: { role: 'TEAM_LEAD', organizationId: 'hqA' },
  leadA1: { role: 'TEAM_LEAD', organizationId: 'teamA1' },
  leadA2: { role: 'TEAM_LEAD', organizationId: 'teamA2' },
  a1: { role: 'MEMBER', organizationId: 'teamA1' },
  a2: { role: 'MEMBER', organizationId: 'teamA1' },
  a3: { role: 'MEMBER', organizationId: 'teamA2' },
  execB: { role: 'EXECUTIVE', organizationId: 'divB' },
  leadB1: { role: 'TEAM_LEAD', organizationId: 'teamB1', isHrAdmin: true },
  b1: { role: 'MEMBER', organizationId: 'teamB1' },
  leadX: { role: 'TEAM_LEAD', organizationId: 'teamX' },
  x1: { role: 'MEMBER', organizationId: 'teamX' },
  // ── 역할만 있고 어느 조직의 책임자도 아닌 계정 ──
  rlLead: { role: 'TEAM_LEAD', organizationId: 'teamA1' },
  rlExec: { role: 'EXECUTIVE', organizationId: 'teamA1' },
  hqRlLead: { role: 'TEAM_LEAD', organizationId: 'hqA' },
  hqRlExec: { role: 'EXECUTIVE', organizationId: 'hqA' },
  divRlLead: { role: 'TEAM_LEAD', organizationId: 'divA' },
  coExec: { role: 'EXECUTIVE', organizationId: 'co' },
  coLead: { role: 'TEAM_LEAD', organizationId: 'co' },
  xExec: { role: 'EXECUTIVE', organizationId: 'teamX' },
};
const ROLE_ONLY = ['rlLead', 'rlExec', 'hqRlLead', 'hqRlExec', 'divRlLead', 'coExec', 'coLead', 'xExec'];

/** 사람별 표식 — 1차 추천 의견 · 본부장 2차 의견 · 임원 의견 · 수정요청 사유 */
const L = uid => `LEADC-${uid}-`;
const H = uid => `HQC-${uid}-`;
const X = uid => `EXECC-${uid}-`;
const R = uid => `REVISE-${uid}-`;

/** 평가 대상자(팀원·팀장 역할) 전원에게 최종 확정된 개인평가 문서를 둔다 — 수정요청 사유가 남아 있는 문서 */
const SUBJECTS = Object.keys(USER).filter(u => USER[u].role === 'MEMBER' || USER[u].role === 'TEAM_LEAD');
const evalDoc = uid => ({
  userId: uid, organizationId: USER[uid].organizationId, cycleYear: YEAR,
  leadGrade: 'B', leadComment: L(uid), leadSubmittedBy: 'someLead',
  hqGrade: 'A', hqComment: H(uid), hqReviewedBy: 'hqHead',
  execGrade: 'S', execComment: X(uid), execConfirmedBy: 'execA', execConfirmedAt: Timestamp.now(),
  unitConfirmedBy: 'execA', unitConfirmedAt: Timestamp.now(),
  reviseComment: R(uid), reviseBy: 'execA', reviseAt: Timestamp.now(),
  status: 'EXEC_CONFIRMED',
});
const FORM_OWNERS = ['a1', 'a3', 'b1', 'x1', 'leadA1'];

/**
 * @param leaderless  책임자를 비울 조직 id 목록
 * @param published   개인평가결과 공개 여부
 */
function seedAll({ leaderless = [], published = false, users = {}, locked = [] } = {}) {
  resetStore();
  seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: locked });
  Object.entries(ORG).forEach(([id, o]) => seed('organizations', id, leaderless.includes(id) ? { ...o, leaderId: null } : o));
  Object.entries({ ...USER, ...users }).forEach(([id, u]) => seed('users', id, { isActive: true, name: `이름-${id}`, ...u }));
  SUBJECTS.forEach(uid => seed('individualEvaluations', `ev_${uid}`, evalDoc(uid)));
  seed('evaluationPeriods', String(YEAR), { year: YEAR, isPublished: published });
  for (const unit of ['divA', 'divB', 'teamX']) {
    seed('divisionGradeQuotas', `${unit}_${YEAR}`, { organizationId: unit, cycleYear: YEAR, orgGrade: 'B', totalMembers: 5, quotaA: 1, quotaB: 3, quotaC: 1, quotaD: 0, quotaE: 0, status: 'CONFIRMED' });
  }
  for (const uid of FORM_OWNERS) {
    const base = { userId: uid, organizationId: USER[uid].organizationId, cycleYear: YEAR, status: 'SUBMITTED' };
    seed('selfEvaluations', `${uid}_${YEAR}`, { ...base, goalEvals: [{ comment: `SELF-${uid}-` }] });
    seed('mentoringForms', `${uid}_${YEAR}`, { ...base, selfOpinion: `MENT-${uid}-` });
    seed('yearEndEvals', `${uid}_${YEAR}`, { ...base, taskSummaries: [{ summary: `YEE-${uid}-` }] });
  }
}

const mkReq = (uid, body) => ({
  headers: { get: k => (k.toLowerCase() === 'authorization' && uid ? `Bearer ${uid}` : null) },
  json: async () => body,
  url: 'http://localhost/api/x',
});
const call = async (handler, uid, body) => {
  const res = await handler(mkReq(uid, body));
  return { status: res.status, body: await res.json() };
};
const ind = (uid, body) => call(individualPOST, uid, { year: YEAR, ...body });
const indAll = async uid => (await ind(uid, { mode: 'all' })).body.evals ?? [];
const indOf = async (uid, target) => (await ind(uid, { mode: 'single', userId: target })).body.evals ?? [];
const indOrg = async (uid, orgId) => (await ind(uid, { mode: 'org', orgId })).body.evals ?? [];
const forms = async (uid, collection, userIds) =>
  (await call(formsPOST, uid, { collection, mode: 'byUsers', userIds, year: YEAR })).body.docs ?? [];
const quotas = async uid => ((await call(orgGradePOST, uid, { year: YEAR, kind: 'quotas' })).body.quotas ?? []).map(q => q.organizationId).sort();
const grade = (uid, body) => call(gradePOST, uid, { year: YEAR, ...body });
const who = list => list.map(e => e.userId).sort();
const others = (uid, list) => who(list).filter(u => u !== uid);
const text = v => JSON.stringify(v);
/** 조직과 그 아래 조직에 소속된 평가 대상자 */
function subjectsUnder(rootId) {
  const ids = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, o] of Object.entries(ORG)) if (!ids.has(id) && o.parentId && ids.has(o.parentId)) { ids.add(id); grew = true; }
  }
  return SUBJECTS.filter(u => ids.has(USER[u].organizationId)).sort();
}
const orgList = (leaderless = []) => Object.entries(ORG).map(([id, o]) => ({ id, ...o, leaderId: leaderless.includes(id) ? null : o.leaderId }));
const personList = () => Object.entries(USER).map(([id, u]) => ({ id, role: u.role, organizationId: u.organizationId, isActive: true, hireDate: null, isOnLeave: false, name: id }));
const effOf = (uid, leaderless = []) => getEffectiveEvalRole(uid, USER[uid].role, USER[uid].organizationId, orgList(leaderless));
const scopeOf = (uid, leaderless = []) => computeEvalReadScopeOrgIds(uid, USER[uid].role, USER[uid].organizationId, orgList(leaderless)).sort();
const ctxOf = (uid, leaderless = []) => buildEvalWriteCtx(personList().find(p => p.id === uid), orgList(leaderless), personList());

// ───────────────────────────────────────────────────────────────────────────────
describe('① 역할만 있고 책임자가 아닌 계정 — 다른 사람이 책임자인 조직', () => {
  beforeEach(() => seedAll());

  it('유효 평가 권한은 팀원과 같다(MEMBER) · 읽기 범위가 없다', () => {
    for (const uid of ROLE_ONLY) {
      expect([uid, effOf(uid)]).toEqual([uid, 'MEMBER']);
      expect([uid, scopeOf(uid)]).toEqual([uid, []]);
    }
  });

  it('개인평가 — 남의 문서를 하나도 받지 못한다(전체·한 사람·한 조직 어느 방식으로 불러도)', async () => {
    for (const uid of ROLE_ONLY) {
      expect([uid, others(uid, await indAll(uid))]).toEqual([uid, []]);
      for (const target of ['a1', 'a3', 'b1', 'x1', 'leadA1', 'hqHead']) expect([uid, target, await indOf(uid, target)]).toEqual([uid, target, []]);
      for (const orgId of Object.keys(ORG)) expect([uid, orgId, others(uid, await indOrg(uid, orgId))]).toEqual([uid, orgId, []]);
    }
  });

  it('본인 문서는 팀원과 똑같이 가려서 받는다(공개 전에는 등급·의견 없음)', async () => {
    for (const uid of ROLE_ONLY.filter(u => USER[u].role === 'TEAM_LEAD')) {
      const mine = await indAll(uid);
      expect(who(mine)).toEqual([uid]);
      for (const mark of [L(uid), H(uid), X(uid), R(uid)]) expect(text(mine)).not.toContain(mark);
    }
  });

  it('자기평가 · 육성면담서 · 연말평가도 받지 못한다', async () => {
    for (const uid of ROLE_ONLY) {
      for (const collection of ['selfEvaluations', 'mentoringForms', 'yearEndEvals']) {
        expect([uid, collection, await forms(uid, collection, FORM_OWNERS)]).toEqual([uid, collection, []]);
        for (const t of FORM_OWNERS) {
          const r = await call(formsPOST, uid, { collection, mode: 'single', userId: t, year: YEAR });
          expect([uid, collection, t, r.body.docs]).toEqual([uid, collection, t, []]);
        }
      }
    }
  });

  it('배분표를 받지 못한다(평가 작성자가 아니다)', async () => {
    for (const uid of ROLE_ONLY) expect([uid, await quotas(uid)]).toEqual([uid, []]);
    // 책임자들은 종전대로 자기 평가 단위의 배분표를 받는다
    for (const uid of ['leadA1', 'leadA2', 'hqHead', 'execA', 'execSub']) expect([uid, await quotas(uid)]).toEqual([uid, ['divA']]);
    expect(await quotas('leadB1')).toEqual(['divB']);
    expect(await quotas('leadX')).toEqual(['teamX']);
  });

  it('등급 추천 · 배정 · 확정을 쓰지 못한다(문서는 그대로)', async () => {
    const before = text(readAll('individualEvaluations'));
    for (const uid of ROLE_ONLY) {
      for (const target of ['a1', 'a3', 'x1', 'leadA1']) {
        expect([uid, target, (await grade(uid, { op: 'opinion', userId: target, grade: 'B', comment: '의견' })).status]).toEqual([uid, target, 403]);
        expect([uid, target, (await grade(uid, { op: 'withdrawOpinion', userId: target })).status]).toEqual([uid, target, 403]);
        expect([uid, target, (await grade(uid, { op: 'assign', userId: target, grade: 'A', comment: '배정' })).status]).toEqual([uid, target, 403]);
        expect([uid, target, (await grade(uid, { op: 'unassign', userId: target })).status]).toEqual([uid, target, 403]);
      }
      for (const unitId of ['divA', 'divB', 'teamX']) {
        expect([uid, unitId, (await grade(uid, { op: 'unitConfirm', unitId })).status]).toEqual([uid, unitId, 403]);
        expect([uid, unitId, (await grade(uid, { op: 'revise', unitId, comment: '사유' })).status]).toEqual([uid, unitId, 403]);
      }
    }
    expect(text(readAll('individualEvaluations'))).toBe(before);
    expect(readAll('auditLogs')).toEqual([]);
  });

  it('쓰기 권한 판정 — 의견 작성자도 확정자도 아니다', () => {
    for (const uid of ROLE_ONLY) {
      const ctx = ctxOf(uid);
      expect([uid, ctx.canWriteOpinions, ctx.canConfirm]).toEqual([uid, false, false]);
      for (const unitId of ['divA', 'divB', 'teamX']) expect([uid, unitId, ctx.confirmRoleOfUnit(unitId)]).toEqual([uid, unitId, null]);
      for (const p of personList()) expect([uid, p.id, ctx.opinionKindFor(p)]).toEqual([uid, p.id, null]);
    }
  });

  it('평가 라인 조회에 의견 작성자로 나오지 않는다', () => {
    const users = Object.entries(USER).map(([id, u]) => ({ id, name: id, isActive: true, ...u }));
    const lines = buildEvalLines(users, orgList());
    const s = text(lines);
    for (const uid of ROLE_ONLY) expect([uid, s.includes(`"userId":"${uid}","name":"${uid}","stage"`)]).toEqual([uid, false]);
    // 실제 팀장은 그대로 1차 의견 작성자로 나온다
    expect(s).toContain('"userId":"leadA1","name":"leadA1","stage":"1차 의견(팀장)"');
    // HR 이 알아볼 수 있게 점검 목록에 한 줄씩 나온다(책임자·차순위 임원은 나오지 않는다)
    const flagged = lines.issues.filter(i => i.text.includes('평가 권한이 없습니다')).map(i => i.text.split('(')[0]).sort();
    expect(flagged).toEqual([...ROLE_ONLY].sort());
    expect(lines.issues.filter(i => i.text.includes('평가 권한이 없습니다')).every(i => i.level === 'warn')).toBe(true);
  });

  it('책임자·차순위 임원의 범위는 그대로다', async () => {
    expect(effOf('leadA1')).toBe('TEAM_LEAD');
    expect(effOf('hqHead')).toBe('HQ_HEAD');
    expect(effOf('execA')).toBe('EXEC_TOP');
    expect(effOf('execSub')).toBe('EXEC_SUB');   // 부문의 비책임 임원 = 설계된 차순위 임원(책임자 유무와 무관)
    expect(effOf('leadX')).toBe('TEAM_LEAD');
    expect(others('leadA1', await indAll('leadA1'))).toEqual(subjectsUnder('teamA1').filter(u => u !== 'leadA1'));
    expect(others('hqHead', await indAll('hqHead'))).toEqual(subjectsUnder('hqA').filter(u => u !== 'hqHead'));
    expect(who(await indAll('execA'))).toEqual(subjectsUnder('divA'));
    expect(who(await indAll('execSub'))).toEqual(subjectsUnder('divA'));
    expect(others('leadX', await indAll('leadX'))).toEqual(['x1']);
    // 차순위 임원은 확정자가 아니라서 2차 의견·임원 칸은 받지 못한다(공개 전)
    const sub = text(await indAll('execSub'));
    expect(sub).toContain(L('a1'));
    expect(sub).not.toContain(H('a1'));
    expect(sub).not.toContain(X('a1'));
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('① 책임자 미지정 보정 — 책임자가 비어 있는 팀·본부에서는 종전대로', () => {
  it('책임자가 비어 있는 팀의 팀장 역할 계정은 그 팀의 1차 의견 작성자다', async () => {
    seedAll({ leaderless: ['teamA1'] });
    expect(effOf('rlLead', ['teamA1'])).toBe('TEAM_LEAD');
    expect(scopeOf('rlLead', ['teamA1'])).toEqual(['teamA1']);
    const list = await indAll('rlLead');
    expect(others('rlLead', list)).toEqual(subjectsUnder('teamA1').filter(u => u !== 'rlLead'));
    // 팀장이 보는 칸까지만 — 2차 의견·임원 칸은 없다
    expect(text(list)).toContain(L('a1'));
    expect(text(list)).not.toContain(H('a1'));
    expect(text(list)).not.toContain(X('a1'));
    expect(who(await forms('rlLead', 'selfEvaluations', FORM_OWNERS))).toEqual(['a1', 'leadA1']);
    expect(await quotas('rlLead')).toEqual(['divA']);
    const ctx = ctxOf('rlLead', ['teamA1']);
    expect(ctx.canWriteOpinions).toBe(true);
    expect(ctx.opinionKindFor(personList().find(p => p.id === 'a1'))).toBe('LEAD');
    expect(ctx.opinionKindFor(personList().find(p => p.id === 'a3'))).toBeNull();   // 다른 팀
  });

  it('그 팀에서는 등급 추천 제출도 된다', async () => {
    seedAll({ leaderless: ['teamA1'] });
    seed('individualEvaluations', 'ev_a1', { userId: 'a1', organizationId: 'teamA1', cycleYear: YEAR, status: 'SELF_SUBMITTED' });
    const r = await grade('rlLead', { op: 'opinion', userId: 'a1', grade: 'C', comment: '추천 의견' });
    expect(r.status).toBe(200);
    expect(read('individualEvaluations', 'ev_a1')).toMatchObject({ leadGrade: 'C', leadComment: '추천 의견', leadSubmittedBy: 'rlLead', status: 'LEAD_REVIEWED' });
    // 다른 팀 사람에게는 여전히 안 된다
    expect((await grade('rlLead', { op: 'opinion', userId: 'a3', grade: 'C', comment: 'x' })).status).toBe(403);
  });

  it('책임자가 비어 있는 본부의 임원·팀장 역할 계정은 본부장처럼 본부 산하를 본다', async () => {
    seedAll({ leaderless: ['hqA'] });
    expect(effOf('hqRlExec', ['hqA'])).toBe('HQ_HEAD');
    expect(effOf('hqRlLead', ['hqA'])).toBe('TEAM_LEAD');
    for (const uid of ['hqRlExec', 'hqRlLead']) {
      const list = await indAll(uid);
      expect([uid, others(uid, list)]).toEqual([uid, subjectsUnder('hqA').filter(u => u !== uid)]);
      expect(text(list)).toContain(H('a1'));        // 본부장 2차 의견까지
      expect(text(list)).not.toContain(X('a1'));    // 임원 칸은 없다(공개 전)
      expect(ctxOf(uid, ['hqA']).isHqHead).toBe(true);
    }
  });

  it('책임자가 비어 있는 독립 팀(평가 단위)의 임원 역할 계정은 그 단위의 확정자다', async () => {
    seedAll({ leaderless: ['teamX'] });
    expect(effOf('xExec', ['teamX'])).toBe('EXEC_TOP');
    expect(ctxOf('xExec', ['teamX']).confirmRoleOfUnit('teamX')).toBe('SOLE');
    const list = await indAll('xExec');
    expect(others('xExec', list)).toEqual(['leadX', 'x1']);
    expect(text(list)).toContain(X('x1'));   // 확정자는 공개 전에도 전부 본다
    // 책임자가 있으면 소속만으로는 확정자가 아니다
    expect(ctxOf('xExec').confirmRoleOfUnit('teamX')).toBeNull();
  });

  it('책임자가 비어 있는 팀의 임원 역할 계정 — 그 팀이 평가 단위가 아니면 맡을 일이 없으므로 팀원과 같다(읽기만 남지 않는다)', async () => {
    // 부문(책임자 있음) 안의 팀 · 부문의 책임자까지 비어 있는 경우 모두: 1차 추천은 팀장의 일, 확정은 부문 책임자의 일이다
    for (const leaderless of [['teamA1'], ['teamA1', 'divA']]) {
      seedAll({ leaderless });
      const ctx = ctxOf('rlExec', leaderless);
      expect([leaderless, effOf('rlExec', leaderless)]).toEqual([leaderless, 'MEMBER']);
      expect([leaderless, scopeOf('rlExec', leaderless)]).toEqual([leaderless, []]);
      expect([leaderless, ctx.canWriteOpinions, ctx.confirmRoleOfUnit('divA'), ctx.confirmRoleOfUnit('teamA1')]).toEqual([leaderless, false, null, null]);
      // 남의 평가 자료 · 자기평가 · 육성면담서 · 배분표를 받지 못한다
      expect([leaderless, others('rlExec', await indAll('rlExec'))]).toEqual([leaderless, []]);
      expect([leaderless, others('rlExec', await indOrg('rlExec', 'teamA1'))]).toEqual([leaderless, []]);
      for (const c of ['selfEvaluations', 'mentoringForms', 'yearEndEvals']) expect([leaderless, c, await forms('rlExec', c, FORM_OWNERS)]).toEqual([leaderless, c, []]);
      expect([leaderless, await quotas('rlExec')]).toEqual([leaderless, []]);
      // 등급 추천 · 배정 · 확정도 하지 못한다
      seed('individualEvaluations', 'ev_a3', { userId: 'a3', organizationId: 'teamA2', cycleYear: YEAR, status: 'SELF_SUBMITTED' });
      seed('individualEvaluations', 'ev_a1', { userId: 'a1', organizationId: 'teamA1', cycleYear: YEAR, status: 'SELF_SUBMITTED' });
      for (const target of ['a1', 'a3']) {
        expect([target, (await grade('rlExec', { op: 'opinion', userId: target, grade: 'A', comment: '추천' })).status]).toEqual([target, 403]);
        expect([target, (await grade('rlExec', { op: 'assign', userId: target, grade: 'A', comment: '배정' })).status]).toEqual([target, 403]);
      }
      expect((await grade('rlExec', { op: 'unitConfirm', unitId: 'divA' })).status).toBe(403);
      expect([read('individualEvaluations', 'ev_a1').leadGrade, read('individualEvaluations', 'ev_a3').execGrade]).toEqual([undefined, undefined]);
      // 같은 팀의 팀장 역할 계정은 종전대로 1차 추천 작성자다(맡을 일이 있는 보정)
      expect([leaderless, effOf('rlLead', leaderless)]).toEqual([leaderless, 'TEAM_LEAD']);
    }
    // 평가 라인 조회의 조직 점검에 '역할만 있는 계정'으로 경고된다(같은 팀의 팀장 역할 계정은 경고 대상이 아니다)
    const users = Object.entries(USER).map(([id, u]) => ({ id, name: id, isActive: true, ...u }));
    const flagged = buildEvalLines(users, orgList(['teamA1'])).issues.filter(i => i.text.includes('평가 권한이 없습니다')).map(i => i.text.split('(')[0]);
    expect(flagged).toContain('rlExec');
    expect(flagged).not.toContain('rlLead');
  });

  it('회사 최상위 조직·부문은 책임자가 비어 있어도 보정하지 않는다(범위가 전사·부문 전체라서)', async () => {
    seedAll({ leaderless: ['co', 'divA'] });
    for (const uid of ['coExec', 'coLead', 'divRlLead']) {
      expect([uid, effOf(uid, ['co', 'divA'])]).toEqual([uid, 'MEMBER']);
      expect([uid, scopeOf(uid, ['co', 'divA'])]).toEqual([uid, []]);
      expect([uid, others(uid, await indAll(uid))]).toEqual([uid, []]);
      expect([uid, await quotas(uid)]).toEqual([uid, []]);
    }
    // 부문의 비책임 임원은 설계된 차순위 임원이라 그대로다
    expect(effOf('execSub', ['co', 'divA'])).toBe('EXEC_SUB');
    expect(who(await indAll('execSub'))).toEqual(subjectsUnder('divA'));
  });

  it('본인이 책임자인 최상위 조직은 종전대로다(임원 역할 → 최상위 임원)', () => {
    const orgs = orgList().map(o => (o.id === 'co' ? { ...o, leaderId: 'coExec' } : o));
    expect(getEffectiveEvalRole('coExec', 'EXECUTIVE', 'co', orgs)).toBe('EXEC_TOP');
    expect(getEffectiveEvalRole('coLead', 'TEAM_LEAD', 'co', orgs)).toBe('MEMBER');   // 같은 조직에 소속만 된 팀장 역할
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('① 책임자인 조직이 따로 있는 사람 — 소속 조직을 통해서는 권한이 생기지 않는다', () => {
  // 시험마다 조직·사람을 바꾸므로 저장된 자료에서 바로 판정한다
  const orgsNow = () => readAll('organizations');
  const peopleNow = () => readAll('users').map(u => ({ id: u.id, role: u.role, organizationId: u.organizationId, isActive: u.isActive !== false, hireDate: null, isOnLeave: false, name: u.id }));
  const person = uid => peopleNow().find(p => p.id === uid);
  const effNow = uid => { const u = person(uid); return getEffectiveEvalRole(uid, u.role, u.organizationId, orgsNow()); };
  const scopeNow = uid => { const u = person(uid); return computeEvalReadScopeOrgIds(uid, u.role, u.organizationId, orgsNow()).sort(); };
  const ctxNow = uid => buildEvalWriteCtx(person(uid), orgsNow(), peopleNow());
  const kindNow = (uid, target) => ctxNow(uid).opinionKindFor(person(target));
  const setLeader = (orgId, leaderId) => seed('organizations', orgId, { ...ORG[orgId], leaderId });
  /** 표식이 든 개인평가 문서(고정 자료에 없는 사람용) */
  const docFor = (uid, orgId) => ({ ...evalDoc('a1'), userId: uid, organizationId: orgId, leadComment: L(uid), hqComment: H(uid), execComment: X(uid), reviseComment: R(uid) });

  it('다른 팀의 책임자이면서 다른 사람이 책임자인 팀에 소속된 사람 — 본인이 책임자인 팀만 보고 쓴다', async () => {
    // 소속은 A2팀(책임자 leadA2), 책임자로 지정된 곳은 B1팀. 계정 역할이 무엇이든 판정은 지정을 따른다
    for (const role of ['TEAM_LEAD', 'EXECUTIVE', 'MEMBER']) {
      seedAll({ users: { dual: { role, organizationId: 'teamA2' } } });
      setLeader('teamB1', 'dual');
      expect([role, effNow('dual')]).toEqual([role, 'TEAM_LEAD']);
      expect([role, scopeNow('dual')]).toEqual([role, ['teamB1']]);
      // 개인평가 — B1팀 사람만. 소속 팀(A2팀)과 그 위 본부·부문 사람은 받지 못한다
      expect([role, others('dual', await indAll('dual'))]).toEqual([role, subjectsUnder('teamB1')]);
      expect([role, others('dual', await indOrg('dual', 'teamA2'))]).toEqual([role, []]);
      for (const t of ['a3', 'admin', 'leadA2', 'a1', 'hqHead']) expect([role, t, await indOf('dual', t)]).toEqual([role, t, []]);
      // 자기평가 · 육성면담서 · 연말평가도 B1팀 사람 것만
      for (const c of ['selfEvaluations', 'mentoringForms', 'yearEndEvals']) expect([role, c, who(await forms('dual', c, FORM_OWNERS))]).toEqual([role, c, ['b1']]);
      // 1차 추천은 B1팀 팀원에게만 — 소속 팀 사람에게는 쓰지 못한다
      expect([role, kindNow('dual', 'b1'), kindNow('dual', 'a3'), kindNow('dual', 'admin'), kindNow('dual', 'a1')]).toEqual([role, 'LEAD', null, null, null]);
      expect([role, ctxNow('dual').isHqHead, ctxNow('dual').canConfirm]).toEqual([role, false, false]);
      expect([role, (await grade('dual', { op: 'opinion', userId: 'a3', grade: 'B', comment: '추천' })).status]).toEqual([role, 403]);
      expect([role, (await grade('dual', { op: 'assign', userId: 'a3', grade: 'B', comment: '배정' })).status]).toEqual([role, 403]);
    }
  });

  it('다른 사람이 책임자인 본부에 소속된 팀 책임자 — 본부장 범위는 생기지 않는다(본인 팀만 · 2차 의견 칸 없음)', async () => {
    for (const role of ['TEAM_LEAD', 'EXECUTIVE']) {
      seedAll({ users: { hqHoused: { role, organizationId: 'hqA' } } });
      setLeader('teamA2', 'hqHoused');
      expect([role, effNow('hqHoused')]).toEqual([role, 'TEAM_LEAD']);
      expect([role, scopeNow('hqHoused')]).toEqual([role, ['teamA2']]);
      const list = await indAll('hqHoused');
      expect([role, others('hqHoused', list)]).toEqual([role, subjectsUnder('teamA2')]);
      expect(text(list)).toContain(L('a3'));
      expect(text(list)).not.toContain(H('a3'));        // 본부장 2차 의견은 본부장(hqHead)과 확정자만 본다
      expect(text(list)).not.toContain(X('a3'));
      expect([role, others('hqHoused', await indOrg('hqHoused', 'teamA1'))]).toEqual([role, []]);
      expect([role, others('hqHoused', await indOrg('hqHoused', 'hqA'))]).toEqual([role, []]);
      const ctx = ctxNow('hqHoused');
      expect([role, ctx.isHqHead, ctx.canConfirm]).toEqual([role, false, false]);
      // 본인 팀 팀원에게 1차 추천만 — 본부의 다른 팀 사람·팀장에게 2차 의견을 쓰지 못한다
      expect([role, kindNow('hqHoused', 'a3'), kindNow('hqHoused', 'a1'), kindNow('hqHoused', 'leadA1'), kindNow('hqHoused', 'leadA2')]).toEqual([role, 'LEAD', null, null, null]);
      expect([role, (await grade('hqHoused', { op: 'opinion', userId: 'a1', grade: 'B', comment: '2차 의견' })).status]).toEqual([role, 403]);
    }
    // 실제 본부장은 그대로 본부 산하 전체와 2차 의견 칸을 본다
    seedAll();
    expect(text(await indAll('hqHead'))).toContain(H('a3'));
  });

  it('회사 최상위 조직에 소속된 채 부문의 책임자인 임원 — 본인 부문만 본다(소속 조직 아래 전체가 아니다)', async () => {
    seedAll({ users: { execCo: { role: 'EXECUTIVE', organizationId: 'co' } } });
    setLeader('divB', 'execCo');
    expect(effNow('execCo')).toBe('EXEC_TOP');
    expect(scopeNow('execCo')).toEqual(['divB', 'teamB1']);
    const list = await indAll('execCo');
    expect(who(list)).toEqual(subjectsUnder('divB'));
    expect(text(list)).toContain(X('b1'));                         // 본인 부문의 확정자 — 전부 본다
    expect(await quotas('execCo')).toEqual(['divB']);              // 배분표도 본인 부문 것만
    const ctx = ctxNow('execCo');
    expect(['divA', 'divB', 'teamX'].map(u => ctx.confirmRoleOfUnit(u))).toEqual([null, 'SOLE', null]);
    for (const t of ['a1', 'x1', 'hqHead']) expect([t, await indOf('execCo', t)]).toEqual([t, []]);
    expect((await grade('execCo', { op: 'unitConfirm', unitId: 'divA' })).status).toBe(403);
    expect((await grade('execCo', { op: 'assign', userId: 'a1', grade: 'A', comment: '배정' })).status).toBe(403);
  });

  it('등급 확정 보정은 본인 소속 조직이 곧 평가 단위이고 그 책임자가 비어 있을 때만 — 다른 조직의 책임자라도 같다', async () => {
    // T본부(부문 없는 본부 — 평가 단위 아님)의 책임자 topHq(팀장 역할). 그 아래 T팀은 독립 팀 = 평가 단위(책임자 leadT · 팀원 t1)
    const seedT = ({ leaderT = 'leadT', leaderless = [], home = 'teamT' } = {}) => {
      seedAll({ leaderless, users: { topHq: { role: 'TEAM_LEAD', organizationId: home }, leadT: { role: 'TEAM_LEAD', organizationId: 'teamT' }, t1: { role: 'MEMBER', organizationId: 'teamT' } } });
      seed('organizations', 'hqT', { name: 'T본부', type: 'HEADQUARTERS', parentId: 'co', leaderId: 'topHq' });
      seed('organizations', 'teamT', { name: 'T팀', type: 'TEAM', parentId: 'hqT', leaderId: leaderT });
      for (const uid of ['t1', 'leadT']) seed('individualEvaluations', `ev_${uid}`, docFor(uid, 'teamT'));
    };

    // ① 소속 팀에 책임자가 있으면 — 본부 책임자로서 읽기는 하지만 그 팀(평가 단위)의 확정자는 아니다
    seedT();
    expect(effNow('topHq')).toBe('EXEC_TOP');                       // 부문 없는 본부의 책임자
    expect(ctxNow('topHq').confirmRoleOfUnit('teamT')).toBeNull();
    expect(ctxNow('leadT').confirmRoleOfUnit('teamT')).toBe('SOLE');
    let list = await indAll('topHq');
    expect(others('topHq', list)).toEqual(['leadT', 't1']);
    expect(text(list)).toContain(L('t1'));
    expect(text(list)).not.toContain(X('t1'));                      // 확정자 칸은 받지 못한다(확정자는 leadT)
    expect((await grade('topHq', { op: 'assign', userId: 't1', grade: 'A', comment: '배정' })).status).toBe(403);
    expect((await grade('topHq', { op: 'unitConfirm', unitId: 'teamT' })).status).toBe(403);

    // ② 소속 팀의 책임자가 비어 있으면 — 그 단위를 맡는다(책임자 미지정 보정, 종전과 같다)
    seedT({ leaderT: null });
    expect(ctxNow('topHq').confirmRoleOfUnit('teamT')).toBe('SOLE');
    list = await indAll('topHq');
    expect(text(list)).toContain(X('t1'));

    // ③ 소속 조직 위쪽의 평가 단위(A부문)는 책임자가 비어 있어도 맡지 않는다 — A1팀의 책임자이기도 한 경우에도
    seedT({ leaderless: ['divA'], home: 'teamA1' });
    setLeader('teamA1', 'topHq');
    expect(effNow('topHq')).toBe('EXEC_TOP');
    const ctx = ctxNow('topHq');
    expect([ctx.confirmRoleOfUnit('divA'), ctx.confirmRoleOfUnit('teamT')]).toEqual([null, null]);
    list = await indAll('topHq');
    expect(others('topHq', list)).toEqual([...subjectsUnder('teamA1'), 'leadT', 't1'].sort());
    expect(text(list)).toContain(L('a1'));
    expect(text(list)).not.toContain(X('a1'));                      // A부문의 확정자가 아니다
    expect((await grade('topHq', { op: 'unitConfirm', unitId: 'divA' })).status).toBe(403);
    expect((await grade('topHq', { op: 'assign', userId: 'a1', grade: 'A', comment: '배정' })).status).toBe(403);
  });

  it('회사 최상위 조직의 책임자로 지정된 임원 — 소속 조직이 어디든 최상위 임원이다(역할만 있는 계정이 아니다)', async () => {
    const cases = [
      ['co', [], 'EXEC_TOP'],               // 회사 소속
      ['teamA1', [], 'EXEC_TOP'],           // 다른 사람이 책임자인 팀
      ['hqA', [], 'EXEC_TOP'],              // 다른 사람이 책임자인 본부 — 그 본부의 본부장 대행이 아니다
      ['teamA1', ['teamA1'], 'EXEC_TOP'],   // 책임자가 비어 있는 부문 안의 팀
      ['hqA', ['hqA'], 'HQ_HEAD'],          // 책임자가 비어 있는 본부 — 본부장 대행(종전과 같다)
      ['divA', [], 'EXEC_SUB'],             // 부문 소속 — 차순위 임원(설계된 역할, 종전과 같다)
    ];
    for (const [home, leaderless, expected] of cases) {
      seedAll({ leaderless, users: { top: { role: 'EXECUTIVE', organizationId: home } } });
      setLeader('co', 'top');
      expect([home, leaderless, effNow('top')]).toEqual([home, leaderless, expected]);
      if (expected !== 'EXEC_TOP') continue;
      const ctx = ctxNow('top');
      // 상위 임원으로서 최종 확정 — 부문·독립 팀 모두 위쪽에서 가장 가까운 임원 책임자가 이 사람이다
      expect([home, ['divA', 'divB', 'teamX'].map(u => ctx.confirmRoleOfUnit(u))]).toEqual([home, ['FINAL', 'FINAL', 'FINAL']]);
      // 추천(의견)은 쓰지 않는다 — 소속 본부·팀을 통한 범위가 없다
      expect([home, ctx.canWriteOpinions, ctx.isHqHead]).toEqual([home, false, false]);
      for (const p of peopleNow()) expect([home, p.id, ctx.opinionKindFor(p)]).toEqual([home, p.id, null]);
      // 읽기 범위는 책임 조직(회사) 아래 전체 — 종전과 같다
      expect([home, who(await indAll('top'))]).toEqual([home, [...SUBJECTS].sort()]);
    }
    // 팀장 역할 계정이 회사 최상위 조직의 책임자로 지정된 경우도 소속과 무관하게 종전과 같은 판정이다
    for (const home of ['co', 'teamA1', 'hqA']) {
      seedAll({ users: { topLead: { role: 'TEAM_LEAD', organizationId: home } } });
      setLeader('co', 'topLead');
      expect([home, effNow('topLead')]).toEqual([home, 'TEAM_LEAD']);
    }
    // 지정이 없으면 역할만으로는 아무 권한도 없다
    seedAll({ users: { top: { role: 'EXECUTIVE', organizationId: 'hqA' }, topLead: { role: 'TEAM_LEAD', organizationId: 'teamA1' } } });
    expect([effNow('top'), effNow('topLead')]).toEqual(['MEMBER', 'MEMBER']);
  });

  it('배분표 — 다른 사람이 책임자인 조직에 소속만 된 겸직자는 소속 부문의 표를 받지 않는다(책임자인 조직의 표만)', async () => {
    // 배분표에는 조직 등급 글자가 들어 있다(조직평가결과 공개 전에도). 평가하지 않는 소속 부문의 표가 내려가면 안 된다
    const cases = [
      // [소속 조직(책임자 따로 있음), 책임자로 지정된 조직, 받는 표]
      ['teamA2', 'teamB1', ['divB']],     // 다른 부문의 팀
      ['teamA2', 'teamX', ['teamX']],     // 독립 팀(그 팀이 곧 평가 단위)
      ['teamA2', 'divB', ['divB']],       // 다른 부문
      ['hqA', 'teamB1', ['divB']],        // 본부 소속(본부장이 따로 있다)
      ['divA', 'teamB1', ['divB']],       // 부문 소속 — 다른 조직을 맡은 임원은 차순위 임원이 아니다(판정이 팀장)
      ['teamA2', 'teamA1', ['divA']],     // 같은 부문의 다른 팀 — 책임자인 팀의 평가 단위가 곧 소속 부문이다
    ];
    for (const role of ['TEAM_LEAD', 'EXECUTIVE']) {
      for (const [home, led, want] of cases) {
        seedAll({ users: { dual: { role, organizationId: home } } });
        setLeader(led, 'dual');
        expect([role, home, led, await quotas('dual')]).toEqual([role, home, led, want]);
      }
    }
    // ── 종전대로인 경우 ──
    //  책임자가 비어 있는 소속 팀(책임자 미지정 보정) — 소속 팀 사람도 평가하므로 두 부문의 표를 받는다
    for (const role of ['TEAM_LEAD', 'EXECUTIVE']) {
      seedAll({ leaderless: ['teamA2'], users: { dual: { role, organizationId: 'teamA2' } } });
      setLeader('teamB1', 'dual');
      expect([role, await quotas('dual')]).toEqual([role, ['divA', 'divB']]);
    }
    //  차순위 임원(부문 소속 · 맡은 조직 없음) — 소속 부문의 책임자가 따로 있어도 그 부문의 표를 받는다(설계된 역할)
    //  본인이 책임자인 조직에 소속된 팀장·본부장·임원 — 그대로
    seedAll();
    expect([effOf('execSub'), ORG.divA.leaderId]).toEqual(['EXEC_SUB', 'execA']);
    for (const [u, want] of [['execSub', ['divA']], ['leadA1', ['divA']], ['leadA2', ['divA']], ['hqHead', ['divA']], ['execA', ['divA']],
      ['execB', ['divB']], ['leadB1', ['divB']], ['leadX', ['teamX']]]) {
      expect([u, await quotas(u)]).toEqual([u, want]);
    }
    //  팀원 · 역할만 있는 계정 — 없음
    for (const u of ['a1', 'b1', ...ROLE_ONLY]) expect([u, await quotas(u)]).toEqual([u, []]);
    // 회사 최상위 조직에 소속된 임원 — 그 조직의 책임자가 비어 있어도 소속 조직 아래(= 회사 전체)의 표를 받지 않는다. 책임자인 부문의 표만
    seedAll({ leaderless: ['co'], users: { dual: { role: 'EXECUTIVE', organizationId: 'co' } } });
    setLeader('divB', 'dual');
    expect([effNow('dual'), await quotas('dual')]).toEqual(['EXEC_TOP', ['divB']]);
  });

  /** 배분표 문서 한 건 — 조직 등급 글자가 들어 있다 */
  const quotaDoc = (unit, extra = {}) => seed('divisionGradeQuotas', `${unit}_${YEAR}`, {
    organizationId: unit, cycleYear: YEAR, orgGrade: 'S', totalMembers: 9, quotaA: 2, quotaB: 5, quotaC: 2, quotaD: 0, quotaE: 0, status: 'DRAFT', ...extra,
  });

  it('배분표 — 지금 평가 단위인 조직의 표만 받는다(단위가 아닌 조직에 남은 표는 내려가지 않는다)', async () => {
    // 배분표는 평가 단위에 달린다. 조직평가 단위 지정을 푼 조직에 옛 표 문서가 남아 있으면, 어느 화면에도 쓰이지 않으면서
    // 그 조직의 등급 글자만 (조직평가결과 공개 전에) 그 조직 아래 책임자들에게 실려 간다
    // ① 평가 단위가 아닌 조직(부문 안의 본부·팀, 회사 최상위)에 남은 표
    seedAll();
    for (const org of ['hqA', 'teamA1', 'co']) quotaDoc(org);
    for (const [u, want] of [['hqHead', ['divA']], ['leadA1', ['divA']], ['leadA2', ['divA']], ['execA', ['divA']], ['execSub', ['divA']],
      ['execB', ['divB']], ['leadB1', ['divB']], ['leadX', ['teamX']]]) {
      expect([u, await quotas(u)]).toEqual([u, want]);
    }
    // 전체 열람자(HR 마스터·최고관리자)는 종전대로 전부 받는다 — 관리 화면에서 남은 문서를 확인할 수 있어야 한다
    for (const u of ['master', 'ceo', 'viewer']) expect([u, await quotas(u)]).toEqual([u, ['co', 'divA', 'divB', 'hqA', 'teamA1', 'teamX']]);
    // ② 조직평가 단위에서 뺀 부문(아래 본부가 단위) — 그 부문에 남은 표는 그 부문의 책임자·차순위 임원에게도 내려가지 않는다
    seedAll();
    seed('organizations', 'divA', { ...ORG.divA, isEvalUnit: false });
    seed('organizations', 'hqA', { ...ORG.hqA, isEvalUnit: true });
    quotaDoc('hqA', { status: 'CONFIRMED', orgGrade: 'A' });           // (A부문의 표는 seedAll 이 넣은 것이 그대로 남아 있다)
    for (const u of ['execA', 'execSub', 'hqHead', 'leadA1', 'leadA2']) expect([u, await quotas(u)]).toEqual([u, ['hqA']]);
    expect(await quotas('master')).toEqual(['divA', 'divB', 'hqA', 'teamX']);
  });

  it('배분표 — 책임자인 조직·소속 부문 아래에 있는 평가 단위의 표는 종전대로 받는다', async () => {
    // 회사 최상위 조직의 책임자로 지정된 임원(아래 평가 단위 전체의 최종 확정자) — 소속 팀은 다른 사람이 책임자다
    seedAll({ users: { top: { role: 'EXECUTIVE', organizationId: 'teamA2' } } });
    setLeader('co', 'top');
    expect([effNow('top'), await quotas('top')]).toEqual(['EXEC_TOP', ['divA', 'divB', 'teamX']]);
    // 차순위 임원 — 소속 부문 아래의 평가 단위(조직평가 단위로 지정된 본부)
    seedAll();
    seed('organizations', 'hqA', { ...ORG.hqA, isEvalUnit: true });
    quotaDoc('hqA');
    expect([effNow('execSub'), await quotas('execSub')]).toEqual(['EXEC_SUB', ['divA', 'hqA']]);
    expect(await quotas('execA')).toEqual(['divA', 'hqA']);
    // 책임자가 비어 있는 본부에 소속된 임원 역할 계정(본부장 대행) — 그 본부 아래의 평가 단위
    seedAll({ leaderless: ['hqA'] });
    seed('organizations', 'teamA1', { ...ORG.teamA1, isEvalUnit: true });
    quotaDoc('teamA1');
    expect([effNow('hqRlExec'), await quotas('hqRlExec')]).toEqual(['HQ_HEAD', ['divA', 'teamA1']]);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('② 개인평가결과 공개 뒤 — 확정자가 아니면 최종 등급·의견만', () => {
  beforeEach(() => seedAll({ published: true }));
  const PRIVATE = ['execConfirmedBy', 'execConfirmedAt', 'unitConfirmedBy', 'unitConfirmedAt', 'reviseComment', 'reviseBy', 'reviseAt'];
  const docOf = (list, uid) => list.find(e => e.userId === uid);

  it('팀장 · 본부장 · 차순위 임원은 최종 등급·의견은 받고, 수정요청 사유와 확정자 정보는 받지 못한다', async () => {
    for (const uid of ['leadA1', 'hqHead', 'execSub']) {
      const list = await indAll(uid);
      const d = docOf(list, 'a1');
      expect([uid, d.execGrade, d.execComment]).toEqual([uid, 'S', X('a1')]);
      expect([uid, PRIVATE.filter(k => d[k] !== undefined)]).toEqual([uid, []]);
      expect([uid, text(list).includes('REVISE-')]).toEqual([uid, false]);
    }
  });

  it('한 사람 · 한 조직을 지정해 불러도 같다', async () => {
    expect(text(await indOf('leadA1', 'a1'))).not.toContain('REVISE-');
    expect(text(await indOrg('leadA1', 'teamA1'))).not.toContain('REVISE-');
    expect(text(await indOrg('hqHead', 'teamA2'))).not.toContain('REVISE-');
  });

  it('본부장 2차 의견은 종전대로 — 팀장에게는 없고 본부장에게는 있다', async () => {
    expect(text(await indAll('leadA1'))).not.toContain(H('a1'));
    expect(text(await indAll('hqHead'))).toContain(H('a1'));
  });

  it('2차 의견은 쓴 사람 본인에게는 내려가고, 범위 안의 다른 평가자에게는 내려가지 않는다', async () => {
    // a3 의 2차 의견을 차순위 임원이 쓴 것으로 바꾼다(다른 문서는 본부장이 쓴 그대로)
    seed('individualEvaluations', 'ev_a3', { ...evalDoc('a3'), hqReviewedBy: 'execSub' });
    const sub = await indAll('execSub');
    expect(docOf(sub, 'a3').hqComment).toBe(H('a3'));            // 본인이 쓴 2차 의견
    expect(docOf(sub, 'a1').hqComment).toBeUndefined();          // 본부장이 쓴 2차 의견 — 본부 범위가 아닌 차순위 임원에게는 없다
    expect(text(await indAll('leadA2'))).not.toContain(H('a3')); // 그 팀의 팀장에게도 없다
    expect(docOf(await indAll('hqHead'), 'a3').hqComment).toBe(H('a3'));   // 본부장은 본부 산하라서 받는다
  });

  it('그 평가 단위의 확정자와 전체 열람자(HR 마스터 · 최고관리자 · 조회 계정)는 종전대로 전부 받는다', async () => {
    for (const uid of ['execA', 'master', 'ceo', 'viewer']) {
      const d = docOf(await indAll(uid), 'a1');
      expect([uid, d.reviseComment, d.reviseBy, d.unitConfirmedBy, d.execConfirmedBy]).toEqual([uid, R('a1'), 'execA', 'execA', 'execA']);
    }
  });

  it('본인은 최종 등급·의견만', async () => {
    const [mine] = await indOf('a1', 'a1');
    expect(Object.keys(mine).sort()).toEqual(['createdAt', 'cycleYear', 'execComment', 'execGrade', 'id', 'organizationId', 'status', 'updatedAt', 'userId'].sort());
  });

  it('공개 전에는 확정자가 아니면 임원 칸을 하나도 받지 못한다(종전과 같다)', async () => {
    seedAll({ published: false });
    for (const uid of ['leadA1', 'hqHead', 'execSub']) {
      const d = docOf(await indAll(uid), 'a1');
      expect([uid, ['execGrade', 'execComment', ...PRIVATE].filter(k => d[k] !== undefined)]).toEqual([uid, []]);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('③ 제출 전 육성면담서 — 평가자에게는 상태만', () => {
  const STUB_KEYS = ['cycleYear', 'id', 'organizationId', 'status', 'userId'];
  beforeEach(() => {
    seedAll();
    const base = { userId: 'a2', organizationId: 'teamA1', cycleYear: YEAR };
    seed('mentoringForms', `a2_${YEAR}`, { ...base, status: 'DRAFT', selfOpinion: 'MENT-a2-', careerPlan: 'PLAN-a2-', interviewerOpinion: 'INTV-a2-', mainDuties: 'DUTY-a2-' });
    seed('selfEvaluations', `a2_${YEAR}`, { ...base, status: 'DRAFT', goalEvals: [{ comment: 'SELF-a2-' }] });
  });
  const single = async (uid, collection, target) => (await call(formsPOST, uid, { collection, mode: 'single', userId: target, year: YEAR })).body.docs ?? [];

  it('팀장 · 본부장 · 임원에게는 누구의 어느 해 문서인지와 상태만 내려간다', async () => {
    for (const uid of ['leadA1', 'hqHead', 'execA', 'execSub']) {
      const bulk = await forms(uid, 'mentoringForms', ['a1', 'a2']);
      const draft = bulk.find(d => d.userId === 'a2');
      expect([uid, Object.keys(draft).sort(), draft.status]).toEqual([uid, STUB_KEYS, 'DRAFT']);
      for (const mark of ['MENT-a2-', 'PLAN-a2-', 'INTV-a2-', 'DUTY-a2-']) expect([uid, text(bulk).includes(mark)]).toEqual([uid, false]);
      // 제출된 육성면담서는 종전대로 내용까지
      expect(text(bulk)).toContain('MENT-a1-');
      const [one] = await single(uid, 'mentoringForms', 'a2');
      expect([uid, Object.keys(one).sort()]).toEqual([uid, STUB_KEYS]);
    }
  });

  it('상태가 적혀 있지 않은 옛 문서도 제출 전으로 본다', async () => {
    seed('mentoringForms', `a2_${YEAR}`, { userId: 'a2', organizationId: 'teamA1', cycleYear: YEAR, selfOpinion: 'MENT-a2-' });
    const [one] = await single('leadA1', 'mentoringForms', 'a2');
    expect(text(one)).not.toContain('MENT-a2-');
    expect(one.status).toBeUndefined();
  });

  it('본인과 전체 열람자(HR 마스터 · HR 관리자 · 최고관리자 · 조회 계정)는 종전대로 내용까지 받는다', async () => {
    for (const uid of ['a2', 'master', 'admin', 'ceo', 'viewer']) {
      const [one] = await single(uid, 'mentoringForms', 'a2');
      expect([uid, one.selfOpinion, one.careerPlan]).toEqual([uid, 'MENT-a2-', 'PLAN-a2-']);
    }
  });

  it('범위 밖 사람은 상태조차 받지 못한다', async () => {
    for (const uid of ['leadA2', 'execB', 'a1', 'rlLead']) expect([uid, await single(uid, 'mentoringForms', 'a2')]).toEqual([uid, []]);
  });

  it('자기평가는 종전대로다 — 평가 화면이 작성 중이라고 표시하며 보여 주는 자료', async () => {
    const [one] = await single('leadA1', 'selfEvaluations', 'a2');
    expect(text(one)).toContain('SELF-a2-');
    expect(one.status).toBe('DRAFT');
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('④ 평가 자료 소속 이전(migrateYear) — 현재 소속으로만 · 진행 중인 연도만 · 감사 로그', () => {
  beforeEach(() => seedAll());
  const migrate = (uid, body) => call(maintenancePOST, uid, { op: 'migrateYear', year: YEAR, ...body });
  const orgsOfA1 = () => [
    read('individualEvaluations', 'ev_a1').organizationId,
    read('selfEvaluations', `a1_${YEAR}`).organizationId,
    read('mentoringForms', `a1_${YEAR}`).organizationId,
    read('yearEndEvals', `a1_${YEAR}`).organizationId,
  ];
  const moveUser = (uid, organizationId) => seed('users', uid, { isActive: true, name: `이름-${uid}`, ...USER[uid], organizationId });

  it('그 사람의 현재 소속이 아닌 조직으로는 옮길 수 없다 — HR 관리자가 자기 팀으로 끌어오는 것 차단', async () => {
    for (const uid of ['admin', 'leadB1', 'master', 'ceo']) {
      const r = await migrate(uid, { userId: 'a1', newOrgId: 'teamB1' });
      expect([uid, r.status]).toEqual([uid, 409]);
    }
    expect(orgsOfA1()).toEqual(['teamA1', 'teamA1', 'teamA1', 'teamA1']);
    expect(readAll('auditLogs')).toEqual([]);
    // 팀장인 HR 관리자(leadB1)는 여전히 a1 의 자료를 읽지 못한다
    expect(await indOf('leadB1', 'a1')).toEqual([]);
  });

  it('소속을 바꾼 뒤에는 옮겨지고, 누가 누구 것을 어디서 어디로 옮겼는지 감사 로그에 남는다', async () => {
    moveUser('a1', 'teamB1');
    const r = await migrate('admin', { userId: 'a1', newOrgId: 'teamB1' });
    expect([r.status, r.body.updated]).toEqual([200, 4]);
    expect(orgsOfA1()).toEqual(['teamB1', 'teamB1', 'teamB1', 'teamB1']);
    const logs = readAll('auditLogs');
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ action: 'EVAL_ORG_MOVE', actorId: 'admin', actorName: '이름-admin', targetId: 'a1', targetName: '이름-a1' });
    expect(logs[0].details).toBe(`${YEAR}년 평가 자료 4건 소속 이전: A1팀 → B1팀`);
    expect(logs[0].createdAt).toBeTruthy();
    // 내용(등급·의견)은 응답에 없다
    expect(text(r.body)).not.toContain('LEADC-');
  });

  it('이미 그 소속인 문서를 다시 맞추는 것은 이전이 아니라서 로그를 남기지 않는다', async () => {
    const r = await migrate('admin', { userId: 'a1', newOrgId: 'teamA1' });
    expect([r.status, r.body.updated]).toEqual([200, 4]);
    expect(readAll('auditLogs')).toEqual([]);
  });

  it('지난 연도 · 확정된 연도의 문서는 옮기지 않는다', async () => {
    moveUser('a1', 'teamB1');
    seed('individualEvaluations', 'ev_a1_old', { ...evalDoc('a1'), cycleYear: YEAR - 1 });
    expect((await migrate('admin', { userId: 'a1', newOrgId: 'teamB1', year: YEAR - 1 })).status).toBe(409);
    expect(read('individualEvaluations', 'ev_a1_old').organizationId).toBe('teamA1');
    seedAll({ locked: [YEAR] });
    moveUser('a1', 'teamB1');
    expect((await migrate('admin', { userId: 'a1', newOrgId: 'teamB1' })).status).toBe(409);
    expect(orgsOfA1()).toEqual(['teamA1', 'teamA1', 'teamA1', 'teamA1']);
    expect(readAll('auditLogs')).toEqual([]);
  });

  it('HR 권한이 없는 사람 · 조회 전용 최고관리자는 쓸 수 없다', async () => {
    moveUser('a1', 'teamB1');
    for (const uid of ['a1', 'leadA1', 'execA', 'viewer', 'rlExec']) expect([uid, (await migrate(uid, { userId: 'a1', newOrgId: 'teamB1' })).status]).toEqual([uid, 403]);
    expect((await migrate('', { userId: 'a1', newOrgId: 'teamB1' })).status).toBe(401);
    expect((await migrate('bad-token', { userId: 'a1', newOrgId: 'teamB1' })).status).toBe(401);
    expect(orgsOfA1()).toEqual(['teamA1', 'teamA1', 'teamA1', 'teamA1']);
  });

  it('없는 사람 · 없는 조직은 404, 평가 문서가 없는 사람은 0건(로그 없음)', async () => {
    expect((await migrate('admin', { userId: 'nobody', newOrgId: 'teamB1' })).status).toBe(404);
    expect((await migrate('admin', { userId: 'a1', newOrgId: 'noOrg' })).status).toBe(404);
    const r = await migrate('admin', { userId: 'execA', newOrgId: 'divA' });
    expect([r.status, r.body.updated]).toEqual([200, 0]);
    expect(readAll('auditLogs')).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('⑤ 초대 수락 — 인사 정보는 옮기고 권한은 옮기지 않는다', () => {
  const EMAIL = 'new.person@example.test';
  const soon = () => Timestamp.fromDate(new Date(Date.now() + 24 * 3600 * 1000));
  const invite = (token, extra = {}) => seed('invitations', token, {
    userId: 'ph1', email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', position: '사원',
    createdBy: 'master', expiresAt: soon(), ...extra,
  });
  const pending = (id, extra = {}) => seed('users', id, {
    email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', position: '사원', isActive: false, ...extra,
  });
  const accept = async (token, uid = 'newUid', email = EMAIL) => {
    const res = await finalizePOST({ json: async () => ({ token, idToken: `${uid}|${email}` }) });
    return { status: res.status, body: await res.json() };
  };
  beforeEach(() => seedAll());

  it('대기 문서의 입사일 · 직급 · 휴직 · 내부 관리 표시 · 팀장 대행이 새 계정으로 옮겨진다', async () => {
    const changedAt = Timestamp.now();
    pending('ph1', { role: 'TEAM_LEAD', hireDate: '2027-03-02', rank: '과장', isOnLeave: true, leaveChangedBy: 'master', leaveChangedAt: changedAt, viewTag: true, isActingLead: true });
    invite('tok1', { role: 'TEAM_LEAD' });
    const r = await accept('tok1');
    expect(r.status).toBe(200);
    const me = read('users', 'newUid');
    expect(me).toMatchObject({
      email: EMAIL, name: '새사람', role: 'TEAM_LEAD', organizationId: 'teamA1', position: '사원', isActive: true, wasActivated: true,
      hireDate: '2027-03-02', rank: '과장', isOnLeave: true, leaveChangedBy: 'master', viewTag: true, isActingLead: true,
    });
    expect(me.leaveChangedAt.toMillis()).toBe(changedAt.toMillis());
    expect(read('users', 'ph1')).toBeUndefined();                 // 대기 문서는 정리된다
    expect(read('invitations', 'tok1')).toMatchObject({ userId: 'newUid', role: 'TEAM_LEAD', email: EMAIL });
    expect(read('invitations', 'tok1').usedAt).toBeTruthy();
  });

  it('최고관리자 역할 초대는 조회 전용 표시가 따라간다 — 쓰기까지 하는 최고관리자가 되지 않는다', async () => {
    pending('ph1', { role: 'CEO', organizationId: 'co', isCeoViewer: true });
    invite('tok1', { role: 'CEO', organizationId: 'co' });
    expect((await accept('tok1')).status).toBe(200);
    expect(read('users', 'newUid')).toMatchObject({ role: 'CEO', isCeoViewer: true });
  });

  it('조회 전용 표시는 값이 조금이라도 있으면 조회 전용으로 옮긴다(true 가 아닌 값으로 비켜 가지 못한다)', async () => {
    for (const value of ['true', 1, 'yes']) {
      seedAll();
      pending('ph1', { role: 'CEO', organizationId: 'co', isCeoViewer: value });
      invite('tok1', { role: 'CEO', organizationId: 'co' });
      expect((await accept('tok1')).status).toBe(200);
      expect([value, read('users', 'newUid').isCeoViewer]).toEqual([value, true]);
    }
  });

  it('HR 관리자 · HR 마스터 권한과, 최고관리자가 아닌 역할에 붙은 조회 표시는 따라가지 않는다', async () => {
    pending('ph1', { isHrAdmin: true, isHrMaster: true, isCeoViewer: true, hireDate: '2027-01-04' });
    invite('tok1');
    expect((await accept('tok1')).status).toBe(200);
    const me = read('users', 'newUid');
    expect(me).toMatchObject({ role: 'MEMBER', hireDate: '2027-01-04' });
    expect([me.isHrAdmin, me.isHrMaster, me.isCeoViewer]).toEqual([undefined, undefined, undefined]);
  });

  it('최고 권한 역할의 초대는 대기 문서의 지금 역할과 같아야 한다(초대 뒤 역할을 낮춘 경우 옛 초대장 거절)', async () => {
    pending('ph1', { role: 'MEMBER' });
    invite('tok1', { role: 'CEO' });
    expect((await accept('tok1')).status).toBe(409);
    expect(read('users', 'newUid')).toBeUndefined();
    expect(read('users', 'ph1')).toBeTruthy();
    expect(read('invitations', 'tok1').usedAt).toBeUndefined();
  });

  it('반대도 같다 — 최고관리자 대기 문서를 팀원 초대장으로 가리키면 거절하고, 그 대기 문서를 지우지 않는다', async () => {
    // 최고관리자 초대장은 HR 마스터·최고관리자만 만들 수 있다. HR 관리자가 만들 수 있는 팀원 초대장으로는 그 역할을 얻지도, 대기 문서를 없애지도 못한다
    for (const role of ['CEO', 'HR_ADMIN']) {
      seedAll();
      pending('ph1', { role, organizationId: 'co', isCeoViewer: true });
      invite('tok1', { role: 'MEMBER' });
      expect([role, (await accept('tok1')).status]).toEqual([role, 409]);
      expect(read('users', 'newUid')).toBeUndefined();
      expect(read('users', 'ph1')).toMatchObject({ role, isActive: false });
      expect(read('invitations', 'tok1').usedAt).toBeUndefined();
    }
    // 본인 로그인 계정 id 로 만들어진 대기 문서(옛 자료)도 같은 기준
    seedAll();
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'CEO', organizationId: 'co', isActive: false });
    invite('tok2', { userId: 'newUid', role: 'MEMBER' });
    expect((await accept('tok2')).status).toBe(409);
    expect(read('users', 'newUid')).toMatchObject({ role: 'CEO', isActive: false });
  });

  it('초대를 보낸 뒤 대기 문서를 고치면 고친 값으로 가입된다 — 옛 초대 주소로도 고치기 전 역할·소속이 되지 않는다', async () => {
    // 임원·부문 소속으로 초대를 보낸 뒤, 사용자 관리에서 팀원·팀 소속으로 바로잡고 초대를 다시 보낸 상황
    invite('tokOld', { role: 'EXECUTIVE', organizationId: 'divA', name: '새사람', position: '상무' });
    invite('tokNew', { role: 'MEMBER', organizationId: 'teamA1', name: '새 사람', position: '사원' });
    pending('ph1', { role: 'MEMBER', organizationId: 'teamA1', name: '새 사람', position: '사원', hireDate: '2027-02-01' });
    expect((await accept('tokOld')).status).toBe(200);            // 옛 초대 주소로 가입
    const me = read('users', 'newUid');
    expect(me).toMatchObject({ email: EMAIL, name: '새 사람', role: 'MEMBER', organizationId: 'teamA1', position: '사원', hireDate: '2027-02-01', isActive: true });
    // 그 계정의 평가 범위는 팀원 — 옛 초대장대로였다면 부문 소속 임원(차순위 임원)으로 부문 전체를 읽었을 것이다
    expect(getEffectiveEvalRole('newUid', me.role, me.organizationId, orgList())).toBe('MEMBER');
    expect(others('newUid', await indAll('newUid'))).toEqual([]);
    expect(read('users', 'ph1')).toBeUndefined();
    // 새 초대 주소를 다시 눌러도 문서를 바꾸지 않고 마무리만 한다
    expect((await accept('tokNew')).status).toBe(200);
    expect(read('users', 'newUid')).toMatchObject({ role: 'MEMBER', organizationId: 'teamA1' });
    // 반대로 올린 경우(팀원 → 팀장)도 고친 값이 적용된다. 소속을 비웠으면 소속 없이 만들어진다
    seedAll();
    invite('tok1', { role: 'MEMBER', organizationId: 'teamA1' });
    pending('ph1', { role: 'TEAM_LEAD', organizationId: '', isActingLead: true });
    expect((await accept('tok1')).status).toBe(200);
    expect(read('users', 'newUid')).toMatchObject({ role: 'TEAM_LEAD', organizationId: '', isActingLead: true });
  });

  it('역할이 적혀 있지 않거나 모르는 값인 대기 문서로는 계정을 만들지 않는다', async () => {
    for (const role of [undefined, '', 'SUPERUSER', { a: 1 }]) {
      seedAll();
      seed('users', 'ph1', { email: EMAIL, name: '새사람', organizationId: 'teamA1', isActive: false, ...(role === undefined ? {} : { role }) });
      invite('tok1');
      expect([text(role), (await accept('tok1')).status]).toEqual([text(role), 409]);
      expect(read('users', 'newUid')).toBeUndefined();
      expect(read('users', 'ph1')).toBeTruthy();
      // 대기 문서가 본인 로그인 계정 id 로 만들어져 있는 경우(옛 자료)도 같은 기준 — 문서를 활성으로 바꾸지 않는다
      seedAll();
      seed('users', 'newUid', { email: EMAIL, name: '새사람', organizationId: 'teamA1', isActive: false, ...(role === undefined ? {} : { role }) });
      invite('tok2', { userId: 'newUid' });
      expect([text(role), (await accept('tok2')).status]).toEqual([text(role), 409]);
      expect([text(role), read('users', 'newUid').isActive]).toEqual([text(role), false]);
      expect(read('invitations', 'tok2').usedAt).toBeUndefined();
    }
  });

  it('대기 문서가 지워진 초대(초대 취소) · 대기 문서를 가리키지 않는 초대는 거절한다', async () => {
    invite('tok1');                                   // ph1 없음
    expect((await accept('tok1')).status).toBe(409);
    invite('tok2', { userId: '' });
    expect((await accept('tok2')).status).toBe(409);
    seed('invitations', 'tok3', { email: EMAIL, name: '새사람', role: 'CEO', organizationId: 'co', expiresAt: soon() });
    expect((await accept('tok3')).status).toBe(409);  // 대기 문서 없이 역할만 적힌 초대장으로 최고관리자가 되지 못한다
    expect(read('users', 'newUid')).toBeUndefined();
  });

  it('이메일이 비어 있거나 다른 대기 문서, 이미 로그인 계정이 있는 문서는 대기 문서로 보지 않는다', async () => {
    pending('ph1', { email: '' });
    invite('tok1');
    expect((await accept('tok1')).status).toBe(409);
    pending('ph1', { email: 'someone.else@example.test' });
    expect((await accept('tok1')).status).toBe(409);
    pending('ph1');
    seedAuthUser('ph1');
    expect((await accept('tok1')).status).toBe(409);
    expect(read('users', 'newUid')).toBeUndefined();
    expect(read('users', 'ph1')).toBeTruthy();
  });

  it('활성 사용자 문서를 대기 문서처럼 가리키는 초대로 그 문서를 지울 수 없다', async () => {
    invite('tok1', { userId: 'master', email: EMAIL });
    expect((await accept('tok1')).status).toBe(409);
    expect(read('users', 'master')).toMatchObject({ isHrMaster: true });
    // 이메일까지 같게 맞춰도(위는 이메일이 달라서도 거절된다) 활성 문서 · 활성화 이력이 있는 문서는 대기 문서가 아니다 — 조건마다 따로 확인
    const targets = {
      active: { isActive: true },                                  // 활성 사용자
      activeMaster: { isActive: true, isHrMaster: true, isHrAdmin: true },
      activated: { wasActivated: true },                           // 활성화 이력만 있는 문서(활성 표시 없음)
      activatedActive: { isActive: true, wasActivated: true },
      // 활성 표시 칸이 아예 없거나 false 가 아닌 값인 문서 — 로그인·규칙이 활성 계정으로 보는 문서다(대기 문서는 정확히 false)
      noFlag: {},
      nullFlag: { isActive: null },
      textFlag: { isActive: 'false' },
    };
    for (const [id, extra] of Object.entries(targets)) {
      seedAll();
      seed('users', id, { email: EMAIL, name: '기존', role: 'MEMBER', organizationId: 'teamA1', ...extra });
      invite('tok1', { userId: id });
      expect([id, (await accept('tok1')).status]).toEqual([id, 409]);
      expect([id, read('users', id)]).toEqual([id, expect.objectContaining(extra)]);   // 그대로 남아 있다
      expect([id, read('users', 'newUid')]).toEqual([id, undefined]);
      expect([id, read('invitations', 'tok1').usedAt]).toEqual([id, undefined]);
    }
  });

  it('관리자가 비활성화한 계정은 남아 있는 초대장으로 되살릴 수 없다', async () => {
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', isActive: false, wasActivated: true });
    pending('ph1');
    invite('tok1');
    const r = await accept('tok1');
    expect(r.status).toBe(403);
    expect(read('users', 'newUid')).toMatchObject({ isActive: false, wasActivated: true });
    expect(read('users', 'ph1')).toBeTruthy();
    expect(read('invitations', 'tok1').usedAt).toBeUndefined();
  });

  it('비활성화된 대기 문서를 가리키는 초대도 거절한다(종전과 같다)', async () => {
    pending('ph1', { wasActivated: true });
    invite('tok1');
    expect((await accept('tok1')).status).toBe(403);
    expect(read('users', 'newUid')).toBeUndefined();
  });

  it('초대 대기 문서가 본인 로그인 계정 id 로 만들어져 있는 경우(옛 자료)에도 수락된다 — 인사 정보는 유지, 권한은 제외', async () => {
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', isActive: false, hireDate: '2019-03-04', isHrAdmin: true });
    invite('tok1', { userId: 'newUid' });
    expect((await accept('tok1')).status).toBe(200);
    const me = read('users', 'newUid');
    expect(me).toMatchObject({ role: 'MEMBER', organizationId: 'teamA1', isActive: true, wasActivated: true, hireDate: '2019-03-04' });
    expect(me.isHrAdmin).toBeUndefined();
    // 이메일이 다른 본인 문서 · 최고 권한 역할이 맞지 않는 초대는 받지 않는다
    seedAll();
    seed('users', 'newUid', { email: 'other@example.test', name: '새사람', role: 'MEMBER', organizationId: 'teamA1', isActive: false });
    invite('tok1', { userId: 'newUid' });
    expect((await accept('tok1')).status).toBe(409);
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', isActive: false });
    invite('tok2', { userId: 'newUid', role: 'CEO' });
    expect((await accept('tok2')).status).toBe(409);
    expect(read('users', 'newUid')).toMatchObject({ role: 'MEMBER', isActive: false });
  });

  it('이미 등록된 계정의 재시도는 문서를 다시 쓰지 않고 마무리만 한다(대기 문서가 이미 지워졌어도)', async () => {
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'MEMBER', organizationId: 'teamA1', isActive: true, wasActivated: true, isHrAdmin: true, hireDate: '2020-01-02' });
    invite('tok1', { role: 'TEAM_LEAD' });
    const r = await accept('tok1');
    expect(r.status).toBe(200);
    expect(read('users', 'newUid')).toMatchObject({ role: 'MEMBER', isHrAdmin: true, hireDate: '2020-01-02' });   // 초대장 값으로 덮어쓰지 않는다
    expect(read('invitations', 'tok1').usedAt).toBeTruthy();
    // 사용 처리된 초대는 같은 계정이면 그대로 성공, 다른 계정이면 거절
    expect((await accept('tok1')).body).toMatchObject({ ok: true, alreadyUsed: true });
    expect((await accept('tok1', 'otherUid')).status).toBe(409);
  });

  it('이미 있는 본인 계정은 초대 수락으로 덮어쓰지 않는다 — 활성 표시 칸이 없거나 true 가 아닌 값이어도 등록된 계정이다', async () => {
    // 로그인 · 보안 규칙 · 서버 권한은 "정확히 false 가 아니면 활성"으로 본다. 초대 수락만 "정확히 true"를 요구하면
    // 활성 표시 칸이 없는 계정은 다른 대기 문서의 역할·소속으로 통째로 바뀐다(HR 권한 표시도 지워진다).
    const shapes = { noFlag: {}, nullFlag: { isActive: null }, zeroFlag: { isActive: 0 }, textFlag: { isActive: 'false' }, activatedNoFlag: { wasActivated: true } };
    for (const [label, shape] of Object.entries(shapes)) {
      seedAll();
      seed('users', 'newUid', { email: EMAIL, name: '기존', role: 'MEMBER', organizationId: 'teamA2', isHrAdmin: true, isHrMaster: true, hireDate: '2015-05-06', ...shape });
      pending('ph1', { role: 'EXECUTIVE', organizationId: 'divA' });
      invite('tok1', { role: 'EXECUTIVE', organizationId: 'divA' });
      expect([label, (await accept('tok1')).status]).toEqual([label, 200]);
      const me = read('users', 'newUid');
      expect([label, me.name, me.role, me.organizationId, me.isHrAdmin, me.isHrMaster, me.hireDate]).toEqual([label, '기존', 'MEMBER', 'teamA2', true, true, '2015-05-06']);
      expect([label, 'isActive' in me ? me.isActive : '(없음)']).toEqual([label, 'isActive' in shape ? shape.isActive : '(없음)']);   // 문서를 건드리지 않았다
      // 평가 범위도 그대로다 — 덮어썼다면 부문 소속 임원(차순위 임원)으로 A부문 전체를 읽었을 것이다
      expect([label, getEffectiveEvalRole('newUid', me.role, me.organizationId, orgList())]).toEqual([label, 'MEMBER']);
    }
  });

  it('비활성으로 표시된 본인 문서는 초대장이 바로 그 문서를 가리킬 때만 대기 문서로 받는다 — 다른 대기 문서의 역할·소속으로 덮어쓰지 않는다', async () => {
    seed('users', 'newUid', { email: EMAIL, name: '기존', role: 'MEMBER', organizationId: 'teamA2', isActive: false, isHrAdmin: true });
    pending('ph1', { role: 'EXECUTIVE', organizationId: 'divA' });
    invite('tok1', { role: 'EXECUTIVE', organizationId: 'divA' });
    const r = await accept('tok1');
    expect(r.status).toBe(409);
    expect(read('users', 'newUid')).toMatchObject({ name: '기존', role: 'MEMBER', organizationId: 'teamA2', isActive: false, isHrAdmin: true });
    expect(read('users', 'ph1')).toMatchObject({ role: 'EXECUTIVE', isActive: false });
    expect(read('invitations', 'tok1').usedAt).toBeUndefined();
  });

  it('초대 대기 중에 조직의 책임자로 지정된 사람이 가입하면 책임자 지정이 새 계정으로 따라온다', async () => {
    // 사용자 문서 id 가 대기 문서 id → 로그인 계정 id 로 바뀐다. 지정이 따라오지 않으면 책임자 칸이 없는 사람을 가리키고,
    // 가입한 사람은 '책임자가 따로 있는 조직에 소속만 된 팀장 역할 계정'으로 판정되어 팀원과 같아진다.
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'ph1' });
    seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'ph1' });          // 겸직 — 두 조직 모두
    pending('ph1', { role: 'TEAM_LEAD', organizationId: 'teamA1' });
    invite('tok1', { role: 'TEAM_LEAD' });
    expect((await accept('tok1')).status).toBe(200);
    expect([read('organizations', 'teamA1').leaderId, read('organizations', 'teamX').leaderId]).toEqual(['newUid', 'newUid']);
    // 다른 조직의 책임자는 그대로다
    const rest = id => !['teamA1', 'teamX'].includes(id);
    expect(Object.fromEntries(readAll('organizations').filter(o => rest(o.id)).map(o => [o.id, o.leaderId])))
      .toEqual(Object.fromEntries(Object.entries(ORG).filter(([id]) => rest(id)).map(([id, o]) => [id, o.leaderId])));
    expect(read('users', 'ph1')).toBeUndefined();
    // 가입한 계정이 그 팀들의 책임자로 판정되고, 그 팀 사람들의 평가 자료를 읽는다
    expect(getEffectiveEvalRole('newUid', 'TEAM_LEAD', 'teamA1', readAll('organizations'))).toBe('TEAM_LEAD');
    expect(others('newUid', await indAll('newUid'))).toEqual([...subjectsUnder('teamA1'), ...subjectsUnder('teamX')].sort());
    // 감사 로그 — 가입한 계정이 어느 조직의 책임자 자리를 이어받았는지 남는다
    const logs = readAll('auditLogs');
    expect(logs.map(l => [l.action, l.actorId, l.targetId])).toEqual([['USER_REGISTER', 'newUid', 'newUid']]);
    expect(logs[0].details).toContain('초대 수락으로 가입');
    expect(logs[0].details).toContain('책임자 지정 옮김: A1팀, X팀');

    // 대기 문서가 본인 로그인 계정 id 로 만들어져 있던 경우(옛 자료)에는 id 가 그대로라 지정도 그대로다
    seedAll();
    seed('organizations', 'teamA2', { ...ORG.teamA2, leaderId: 'newUid' });
    seed('users', 'newUid', { email: EMAIL, name: '새사람', role: 'TEAM_LEAD', organizationId: 'teamA2', isActive: false });
    invite('tok2', { userId: 'newUid', role: 'TEAM_LEAD' });
    expect((await accept('tok2')).status).toBe(200);
    expect(read('organizations', 'teamA2').leaderId).toBe('newUid');
    expect(read('users', 'newUid')).toMatchObject({ role: 'TEAM_LEAD', isActive: true });
    expect(readAll('auditLogs').map(l => [l.action, l.actorId, l.details.includes('책임자 지정')])).toEqual([['USER_REGISTER', 'newUid', false]]);
  });

  it('이미 등록된 계정은 다른 대기 문서의 초대를 수락해도 그 대기 문서에 걸린 책임자 지정을 가져가지 못한다', async () => {
    // 옮겨 준다면: 대기 문서를 만들어 부문 책임자로 지정한 뒤 자기 이메일 앞으로 초대를 보내 수락하는 것만으로 그 부문의 확정자가 된다
    seed('users', 'newUid', { email: EMAIL, name: '기존', role: 'EXECUTIVE', organizationId: 'teamA2', isActive: true, wasActivated: true });
    seed('organizations', 'divB', { ...ORG.divB, leaderId: 'ph1' });
    pending('ph1', { role: 'EXECUTIVE', organizationId: 'divB' });
    invite('tok1', { role: 'EXECUTIVE', organizationId: 'divB' });
    expect((await accept('tok1')).status).toBe(200);
    expect(read('organizations', 'divB').leaderId).toBe('ph1');                 // 옮기지 않는다
    expect(read('users', 'newUid')).toMatchObject({ role: 'EXECUTIVE', organizationId: 'teamA2' });
    expect(getEffectiveEvalRole('newUid', 'EXECUTIVE', 'teamA2', readAll('organizations'))).toBe('MEMBER');
    expect(others('newUid', await indAll('newUid'))).toEqual([]);
    // 책임자 칸은 없는 사람을 가리킨 채 남는다 — 평가 라인 조회의 조직 점검에 경고로 뜬다(HR 이 새 책임자를 지정)
    const users = readAll('users').filter(u => u.isActive !== false).map(u => ({ ...u, name: u.id }));
    expect(buildEvalLines(users, readAll('organizations')).issues.map(i => i.text)).toContain('B부문: 책임자로 지정된 사람이 비활성(퇴사·삭제) 상태입니다');
    // 감사 로그 — 책임자 지정이 걸린 대기 문서가 정리됐고 지정은 옮기지 않았다는 것이 남는다(HR 이 다시 지정할 수 있게)
    const logs = readAll('auditLogs');
    expect(logs.map(l => [l.action, l.actorId, l.targetId])).toEqual([['USER_REGISTER', 'newUid', 'ph1']]);
    expect(logs[0].details).toContain('옮기지 않음');
    expect(logs[0].details).toContain('B부문');
  });

  it('가입은 감사 로그에 남는다 — 거절된 수락·재시도·책임자 지정이 없는 중복 대기 문서 정리는 남기지 않는다', async () => {
    pending('ph1');
    invite('tok1');
    expect((await accept('tok1', 'otherUid', 'someone.else@example.test')).status).toBe(403);   // 초대 대상이 아닌 계정
    expect(readAll('auditLogs')).toEqual([]);
    expect((await accept('tok1')).status).toBe(200);
    const logs = readAll('auditLogs');
    expect(logs.map(l => [l.action, l.actorId, l.targetId, l.targetName])).toEqual([['USER_REGISTER', 'newUid', 'newUid', '새사람']]);
    expect(logs[0].details).toContain(EMAIL);
    expect(logs[0].details).toContain('역할 MEMBER');
    expect(logs[0].details).not.toContain('책임자 지정');
    // 같은 계정의 재시도(이미 사용된 초대)
    expect((await accept('tok1')).status).toBe(200);
    expect(readAll('auditLogs').length).toBe(1);
    // 저장이 반영된 뒤 같은 처리가 한 번 더 실행돼도(응답을 받지 못한 경우) 계정도 기록도 한 번만 만든다
    seedAll();
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'ph1' });
    pending('ph1', { role: 'TEAM_LEAD' });
    invite('tok9', { role: 'TEAM_LEAD' });
    setTxRerun(true);
    expect((await accept('tok9')).status).toBe(200);
    setTxRerun(false);
    expect([read('users', 'newUid').role, read('users', 'ph1'), read('organizations', 'teamA1').leaderId]).toEqual(['TEAM_LEAD', undefined, 'newUid']);
    expect(readAll('auditLogs').map(l => [l.action, l.details.includes('책임자 지정 옮김: A1팀')])).toEqual([['USER_REGISTER', true]]);
    seedAll();
    pending('ph1');
    invite('tok1');
    expect((await accept('tok1')).status).toBe(200);
    // 이미 등록된 계정 앞으로 대기 문서가 한 번 더 만들어진 경우 — 대기 문서만 정리한다(책임자 지정이 없으면 기록할 것이 없다)
    pending('ph2');
    invite('tok2', { userId: 'ph2' });
    expect((await accept('tok2')).status).toBe(200);
    expect(read('users', 'ph2')).toBeUndefined();
    expect(readAll('auditLogs').length).toBe(1);
  });

  it('초대 대상이 아닌 이메일 · 만료된 초대 · 모르는 역할 · 틀린 토큰은 거절한다', async () => {
    pending('ph1');
    invite('tok1');
    expect((await accept('tok1', 'newUid', 'attacker@example.test')).status).toBe(403);
    invite('tokOld', { expiresAt: Timestamp.fromDate(new Date(Date.now() - 1000)) });
    expect((await accept('tokOld')).status).toBe(410);
    invite('tokRole', { role: 'SUPERUSER' });
    expect((await accept('tokRole')).status).toBe(400);
    expect((await accept('noSuchToken')).status).toBe(404);
    const res = await finalizePOST({ json: async () => ({ token: 'tok1', idToken: 'bad-token' }) });
    expect(res.status).toBe(401);
    expect(read('users', 'newUid')).toBeUndefined();
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('⑥ 틀리거나 만료된 토큰은 서버 오류(500)가 아니라 인증 실패(401)', () => {
  beforeEach(() => seedAll());
  const req = token => ({
    headers: { get: k => (k.toLowerCase() === 'authorization' && token ? `Bearer ${token}` : null) },
    json: async () => ({}),
    url: 'http://localhost/api/admin/backup/file?id=x',
  });

  it('백업 파일 조회 · 백업 복원 · 다른 기기 로그아웃', async () => {
    for (const [name, handler] of [['file', backupFileGET], ['restore', backupRestorePOST], ['revoke', revokePOST]]) {
      expect([name, (await handler(req('bad-token'))).status]).toEqual([name, 401]);
      expect([name, (await handler(req(''))).status]).toEqual([name, 401]);
    }
  });

  it('HR 마스터가 아니면 백업 경로는 403(종전과 같다)', async () => {
    for (const uid of ['admin', 'ceo', 'viewer', 'a1']) {
      expect([uid, (await backupFileGET(req(uid))).status]).toEqual([uid, 403]);
      expect([uid, (await backupRestorePOST(req(uid))).status]).toEqual([uid, 403]);
    }
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('⑦ 사용자 삭제 — 본인 소속 조직의 책임자 계정은 HR 마스터만', () => {
  const del = (uid, target) => call(deleteUserPOST, uid, { uid: target });
  // 팀장 역할을 가진 HR 관리자(A2팀 소속, 책임자는 leadA2) — 책임자 칸이 비면 그 팀의 1차 추천 작성자가 되는 계정
  const leadRoleAdmin = { admin: { role: 'TEAM_LEAD', organizationId: 'teamA2', isHrAdmin: true } };

  it('HR 관리자는 본인 소속 조직의 책임자 계정을 삭제할 수 없다 — 아무것도 바뀌지 않는다', async () => {
    for (const users of [{}, leadRoleAdmin]) {
      seedAll({ users });
      const r = await del('admin', 'leadA2');
      expect(r.status).toBe(403);
      expect(r.body.error).toContain('본인 소속 조직의 책임자');
      expect(read('users', 'leadA2')).toMatchObject({ role: 'TEAM_LEAD', organizationId: 'teamA2' });
      expect(read('organizations', 'teamA2').leaderId).toBe('leadA2');
      expect(read('individualEvaluations', 'ev_leadA2')).toBeTruthy();
      expect(read('userDataBackups', 'leadA2')).toBeUndefined();
      expect(readAll('auditLogs')).toEqual([]);
    }
    // 막지 않았다면: 삭제 정리 단계가 책임자 칸을 비우고, 팀장 역할인 그 관리자가 '책임자 미지정 보정'으로 팀의 평가 권한을 얻는다
    expect(getEffectiveEvalRole('admin', 'TEAM_LEAD', 'teamA2', orgList())).toBe('MEMBER');
    expect(getEffectiveEvalRole('admin', 'TEAM_LEAD', 'teamA2', orgList(['teamA2']))).toBe('TEAM_LEAD');
  });

  it('다른 조직의 책임자 · 본인 소속 조직의 일반 계정 삭제는 종전대로 된다(백업 · 정리 · 감사 로그)', async () => {
    seedAll({ users: { ...leadRoleAdmin, a3: { ...USER.a3, email: 'a3@example.test' } } });
    seedAuthUser('a3', { email: 'a3@example.test' });
    seed('goals', 'g1', { userId: 'a1', title: '공동 목표', status: 'IN_PROGRESS', collaboratorIds: ['a3', 'a2'] });
    // ① 본인 소속 조직(A2팀)의 팀원
    const r1 = await del('admin', 'a3');
    expect(r1.status).toBe(200);
    expect(read('users', 'a3')).toBeUndefined();
    expect(hasAuthUser('a3')).toBe(false);
    expect(read('individualEvaluations', 'ev_a3')).toBeUndefined();
    expect(read('selfEvaluations', `a3_${YEAR}`)).toBeUndefined();
    expect(read('yearEndEvals', `a3_${YEAR}`)).toBeUndefined();          // 연말평가(옛 양식)도 함께 정리된다
    const backup = read('userDataBackups', 'a3');
    expect(backup).toMatchObject({ userId: 'a3', deletedBy: 'admin', originalOrganizationId: 'teamA2' });
    expect(Object.keys(backup.data).sort()).toEqual(['individualEvaluations', 'mentoringForms', 'selfEvaluations', 'yearEndEvals']);
    expect(read('goals', 'g1').collaboratorIds).toEqual(['a2']);
    expect(read('organizations', 'teamA2').leaderId).toBe('leadA2');
    // ② 다른 조직(A1팀)의 책임자 — 그 조직의 책임자 칸이 비워진다(종전과 같다). 관리자 본인의 평가 범위는 생기지 않는다
    const r2 = await del('admin', 'leadA1');
    expect(r2.status).toBe(200);
    expect(r2.body.orphanCounts.orgLeader).toBe(1);
    expect(read('users', 'leadA1')).toBeUndefined();
    expect(read('organizations', 'teamA1').leaderId).toBeNull();
    const orgsNow = readAll('organizations');
    expect(getEffectiveEvalRole('admin', 'TEAM_LEAD', 'teamA2', orgsNow)).toBe('MEMBER');
    expect(others('admin', await indAll('admin'))).toEqual([]);
    // 감사 로그는 서버가 남긴다
    expect(readAll('auditLogs').map(l => [l.action, l.actorId, l.targetId]).sort()).toEqual([['USER_DELETE', 'admin', 'a3'], ['USER_DELETE', 'admin', 'leadA1']]);
  });

  it('HR 마스터는 본인 소속 조직의 책임자 계정도 삭제할 수 있다(종전과 같다)', async () => {
    seedAll({ users: { master: { role: 'MEMBER', organizationId: 'teamA2', isHrAdmin: true, isHrMaster: true } } });
    const r = await del('master', 'leadA2');
    expect(r.status).toBe(200);
    expect(read('users', 'leadA2')).toBeUndefined();
    expect(read('organizations', 'teamA2').leaderId).toBeNull();
  });

  it('종전 제한은 그대로 — HR 권한 계정 · 최고관리자 · 본인 계정은 HR 관리자가 삭제할 수 없다', async () => {
    seedAll();
    for (const target of ['master', 'leadB1', 'ceo', 'viewer', 'admin']) {
      expect([target, (await del('admin', target)).status]).toEqual([target, 403]);
      expect([target, !!read('users', target)]).toEqual([target, true]);
    }
    expect((await del('a1', 'a2')).status).toBe(403);       // HR 권한이 없는 사람
    expect(readAll('auditLogs')).toEqual([]);
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('⑧ 직접 등록 — 초대 대기 중에 지정된 책임자는 계정을 연결해도 그대로 책임자다', () => {
  const EMAIL = 'direct.person@example.test';
  const link = (uid, placeholderId) => call(linkAuthPOST, uid, { placeholderId });
  const pendingLead = (extra = {}) => seed('users', 'ph1', { email: EMAIL, name: '새팀장', role: 'TEAM_LEAD', organizationId: 'teamA1', position: '팀장', isActive: false, ...extra });
  /** A1팀의 책임자를 초대 대기 중인 사람(ph1)으로 지정해 둔 상태 */
  const start = () => { seedAll(); seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'ph1' }); };
  beforeEach(start);

  it('새 로그인 계정을 만들어 연결하면 사용자 문서와 함께 책임자 지정도 옮겨진다(HR 관리자 · HR 마스터 모두)', async () => {
    for (const actor of ['admin', 'master']) {
      start();
      pendingLead();
      const r = await link(actor, 'ph1');
      expect([actor, r.status]).toEqual([actor, 200]);
      const uid = r.body.uid;
      expect(uid).not.toBe('ph1');
      expect(read('users', 'ph1')).toBeUndefined();
      expect(read('users', uid)).toMatchObject({ email: EMAIL, role: 'TEAM_LEAD', organizationId: 'teamA1', isActive: true, wasActivated: true, mustChangePassword: true });
      expect(authUserOf(uid)).toMatchObject({ email: EMAIL, passwordSet: true });
      expect(read('organizations', 'teamA1').leaderId).toBe(uid);
      expect(read('organizations', 'teamA2').leaderId).toBe('leadA2');           // 다른 조직은 그대로
      // 연결된 계정이 그 팀의 책임자로 판정되고 팀 사람들의 평가 자료를 읽는다
      expect(getEffectiveEvalRole(uid, 'TEAM_LEAD', 'teamA1', readAll('organizations'))).toBe('TEAM_LEAD');
      expect(others(uid, await indAll(uid))).toEqual(subjectsUnder('teamA1'));
    }
  });

  it('같은 이메일의 로그인 계정이 이미 있으면(로그인한 적 없음) 그 계정에 연결하고 지정을 옮긴다', async () => {
    pendingLead();
    seedAuthUser('authExisting', { email: EMAIL, metadata: {} });
    const r = await link('admin', 'ph1');
    expect(r.status).toBe(200);
    expect([r.body.uid, r.body.linkedExisting]).toEqual(['authExisting', true]);
    expect(read('users', 'ph1')).toBeUndefined();
    expect(read('users', 'authExisting')).toMatchObject({ role: 'TEAM_LEAD', isActive: true, mustChangePassword: true });
    expect(read('organizations', 'teamA1').leaderId).toBe('authExisting');
  });

  it('종전 제한은 그대로다 — 거절되면 사용자 문서도 책임자 지정도 로그인 계정도 그대로', async () => {
    // ① 이미 로그인한 적이 있는 계정의 이메일 — HR 관리자는 연결할 수 없다(남의 비밀번호 초기화가 된다)
    pendingLead();
    seedAuthUser('authUsed', { email: EMAIL, metadata: { lastSignInTime: 'Mon, 04 Jan 2027 00:00:00 GMT' } });
    expect((await link('admin', 'ph1')).status).toBe(403);
    expect(authUserOf('authUsed').passwordSet).toBeUndefined();
    expect(read('users', 'authUsed')).toBeUndefined();
    expect(read('organizations', 'teamA1').leaderId).toBe('ph1');
    // ② 활성화된 적이 있는 문서 · HR 마스터 표시가 있는 대기 문서(HR 관리자가 처리) · HR 권한이 없는 사람
    start();
    pendingLead({ wasActivated: true });
    expect((await link('master', 'ph1')).status).toBe(409);
    pendingLead({ isHrMaster: true });
    expect((await link('admin', 'ph1')).status).toBe(403);
    pendingLead();
    expect((await link('a1', 'ph1')).status).toBe(403);
    expect((await link('master', 'noSuchDoc')).status).toBe(404);
    expect(read('users', 'ph1')).toMatchObject({ role: 'TEAM_LEAD', isActive: false });
    expect(read('organizations', 'teamA1').leaderId).toBe('ph1');
    expect(readAll('users').filter(u => u.email === EMAIL).map(u => u.id)).toEqual(['ph1']);
    expect(readAll('auditLogs')).toEqual([]);
  });

  it('HR 권한·최고관리자·조회 권한이 걸린 대기 계정은 HR 마스터만 직접 등록한다 — 비밀번호 초기화·삭제와 같은 기준', async () => {
    // 직접 등록은 요청자가 초기 비밀번호를 아는 로그인 계정을 만드는 일이다. HR 관리자가 이런 계정을 등록하면 그 계정으로 로그인할 수 있게 된다.
    //  표시 값은 '없음·false' 가 아니면 모두 해당 계정으로 본다(true 가 아닌 값으로 검사를 비켜 가지 못하게)
    const masterOnly = [{ isHrMaster: true }, { isHrAdmin: true }, { isCeoViewer: true }, { role: 'CEO' }, { role: 'HR_ADMIN' },
      { isHrAdmin: 'yes' }, { isCeoViewer: 1 }, { isHrAdmin: 0 }, { isHrMaster: '' }];
    for (const extra of masterOnly) {
      const tag = JSON.stringify(extra);
      // HR 관리자 — 로그인 계정을 만들기 전에 거절한다. 있던 로그인 계정도 건드리지 않는다
      for (const existingLogin of [false, true]) {
        start();
        pendingLead(extra);
        if (existingLogin) seedAuthUser('authExisting', { email: EMAIL, metadata: {}, disabled: true });
        const r = await link('admin', 'ph1');
        expect([tag, existingLogin, r.status, r.body.password]).toEqual([tag, existingLogin, 403, undefined]);
        expect([tag, existingLogin, hasAuthUser('auth_1'), existingLogin ? authUserOf('authExisting').passwordSet : undefined, existingLogin ? authUserOf('authExisting').disabled : true])
          .toEqual([tag, existingLogin, false, undefined, true]);
        expect([tag, read('users', 'ph1').isActive, read('organizations', 'teamA1').leaderId, readAll('auditLogs').length]).toEqual([tag, false, 'ph1', 0]);
      }
      // HR 마스터 — 등록한다. 대기 계정의 값은 그대로 옮겨진다(HR 권한 부여는 HR 마스터의 일이다)
      start();
      pendingLead(extra);
      const m = await link('master', 'ph1');
      expect([tag, m.status]).toEqual([tag, 200]);
      expect([tag, read('users', m.body.uid)]).toEqual([tag, expect.objectContaining({ ...extra, isActive: true, mustChangePassword: true })]);
    }
    // 표시가 없거나 정확히 false·null 인 대기 계정은 종전대로 HR 관리자가 등록한다
    for (const extra of [{}, { isHrAdmin: false }, { isCeoViewer: null }, { isHrMaster: false, isHrAdmin: false, isCeoViewer: false }]) {
      start();
      pendingLead(extra);
      const r = await link('admin', 'ph1');
      expect([JSON.stringify(extra), r.status, read('organizations', 'teamA1').leaderId]).toEqual([JSON.stringify(extra), 200, r.body.uid]);
    }
  });

  it('직접 등록은 감사 로그에 남는다 — 누가 등록했는지, 옮겨진 책임자 지정까지(비밀번호는 남기지 않는다)', async () => {
    seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'ph1' });          // 겸직 — 두 조직의 책임자
    pendingLead();
    const r = await link('admin', 'ph1');
    expect(r.status).toBe(200);
    const logs = readAll('auditLogs');
    expect(logs.map(l => [l.action, l.actorId, l.targetId, l.targetName])).toEqual([['USER_REGISTER', 'admin', r.body.uid, '새팀장']]);
    for (const part of ['HR 관리자 직접 등록', EMAIL, '역할 TEAM_LEAD', '로그인 계정 새로 만듦', '책임자 지정 옮김: A1팀, X팀']) expect(logs[0].details).toContain(part);
    expect(text(logs)).not.toContain('test-only');                              // 초기 비밀번호 값은 기록에 남기지 않는다
    // 책임자 지정이 없는 사람 · 있던 로그인 계정에 연결하는 경우
    seedAll();
    pendingLead({ role: 'MEMBER' });
    seedAuthUser('authExisting', { email: EMAIL, metadata: {} });
    expect((await link('master', 'ph1')).status).toBe(200);
    const [log, ...more] = readAll('auditLogs');
    expect([more.length, log.actorId, log.targetId]).toEqual([0, 'master', 'authExisting']);
    for (const part of ['HR 마스터 직접 등록', '있던 로그인 계정에 연결']) expect(log.details).toContain(part);
    expect(log.details).not.toContain('책임자 지정');
    expect(text(log)).not.toContain('test-only');
  });

  it('활성 표시 칸이 없거나 false 가 아닌 문서는 초대 대기 문서가 아니다 — 로그인 계정을 만들지도, 있던 로그인 계정을 건드리지도 않는다', async () => {
    // 로그인·보안 규칙·초대 수락과 같은 기준: "정확히 false 가 아니면 활성 계정"
    const flags = [['칸 없음', {}], ['null', { isActive: null }], ['true', { isActive: true }], ['글자', { isActive: 'false' }], ['0', { isActive: 0 }],
      ['비활성화된 계정', { isActive: false, wasActivated: true }]];
    for (const [label, flag] of flags) {
      for (const existingLogin of [false, true]) {
        start();
        seed('users', 'ph1', { email: EMAIL, name: '새팀장', role: 'TEAM_LEAD', organizationId: 'teamA1', position: '팀장', ...flag });
        // 같은 이메일의 로그인 계정이 이미 있는 경우(관리자가 막아 둔 로그인 포함) — 거절은 로그인 계정에 손대기 전에 한다
        if (existingLogin) seedAuthUser('authExisting', { email: EMAIL, metadata: {}, disabled: true });
        const tag = `${label}/${existingLogin ? '있던 로그인 계정' : '로그인 계정 없음'}`;
        expect([tag, (await link('master', 'ph1')).status]).toEqual([tag, 409]);
        expect([tag, readAll('users').filter(u => u.email === EMAIL).map(u => u.id)]).toEqual([tag, ['ph1']]);
        expect([tag, read('organizations', 'teamA1').leaderId, hasAuthUser('auth_1'), readAll('auditLogs').length]).toEqual([tag, 'ph1', false, 0]);
        if (existingLogin) {
          // 비밀번호를 초기화하지도, 막아 둔 로그인을 풀지도 않는다
          expect([tag, authUserOf('authExisting').passwordSet, authUserOf('authExisting').disabled]).toEqual([tag, undefined, true]);
        }
      }
    }
  });

  it('로그인 계정을 만드는 사이에 사용자 정보가 바뀌면 옮기지 않는다 — 확인과 옮기기를 한 번에 한다', async () => {
    // 옮기지 못한 요청 — 사용자 문서·책임자 지정은 그대로다.
    //  이번 요청이 만든 로그인 계정은 지우지 않는다(종전과 같다. 지우면 드문 겹침에서 정상 등록된 사람의 로그인 계정이 지워질 수 있다).
    //  대신 이 요청이 로그인 계정을 건드린 사실(새로 만듦·비밀번호 초기화)을 감사 로그에 남긴다 — 기록은 한 줄이고 비밀번호 값은 없다
    const refusedLog = (label, loginId, touched) => {
      const logs = readAll('auditLogs');
      expect([label, logs.map(l => [l.action, l.targetId])]).toEqual([label, [['PASSWORD_RESET', loginId]]]);
      expect([label, logs[0].details.includes('등록하지 않음'), logs[0].details.includes(touched), text(logs).includes('test-only')]).toEqual([label, true, true, false]);
    };
    const untouched = (label, actor = 'master') => {
      expect([label, readAll('users').filter(u => u.id !== 'ph1' && u.email === EMAIL).map(u => u.id)]).toEqual([label, []]);
      expect([label, read('organizations', 'teamA1').leaderId, hasAuthUser('auth_1')]).toEqual([label, 'ph1', true]);
      refusedLog(label, 'auth_1', '로그인 계정을 초기 비밀번호로 새로 만듦');
      expect([label, readAll('auditLogs')[0].actorId, readAll('auditLogs')[0].actorName]).toEqual([label, actor, `이름-${actor}`]);
    };
    // ① 그 사이 대기 문서가 지워졌다(등록 취소) — 지워진 사람의 계정을 되살리지 않는다
    pendingLead();
    setAuthHook(() => unseed('users', 'ph1'));
    const gone = await link('master', 'ph1');
    expect([gone.status, gone.body.password, gone.body.error.includes('바뀌었습니다'), gone.body.error.includes('만들어진 채 남아')]).toEqual([409, undefined, true, true]);
    untouched('지워짐');
    //    다시 등록 대기로 올리고 직접 등록하면 남아 있던 로그인 계정에 연결된다(HR 관리자도 — 로그인한 적이 없는 계정이다)
    setAuthHook(null);
    pendingLead();
    const again = await link('admin', 'ph1');
    expect([again.status, again.body.uid, again.body.linkedExisting]).toEqual([200, 'auth_1', true]);
    expect([read('organizations', 'teamA1').leaderId, read('users', 'ph1'), read('users', 'auth_1').isActive]).toEqual(['auth_1', undefined, true]);
    expect(readAll('auditLogs').map(l => l.action).sort()).toEqual(['PASSWORD_RESET', 'USER_REGISTER']);
    // ② 그 사이 HR 권한 표시·조회 권한 표시·최고관리자 역할이 붙었다 — HR 관리자의 요청이면 옮기지 않는다(HR 마스터의 요청이면 옮긴다)
    for (const change of [{ isHrMaster: true }, { role: 'CEO' }, { isHrAdmin: true }, { isCeoViewer: true }, { role: 'HR_ADMIN' }]) {
      start();
      pendingLead();
      setAuthHook(() => pendingLead(change));
      expect([change, (await link('admin', 'ph1')).status]).toEqual([change, 409]);
      untouched(JSON.stringify(change), 'admin');
      expect(read('users', 'ph1')).toMatchObject({ isActive: false, ...change });
    }
    for (const change of [{ isHrMaster: true }, { isHrAdmin: true }]) {
      start();
      pendingLead();
      setAuthHook(() => pendingLead(change));
      expect([change, (await link('master', 'ph1')).status]).toEqual([change, 200]);
    }
    // ③ 그 사이 이메일이 바뀌었거나 활성 계정이 되었다 — 로그인 계정은 처음 확인한 이메일로 만들었으므로 옮기지 않는다
    //    (활성 표시 칸이 지워진 경우도 같다 — "정확히 false 가 아니면 활성")
    const noFlag = () => seed('users', 'ph1', { email: EMAIL, name: '새팀장', role: 'TEAM_LEAD', organizationId: 'teamA1', position: '팀장' });
    for (const [label, change] of [['이메일 변경', () => pendingLead({ email: 'changed@example.test' })], ['활성 계정이 됨', () => pendingLead({ isActive: true })],
      ['활성화 이력', () => pendingLead({ wasActivated: true })], ['활성 표시 칸 없음', noFlag]]) {
      start();
      pendingLead();
      setAuthHook(change);
      expect([label, (await link('master', 'ph1')).status]).toEqual([label, 409]);
      expect([label, read('organizations', 'teamA1').leaderId, hasAuthUser('auth_1')]).toEqual([label, 'ph1', true]);
      expect([label, readAll('users').filter(u => u.id.startsWith('auth_')).length]).toEqual([label, 0]);
      refusedLog(label, 'auth_1', '새로 만듦');
    }
    //    원래 있던 로그인 계정에 연결하던 경우도 같다 — 로그인 계정은 남고 사용자 문서는 생기지 않는다.
    //    그 로그인 계정의 비밀번호는 이 요청이 이미 초기화했으므로, 그 사실을 요청자에게 알리고 감사 로그에 남긴다
    start();
    pendingLead();
    seedAuthUser('authExisting', { email: EMAIL, metadata: {} });
    setAuthHook(() => unseed('users', 'ph1'));
    const linked = await link('master', 'ph1');
    expect([linked.status, linked.body.error.includes('바뀌었습니다'), linked.body.error.includes('초기 비밀번호로 바뀐 상태')]).toEqual([409, true, true]);
    expect([hasAuthUser('authExisting'), authUserOf('authExisting').passwordSet, read('users', 'authExisting'), read('organizations', 'teamA1').leaderId]).toEqual([true, true, undefined, 'ph1']);
    refusedLog('있던 로그인 계정', 'authExisting', '비밀번호를 초기 비밀번호로 초기화함');
    // ⑤ 그 사이 조직의 책임자가 다른 사람으로 바뀌었다 — 바뀐 지정은 건드리지 않는다(그때도 대기 문서를 가리키는 조직만 옮긴다)
    start();
    seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'ph1' });
    pendingLead();
    setAuthHook(() => seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'leadX' }));
    const r = await link('master', 'ph1');
    expect(r.status).toBe(200);
    expect([read('organizations', 'teamA1').leaderId, read('organizations', 'teamX').leaderId]).toEqual([r.body.uid, 'leadX']);
    expect(readAll('auditLogs')[0].details).toContain('책임자 지정 옮김: A1팀');
    expect(readAll('auditLogs')[0].details).not.toContain('X팀');
  });

  it('그 사이 같은 이메일의 계정이 먼저 등록됐으면 덮어쓰지 않는다 — 이미 바뀐 비밀번호에 맞춰 표시와 기록만 남긴다', async () => {
    const first = { email: EMAIL, name: '먼저 가입', role: 'MEMBER', organizationId: 'teamA2', isActive: true, wasActivated: true };
    const cases = [
      // [상황, 있던 로그인 계정인가, 그 사이 일어난 일]
      ['초대 수락이 먼저 끝남(대기 문서도 정리됨)', true, uid => { seed('users', uid, first); unseed('users', 'ph1'); }],
      ['같은 이메일의 다른 대기 문서로 가입(이 대기 문서는 남음)', true, uid => seed('users', uid, first)],
      ['새로 만든 로그인 계정에 사용자 문서가 생김', false, uid => { seed('users', uid, first); unseed('users', 'ph1'); }],
    ];
    for (const actor of ['master', 'admin']) {
      for (const [label, existingLogin, meanwhile] of cases) {
        start();
        pendingLead();
        if (existingLogin) seedAuthUser('authExisting', { email: EMAIL, metadata: {} });
        const loginId = existingLogin ? 'authExisting' : 'auth_1';
        setAuthHook(({ uid }) => meanwhile(uid));
        const r = await link(actor, 'ph1');
        const tag = `${actor}/${label}`;
        expect([tag, r.status, r.body.password]).toEqual([tag, 409, undefined]);
        expect([tag, r.body.error.includes('먼저 등록'), r.body.error.includes('test-only')]).toEqual([tag, true, false]);
        // 먼저 등록된 사람의 사용자 문서는 그대로다 — 대기 문서의 값(팀장 역할·A1팀)으로 바뀌지 않는다. 책임자 지정도 옮기지 않는다
        expect([tag, read('users', loginId)]).toEqual([tag, expect.objectContaining({ name: '먼저 가입', role: 'MEMBER', organizationId: 'teamA2', isActive: true })]);
        expect([tag, read('organizations', 'teamA1').leaderId, hasAuthUser(loginId)]).toEqual([tag, 'ph1', true]);
        // 이 요청이 그 로그인 계정의 비밀번호를 초기 비밀번호로 바꿨다 — 첫 로그인 때 바꾸도록 표시하고 기록을 남긴다
        expect([tag, authUserOf(loginId).passwordSet, read('users', loginId).mustChangePassword]).toEqual([tag, true, true]);
        const logs = readAll('auditLogs');
        expect([tag, logs.map(l => [l.action, l.actorId, l.targetId, l.targetName])]).toEqual([tag, [['PASSWORD_RESET', actor, loginId, '먼저 가입']]]);
        expect([tag, logs[0].details.includes('먼저 등록'), text(logs).includes('test-only')]).toEqual([tag, true, false]);
        expect([tag, logs[0].details.includes(existingLogin ? '비밀번호를 초기 비밀번호로 초기화함' : '로그인 계정을 초기 비밀번호로 새로 만듦')]).toEqual([tag, true]);
      }
    }
  });

  it('저장이 반영된 뒤 같은 처리가 한 번 더 실행돼도 결과가 같다 — 두 번 쓰지 않고, 등록된 사람의 로그인 계정을 건드리지 않는다', async () => {
    // 실제 서버 라이브러리는 저장이 반영됐는데 응답을 받지 못하면(시간 초과 등) 같은 처리를 처음부터 다시 실행한다
    seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'ph1' });
    pendingLead();
    setTxRerun(true);
    const r = await link('admin', 'ph1');
    expect([r.status, r.body.uid, r.body.linkedExisting]).toEqual([200, 'auth_1', false]);
    expect(read('users', 'auth_1')).toMatchObject({ role: 'TEAM_LEAD', organizationId: 'teamA1', isActive: true, mustChangePassword: true });
    expect([read('users', 'ph1'), hasAuthUser('auth_1'), read('organizations', 'teamA1').leaderId, read('organizations', 'teamX').leaderId])
      .toEqual([undefined, true, 'auth_1', 'auth_1']);
    const logs = readAll('auditLogs');
    expect(logs.map(l => [l.action, l.actorId, l.actorName, l.targetId])).toEqual([['USER_REGISTER', 'admin', '이름-admin', 'auth_1']]);
    expect(logs[0].details).toContain('책임자 지정 옮김: A1팀, X팀');
    // 먼저 등록된 계정을 만난 경우도 같다 — 표시와 기록을 한 번만 남긴다
    start();
    pendingLead();
    seedAuthUser('authExisting', { email: EMAIL, metadata: {} });
    setAuthHook(({ uid }) => { seed('users', uid, { email: EMAIL, name: '먼저 가입', role: 'MEMBER', organizationId: 'teamA2', isActive: true, wasActivated: true }); unseed('users', 'ph1'); });
    setTxRerun(true);
    const taken = await link('master', 'ph1');
    expect([taken.status, taken.body.error.includes('먼저 등록')]).toEqual([409, true]);
    expect(readAll('auditLogs').map(l => l.action)).toEqual(['PASSWORD_RESET']);
    expect([read('users', 'authExisting').role, hasAuthUser('authExisting')]).toEqual(['MEMBER', true]);
    // 대기 정보가 바뀌어 거절된 경우도 같다 — 같은 안내로 답하고 기록은 한 번만 남긴다
    start();
    pendingLead();
    setAuthHook(() => unseed('users', 'ph1'));
    setTxRerun(true);
    const changed = await link('master', 'ph1');
    expect([changed.status, changed.body.error.includes('바뀌었습니다'), changed.body.error.includes('먼저 등록')]).toEqual([409, true, false]);
    expect(readAll('auditLogs').map(l => [l.action, l.targetId])).toEqual([['PASSWORD_RESET', 'auth_1']]);
    expect([hasAuthUser('auth_1'), read('users', 'auth_1'), read('organizations', 'teamA1').leaderId]).toEqual([true, undefined, 'ph1']);
  });

  it('대기 문서가 로그인 계정 id 로 만들어져 있던 경우(옛 자료) — 문서를 지우지 않고 그 자리에서 활성화한다(HR 마스터만)', async () => {
    const own = (extra = {}) => seed('users', 'authSame', { email: EMAIL, name: '옛대기', role: 'TEAM_LEAD', organizationId: 'teamA1', position: '팀장', isActive: false, ...extra });
    const begin = () => { seedAll(); seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'authSame' }); own(); seedAuthUser('authSame', { email: EMAIL, metadata: {} }); };
    // HR 관리자는 로그인 계정 id 로 된 문서를 등록할 수 없다(남의 비밀번호 초기화가 된다) — 종전과 같다
    begin();
    expect((await link('admin', 'authSame')).status).toBe(403);
    expect([read('users', 'authSame').isActive, authUserOf('authSame').passwordSet, readAll('auditLogs').length]).toEqual([false, undefined, 0]);
    // HR 마스터 — 같은 문서를 활성화한다. 문서 id 가 그대로라 책임자 지정도 그대로다
    for (const rerun of [false, true]) {
      begin();
      setTxRerun(rerun);
      const r = await link('master', 'authSame');
      expect([rerun, r.status, r.body.uid, r.body.linkedExisting]).toEqual([rerun, 200, 'authSame', true]);
      expect([rerun, read('users', 'authSame')]).toEqual([rerun, expect.objectContaining({ name: '옛대기', role: 'TEAM_LEAD', isActive: true, wasActivated: true, mustChangePassword: true })]);
      expect([rerun, read('organizations', 'teamA1').leaderId, hasAuthUser('authSame')]).toEqual([rerun, 'authSame', true]);
      const logs = readAll('auditLogs');
      expect([rerun, logs.map(l => [l.action, l.actorId, l.targetId])]).toEqual([rerun, [['USER_REGISTER', 'master', 'authSame']]]);
      expect([rerun, logs[0].details.includes('있던 로그인 계정에 연결'), logs[0].details.includes('책임자 지정')]).toEqual([rerun, true, false]);
    }
    // 그 사이 그 문서가 활성 계정이 됐다(옛 초대의 수락이 먼저 끝남) — 덮어쓰지 않고, 이미 바뀐 비밀번호에 맞춰 표시와 기록만 남긴다
    for (const rerun of [false, true]) {
      begin();
      setAuthHook(() => own({ isActive: true, wasActivated: true, name: '먼저 가입', role: 'MEMBER', organizationId: 'teamA2' }));
      setTxRerun(rerun);
      const t = await link('master', 'authSame');
      expect([rerun, t.status, t.body.password, t.body.error.includes('먼저 등록')]).toEqual([rerun, 409, undefined, true]);
      expect([rerun, read('users', 'authSame')]).toEqual([rerun, expect.objectContaining({ name: '먼저 가입', role: 'MEMBER', organizationId: 'teamA2', isActive: true, mustChangePassword: true })]);
      expect([rerun, readAll('auditLogs').map(l => [l.action, l.targetId, l.targetName])]).toEqual([rerun, [['PASSWORD_RESET', 'authSame', '먼저 가입']]]);
    }
    // 그 사이 그 문서가 지워졌다 — 되살리지 않는다. 비밀번호가 바뀐 기록은 남는다
    begin();
    setAuthHook(() => unseed('users', 'authSame'));
    const c = await link('master', 'authSame');
    expect([c.status, c.body.error.includes('바뀌었습니다'), read('users', 'authSame'), hasAuthUser('authSame')]).toEqual([409, true, undefined, true]);
    expect(readAll('auditLogs').map(l => [l.action, l.targetId, l.details.includes('비밀번호를 초기 비밀번호로 초기화함')])).toEqual([['PASSWORD_RESET', 'authSame', true]]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe('⑨ 추천(의견)은 쓴 사람만 고치고 회수한다 — 같은 칸을 쓸 수 있는 평가자가 둘일 때', () => {
  beforeEach(() => seedAll());

  const P = id => personList().find(x => x.id === id);
  /** 제출 전 상태의 평가 문서 */
  const fresh = (uid, extra = {}) => seed('individualEvaluations', `ev_${uid}`, {
    userId: uid, organizationId: USER[uid].organizationId, cycleYear: YEAR, status: 'SELF_SUBMITTED', ...extra,
  });
  /** author 가 1차 추천(B)을 써 둔 평가 문서 */
  const byLead = (uid, author, extra = {}) => fresh(uid, {
    status: 'LEAD_REVIEWED', leadGrade: 'B', leadComment: `CMT-LEAD-${author}`, leadSubmittedBy: author, leadSubmittedAt: Timestamp.now(), ...extra,
  });
  const doc = uid => read('individualEvaluations', `ev_${uid}`);
  const logs = () => readAll('auditLogs');
  /** 본부 위에 본부를 하나 더 둔다 — 팀원의 2차(본부장) 의견 자격자가 둘이 된다(hqHead · hqTopHead) */
  const nestHq = () => {
    seed('organizations', 'hqTop', { name: '상위본부', type: 'HEADQUARTERS', parentId: 'divA', leaderId: 'hqTopHead' });
    seed('organizations', 'hqA', { ...ORG.hqA, parentId: 'hqTop' });
    seed('users', 'hqTopHead', { isActive: true, name: '이름-hqTopHead', role: 'TEAM_LEAD', organizationId: 'hqTop' });
  };

  it('전제 — 팀원의 1차 추천은 팀장과 차순위 임원이, 팀장의 1차 추천은 본부장과 차순위 임원이 함께 쓸 수 있다', () => {
    expect([ctxOf('leadA1').opinionKindFor(P('a1')), ctxOf('execSub').opinionKindFor(P('a1')), ctxOf('hqHead').opinionKindFor(P('a1'))]).toEqual(['LEAD', 'LEAD', 'HQ']);
    expect([ctxOf('hqHead').opinionKindFor(P('leadA1')), ctxOf('execSub').opinionKindFor(P('leadA1'))]).toEqual(['LEAD', 'LEAD']);
  });

  it('다른 평가자가 써 둔 1차 추천은 덮어쓰지도 회수하지도 못한다 — 문서도 감사 로그도 그대로', async () => {
    for (const [author, other, target] of [['leadA1', 'execSub', 'a1'], ['execSub', 'leadA1', 'a1'], ['hqHead', 'execSub', 'leadA1'], ['execSub', 'hqHead', 'leadA1']]) {
      const tag = `${author}→${target}, ${other}`;
      seedAll();
      byLead(target, author);
      const before = doc(target);
      const w = await grade(other, { op: 'opinion', userId: target, grade: 'A', comment: 'CMT-OVERWRITE' });
      expect([tag, w.status, w.body.error]).toEqual([tag, 409, `이름-${author}님이 작성한 추천입니다. 작성한 사람만 수정·회수할 수 있습니다.`]);
      const d = await grade(other, { op: 'withdrawOpinion', userId: target });
      expect([tag, d.status, d.body.error]).toEqual([tag, 409, `이름-${author}님이 작성한 추천입니다. 작성한 사람만 수정·회수할 수 있습니다.`]);
      expect([tag, doc(target)]).toEqual([tag, before]);
      expect([tag, logs()]).toEqual([tag, []]);
      // 쓴 사람은 종전대로 고치고 회수한다
      expect([tag, (await grade(author, { op: 'opinion', userId: target, grade: 'A', comment: 'CMT-EDIT' })).status]).toEqual([tag, 200]);
      expect([tag, doc(target)]).toEqual([tag, expect.objectContaining({ leadGrade: 'A', leadComment: 'CMT-EDIT', leadSubmittedBy: author })]);
      expect([tag, (await grade(author, { op: 'withdrawOpinion', userId: target })).status]).toEqual([tag, 200]);
      expect([tag, doc(target).leadSubmittedBy, doc(target).leadGrade]).toEqual([tag, undefined, undefined]);
      // 비워진 칸은 다른 자격자도 쓸 수 있다(먼저 쓴 사람의 것이 된다)
      expect([tag, (await grade(other, { op: 'opinion', userId: target, grade: 'C', comment: 'CMT-NEW' })).status]).toEqual([tag, 200]);
      expect([tag, doc(target)]).toEqual([tag, expect.objectContaining({ leadGrade: 'C', leadSubmittedBy: other })]);
      expect([tag, (await grade(author, { op: 'opinion', userId: target, grade: 'E', comment: 'CMT-BACK' })).status]).toEqual([tag, 409]);
    }
  });

  it('2차(본부장) 의견도 같다 — 2차 의견 자격자가 둘이면 쓴 사람만', async () => {
    for (const [author, other] of [['hqHead', 'hqTopHead'], ['hqTopHead', 'hqHead']]) {
      seedAll();
      nestHq();
      byLead('a1', 'leadA1', { status: 'HQ_REVIEWED', hqGrade: 'A', hqComment: `CMT-HQ-${author}`, hqReviewedBy: author, hqReviewedAt: Timestamp.now() });
      const before = doc('a1');
      const w = await grade(other, { op: 'opinion', userId: 'a1', grade: 'C', comment: 'CMT-OVERWRITE' });
      expect([author, w.status, w.body.error]).toEqual([author, 409, `이름-${author}님이 작성한 추천입니다. 작성한 사람만 수정·회수할 수 있습니다.`]);
      expect([author, (await grade(other, { op: 'withdrawOpinion', userId: 'a1' })).status]).toEqual([author, 409]);
      expect([author, doc('a1'), logs()]).toEqual([author, before, []]);
      // 1차 추천을 쓴 팀장의 칸은 별개다 — 2차 의견을 누가 썼는지와 무관하게 팀장 것 그대로
      expect(doc('a1')).toMatchObject({ leadGrade: 'B', leadSubmittedBy: 'leadA1' });
      expect([author, (await grade(author, { op: 'opinion', userId: 'a1', grade: 'C', comment: 'CMT-EDIT' })).status]).toEqual([author, 200]);
      expect(doc('a1')).toMatchObject({ hqGrade: 'C', hqComment: 'CMT-EDIT', hqReviewedBy: author, leadGrade: 'B', leadSubmittedBy: 'leadA1' });
      expect([author, (await grade(author, { op: 'withdrawOpinion', userId: 'a1' })).status]).toEqual([author, 200]);
      expect(doc('a1')).toMatchObject({ status: 'LEAD_REVIEWED', leadGrade: 'B', leadSubmittedBy: 'leadA1' });
      expect(doc('a1').hqReviewedBy).toBeUndefined();
    }
  });

  it('쓴 사람이 더는 그 칸을 쓸 수 없으면 지금의 자격자가 이어받는다 — 누구의 추천이었는지 기록에 남는다', async () => {
    // ① 팀의 책임자가 바뀌었다 — 전임 팀장(leadA1)은 그 팀에 소속만 된 계정이 된다
    seedAll();
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'rlLead' });
    byLead('a1', 'leadA1');
    expect((await grade('rlLead', { op: 'opinion', userId: 'a1', grade: 'B', comment: 'CMT-TAKEOVER' })).status).toBe(200);
    expect(doc('a1')).toMatchObject({ leadGrade: 'B', leadComment: 'CMT-TAKEOVER', leadSubmittedBy: 'rlLead', status: 'LEAD_REVIEWED' });
    expect(logs().map(l => [l.action, l.actorId, l.targetId, l.details])).toEqual([['EVAL_GRADE_CHANGE', 'rlLead', 'a1',
      `${YEAR}년 평가 / 팀장 의견 글 수정 (leadGrade: B 유지) · 작성자 변경: 이름-leadA1 → 이름-rlLead (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]]);
    // 전임 팀장은 이제 그 팀원의 추천을 쓸 수 없다(권한 자체가 없다)
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'E', comment: 'x' })).status).toBe(403);

    // ② 쓴 사람이 비활성화됐다 — 같은 칸을 쓸 수 있는 다른 자격자(차순위 임원)가 이어받아 회수한다
    seedAll({ users: { leadA1: { ...USER.leadA1, isActive: false } } });
    byLead('a1', 'leadA1');
    expect((await grade('execSub', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect([doc('a1').status, doc('a1').leadSubmittedBy, doc('a1').leadGrade]).toEqual(['SELF_SUBMITTED', undefined, undefined]);
    expect(logs().map(l => [l.actorId, l.details])).toEqual([['execSub',
      `${YEAR}년 평가 / 팀장 의견 회수 (leadGrade: B → ∅) · 작성자 이름-leadA1(지금 이 추천을 쓸 자격이 없음)의 의견을 이름-execSub 이(가) 회수`]]);

    // ③ 쓴 사람의 계정이 없다(삭제) — 등급을 바꾸며 이어받는다. 이름을 알 수 없으면 누구의 추천이었는지 계정 id 로 남긴다
    seedAll();
    byLead('a1', 'goneLead');
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'CMT-NEW' })).status).toBe(200);
    expect(doc('a1')).toMatchObject({ leadGrade: 'A', leadSubmittedBy: 'leadA1' });
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / leadGrade: B → A · 작성자 변경: 사용자 정보 없는 계정 goneLead → 이름-leadA1 (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);
    //    회수도 같다. 이름 칸이 비어 있는 계정도 id 로 남긴다
    seedAll();
    byLead('a1', 'goneLead');
    expect((await grade('leadA1', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / 팀장 의견 회수 (leadGrade: B → ∅) · 작성자 사용자 정보 없는 계정 goneLead(지금 이 추천을 쓸 자격이 없음)의 의견을 이름-leadA1 이(가) 회수`]);
    seedAll({ users: { noName: { role: 'MEMBER', organizationId: 'teamX', name: '' } } });
    byLead('a1', 'noName');
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'B', comment: 'CMT-NEW' })).status).toBe(200);
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / 팀장 의견 글 수정 (leadGrade: B 유지) · 작성자 변경: 사용자 정보 없는 계정 noName → 이름-leadA1 (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);

    // ④ 2차 의견 — 본부장이 바뀌었다(전임 본부장은 본부에 소속만 된 계정). 새 본부장이 이어받는다
    seedAll();
    seed('organizations', 'hqA', { ...ORG.hqA, leaderId: 'hqRlLead' });
    byLead('a1', 'leadA1', { status: 'HQ_REVIEWED', hqGrade: 'A', hqComment: 'CMT-HQ-OLD', hqReviewedBy: 'hqHead', hqReviewedAt: Timestamp.now() });
    expect((await grade('hqRlLead', { op: 'opinion', userId: 'a1', grade: 'C', comment: 'CMT-HQ-NEW' })).status).toBe(200);
    expect(doc('a1')).toMatchObject({ hqGrade: 'C', hqReviewedBy: 'hqRlLead', leadSubmittedBy: 'leadA1' });
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / hqGrade: A → C · 작성자 변경: 이름-hqHead → 이름-hqRlLead (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);

    // ⑤ 2차 의견 회수 — 새 본부장이 전임 본부장의 의견을 회수한다. 팀장의 1차 추천은 그대로 남는다
    seedAll();
    seed('organizations', 'hqA', { ...ORG.hqA, leaderId: 'hqRlLead' });
    byLead('a1', 'leadA1', { status: 'HQ_REVIEWED', hqGrade: 'A', hqComment: 'CMT-HQ-OLD', hqReviewedBy: 'hqHead', hqReviewedAt: Timestamp.now() });
    expect((await grade('hqRlLead', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect(doc('a1')).toMatchObject({ status: 'LEAD_REVIEWED', leadGrade: 'B', leadSubmittedBy: 'leadA1' });
    expect([doc('a1').hqReviewedBy, doc('a1').hqGrade]).toEqual([undefined, undefined]);
    expect(logs().map(l => [l.actorId, l.details])).toEqual([['hqRlLead',
      `${YEAR}년 평가 / 본부장 의견 회수 (hqGrade: A → ∅) · 작성자 이름-hqHead(지금 이 추천을 쓸 자격이 없음)의 의견을 이름-hqRlLead 이(가) 회수`]]);

    // ⑥ 쓴 사람이 윗자리로 옮겼다 — 팀장이 본부장이 되면 같은 팀원의 2차 의견을 쓰는 자리가 된다(평가 권한은 그대로 있고, 1차 추천 칸만 아니다).
    //    1차 추천은 새 팀장이 이어받고, 전임 팀장은 본부장으로서 2차 의견을 따로 쓴다 — 기록 문구가 '평가 권한 없음'이 아닌 까닭이다
    const movedUp = orgList().map(o => (o.id === 'hqA' ? { ...o, leaderId: 'leadA1' } : o.id === 'teamA1' ? { ...o, leaderId: 'rlLead' } : o));
    expect(['LEAD', 'HQ'].map(k => opinionAuthorHolds(P('leadA1'), P('a1'), k, movedUp, personList()))).toEqual([false, true]);
    seedAll();
    seed('organizations', 'hqA', { ...ORG.hqA, leaderId: 'leadA1' });
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'rlLead' });
    byLead('a1', 'leadA1');
    expect((await grade('rlLead', { op: 'opinion', userId: 'a1', grade: 'C', comment: 'CMT-NEWLEAD' })).status).toBe(200);
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / leadGrade: B → C · 작성자 변경: 이름-leadA1 → 이름-rlLead (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'CMT-AS-HQ' })).body).toMatchObject({ kind: 'HQ' });
    expect(doc('a1')).toMatchObject({ status: 'HQ_REVIEWED', leadGrade: 'C', leadSubmittedBy: 'rlLead', hqGrade: 'A', hqReviewedBy: 'leadA1' });
  });

  it('감사 로그 — 등급 변경은 종전 형식 그대로이고, 등급은 두고 의견 글만 고쳐도 남는다(의견 글 자체는 남기지 않는다)', async () => {
    fresh('a1');
    for (const [g, c] of [['B', 'CMT-ONE'], ['A', 'CMT-ONE'], ['A', 'CMT-TWO'], ['A', 'CMT-TWO']]) {
      expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: g, comment: c })).status).toBe(200);
    }
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / leadGrade: ∅ → B`,
      `${YEAR}년 평가 / leadGrade: B → A`,
      `${YEAR}년 평가 / 팀장 의견 글 수정 (leadGrade: A 유지)`,
    ]);   // 네 번째(바뀐 것 없음)는 남기지 않는다
    expect((await grade('leadA1', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect(logs().map(l => l.details)[3]).toBe(`${YEAR}년 평가 / 팀장 의견 회수 (leadGrade: A → ∅)`);
    // 본부장 2차 의견도 같다
    byLead('a3', 'leadA2', { status: 'HQ_REVIEWED', hqGrade: 'A', hqComment: 'CMT-HQ1', hqReviewedBy: 'hqHead', hqReviewedAt: Timestamp.now() });
    expect((await grade('hqHead', { op: 'opinion', userId: 'a3', grade: 'A', comment: 'CMT-HQ2' })).status).toBe(200);
    expect(logs().map(l => l.details)[4]).toBe(`${YEAR}년 평가 / 본부장 의견 글 수정 (hqGrade: A 유지)`);
    expect(logs()).toHaveLength(5);
    expect(logs().every(l => l.action === 'EVAL_GRADE_CHANGE' && l.actorName.startsWith('이름-'))).toBe(true);
    expect(text(logs())).not.toContain('CMT-');
    // 의견 칸이 아예 없던 추천을 같은 등급·빈 의견으로 다시 내는 것은 바뀐 것이 없다 — 남기지 않는다
    fresh('a1', { status: 'LEAD_REVIEWED', leadGrade: 'C', leadSubmittedBy: 'leadA1' });
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'C' })).status).toBe(200);
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'C', comment: '' })).status).toBe(200);
    expect(logs()).toHaveLength(5);
  });

  it('저장이 반영된 뒤 같은 처리가 한 번 더 실행돼도 결과와 기록이 같다', async () => {
    // 의견 글만 수정 — 기록 한 건
    byLead('a1', 'leadA1');
    setTxRerun(true);
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'B', comment: 'CMT-RERUN' })).status).toBe(200);
    expect(logs().map(l => l.details)).toEqual([`${YEAR}년 평가 / 팀장 의견 글 수정 (leadGrade: B 유지)`]);
    // 이어받기 — 기록 한 건(두 번째 실행에서는 이미 내 추천이다)
    seedAll();
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'rlLead' });
    byLead('a1', 'leadA1');
    setTxRerun(true);
    expect((await grade('rlLead', { op: 'opinion', userId: 'a1', grade: 'C', comment: 'CMT-RERUN' })).status).toBe(200);
    expect(doc('a1')).toMatchObject({ leadGrade: 'C', leadSubmittedBy: 'rlLead' });
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / leadGrade: B → C · 작성자 변경: 이름-leadA1 → 이름-rlLead (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);
    // 거절 — 두 번 실행돼도 거절이고 문서·기록은 그대로
    seedAll();
    byLead('a1', 'leadA1');
    const before = doc('a1');
    setTxRerun(true);
    expect((await grade('execSub', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'CMT-RERUN' })).status).toBe(409);
    expect((await grade('execSub', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(409);
    expect([doc('a1'), logs()]).toEqual([before, []]);
  });

  it('표시범위 잠금으로 명단에서 빠진 계정도 쓴 사람이다 — 그 추천을 다른 자격자가 덮어쓰지 못하고, 거절 문구에 가려진 이름은 나오지 않는다', async () => {
    const tagged = { users: { leadA1: { ...USER.leadA1, viewTag: 'x' } } };
    const lockOn = () => seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [], viewScopeLocked: true });
    const BLOCKED = name => `${name}님이 작성한 추천입니다. 작성한 사람만 수정·회수할 수 있습니다.`;
    seedAll(tagged); lockOn();
    byLead('a1', 'leadA1');
    for (const body of [{ op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' }, { op: 'withdrawOpinion', userId: 'a1' }]) {
      const r = await grade('execSub', body);
      expect([body.op, r.status, r.body.error]).toEqual([body.op, 409, BLOCKED('다른 평가자')]);
      expect([body.op, text(r.body).includes('leadA1')]).toEqual([body.op, false]);
    }
    expect((await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' })).status).toBe(200);
    // 잠금이 꺼져 있으면 표시가 있어도, 잠금이 켜져 있어도 표시가 없으면 종전대로 이름을 알린다
    seedAll(tagged);
    byLead('a1', 'leadA1');
    expect((await grade('execSub', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' })).body.error).toBe(BLOCKED('이름-leadA1'));
    seedAll(); lockOn();
    byLead('a1', 'leadA1');
    expect((await grade('execSub', { op: 'withdrawOpinion', userId: 'a1' })).body.error).toBe(BLOCKED('이름-leadA1'));
    // 이름 칸이 비어 있는 작성자도 '다른 평가자'
    seedAll({ users: { leadA1: { ...USER.leadA1, name: '' } } });
    byLead('a1', 'leadA1');
    expect((await grade('execSub', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' })).body.error).toBe(BLOCKED('다른 평가자'));
    // 가려진 작성자가 자격을 잃어 이어받은 경우 — 감사 로그(HR 기록)에는 누구의 추천이었는지 그대로 남는다
    seedAll(tagged); lockOn();
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'rlLead' });
    byLead('a1', 'leadA1');
    expect((await grade('rlLead', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' })).status).toBe(200);
    expect(logs().map(l => l.details)).toEqual([
      `${YEAR}년 평가 / leadGrade: B → A · 작성자 변경: 이름-leadA1 → 이름-rlLead (종전 작성자는 지금 이 추천을 쓸 자격이 없음)`]);
  });

  it('잠금·순서 확인이 먼저다 — 확정된 평가, 팀장 추천 전의 2차 의견은 종전 문구로 거절된다', async () => {
    byLead('a1', 'leadA1', { status: 'EXEC_CONFIRMED', execGrade: 'A' });
    expect((await grade('execSub', { op: 'opinion', userId: 'a1', grade: 'A', comment: 'x' })).body.error).toBe('이미 최종 확정된 평가입니다.');
    nestHq();
    fresh('a1', { hqGrade: 'A', hqReviewedBy: 'hqHead' });   // 1차 추천 없이 2차 의견만 남은 문서
    expect((await grade('hqTopHead', { op: 'opinion', userId: 'a1', grade: 'B', comment: 'x' })).body.error).toBe('팀장 의견 제출이 먼저 필요합니다.');
  });

  it('쓴 사람의 자격은 요청자와 같은 함수로 본다(팀원평가 화면도 이 함수로 입력란을 잠근다)', () => {
    const holds = (author, target, kind) => opinionAuthorHolds(author ? P(author) : null, P(target), kind, orgList(), personList());
    expect([holds('leadA1', 'a1', 'LEAD'), holds('execSub', 'a1', 'LEAD'), holds('hqHead', 'a1', 'HQ'), holds('hqHead', 'leadA1', 'LEAD')]).toEqual([true, true, true, true]);
    // 칸이 다르거나, 범위 밖이거나, 권한이 없는 계정이거나, 작성자를 알 수 없으면 '쓸 수 없다'
    expect([holds('leadA1', 'a1', 'HQ'), holds('hqHead', 'a1', 'LEAD'), holds('leadA1', 'a3', 'LEAD'), holds('rlLead', 'a1', 'LEAD'), holds('a2', 'a1', 'LEAD'), holds(null, 'a1', 'LEAD')])
      .toEqual([false, false, false, false, false, false]);
  });
});

// ─────────────────────────────────────────────────────────────────────────
describe('⑩ 근태현황 — 본인 · 평가 라인 · HR · 최고관리자만', () => {
  /** 팀원·팀장 역할 전원의 그 해 근태 — 횟수는 사람마다 다르게(누구 것인지 값으로도 가려진다) */
  const attDoc = (uid, extra = {}) => {
    const n = SUBJECTS.indexOf(uid) + 1;
    return { userId: uid, organizationId: USER[uid].organizationId, year: YEAR, latenessCount: n, absenceCount: n * 10, updatedBy: 'master', updatedAt: Timestamp.now(), ...extra };
  };
  const seedAtt = (opts) => {
    seedAll(opts);
    SUBJECTS.forEach(uid => seed('attendances', `${uid}_${YEAR}`, attDoc(uid)));
  };
  beforeEach(() => seedAtt());

  const att = (uid, body = {}) => call(attendancePOST, uid, { year: YEAR, ...body });
  const list = async (uid, body) => (await att(uid, body)).body.docs ?? [];
  const one = async (uid, target, body = {}) => (await att(uid, { userId: target, ...body })).body.docs ?? [];
  const ALL = [...SUBJECTS].sort();
  const HQA = ['a1', 'a2', 'a3', 'admin', 'hqHead', 'hqRlLead', 'leadA1', 'leadA2', 'rlLead'];

  it('팀원은 자기 것만 받는다 — 같은 팀 동료·팀장 것도 받지 못한다', async () => {
    for (const uid of ['a1', 'a2', 'a3', 'b1', 'x1']) {
      expect([uid, who(await list(uid))]).toEqual([uid, [uid]]);
      for (const target of ALL.filter(t => t !== uid)) expect([uid, target, await one(uid, target)]).toEqual([uid, target, []]);
      expect([uid, who(await one(uid, uid))]).toEqual([uid, [uid]]);
    }
  });

  it('팀장·본부장·임원은 본인이 평가하는 조직의 근태만 받는다', async () => {
    const expected = {
      leadA1: ['a1', 'a2', 'leadA1', 'rlLead'],
      leadA2: ['a3', 'admin', 'leadA2'],
      hqHead: HQA,
      execA: [...HQA, 'divRlLead'].sort(),
      execSub: [...HQA, 'divRlLead'].sort(),       // 차순위 임원 — 소속 부문
      execB: ['b1', 'leadB1', 'master'],
      leadX: ['leadX', 'x1'],
    };
    for (const [uid, want] of Object.entries(expected)) {
      expect([uid, who(await list(uid))]).toEqual([uid, want]);
      // 한 건씩 물어도 같다 — 범위 안은 받고 범위 밖은 빈 목록(없는 것과 구분되지 않는다)
      for (const target of ALL) {
        expect([uid, target, who(await one(uid, target))]).toEqual([uid, target, want.includes(target) ? [target] : []]);
      }
    }
  });

  it('범위는 자기평가·육성면담서와 같다 — 같은 사람에게 같은 대상이 내려간다', async () => {
    for (const uid of Object.keys(USER).filter(u => !['ceo', 'viewer', 'master', 'admin', 'leadB1'].includes(u))) {
      const got = who(await list(uid)).filter(t => FORM_OWNERS.includes(t));
      expect([uid, got]).toEqual([uid, who(await forms(uid, 'selfEvaluations', FORM_OWNERS))]);
      expect([uid, got]).toEqual([uid, who(await forms(uid, 'mentoringForms', FORM_OWNERS))]);
    }
  });

  it('HR 관리자·HR 마스터·최고관리자(조회 권한 계정 포함)는 전원 것을 받는다', async () => {
    for (const uid of ['master', 'admin', 'leadB1', 'ceo', 'viewer']) {
      expect([uid, who(await list(uid))]).toEqual([uid, ALL]);
      expect([uid, who(await one(uid, 'x1'))]).toEqual([uid, ['x1']]);
    }
    // 옛 역할값(HR_ADMIN)도 같다. 표시가 정확히 true 가 아니면 전체 열람이 아니다(보안 규칙과 같은 기준)
    seedAtt({ users: {
      legacy: { role: 'HR_ADMIN', organizationId: 'teamX' }, mOnly: { role: 'MEMBER', organizationId: 'teamX', isHrMaster: true },
      odd1: { role: 'MEMBER', organizationId: 'teamX', isHrAdmin: 'true' }, odd2: { role: 'MEMBER', organizationId: 'teamX', isHrMaster: 1 },
    } });
    expect(who(await list('legacy'))).toEqual(ALL);
    expect(who(await list('mOnly'))).toEqual(ALL);
    expect(await list('odd1')).toEqual([]);
    expect(await list('odd2')).toEqual([]);
  });

  it('역할만 있고 책임자가 아닌 계정은 자기 것만 — 책임자가 비어 있는 팀의 팀장 역할 계정은 그 팀 것을 받는다', async () => {
    for (const uid of ROLE_ONLY) {
      expect([uid, who(await list(uid))]).toEqual([uid, SUBJECTS.includes(uid) ? [uid] : []]);
      expect([uid, await one(uid, 'a1')]).toEqual([uid, []]);
    }
    seedAtt({ leaderless: ['teamA1'] });
    expect(who(await list('rlLead'))).toEqual(['a1', 'a2', 'leadA1', 'rlLead']);
    expect(await list('rlExec')).toEqual([]);     // 평가 단위가 아닌 팀의 임원 역할 계정 — 맡을 일이 없다
    expect(who(await list('hqRlLead'))).toEqual(['hqRlLead']);
  });

  it('내려가는 칸 — 횟수와 누구의 어느 해 것인지만. 입력한 사람은 HR·최고관리자에게만', async () => {
    const mine = (await one('a1', 'a1'))[0];
    expect(Object.keys(mine).sort()).toEqual(['absenceCount', 'id', 'latenessCount', 'organizationId', 'updatedAt', 'userId', 'year']);
    const n = SUBJECTS.indexOf('a1') + 1;
    expect(mine).toMatchObject({ id: `a1_${YEAR}`, userId: 'a1', organizationId: 'teamA1', year: YEAR, latenessCount: n, absenceCount: n * 10 });
    expect(typeof mine.updatedAt).toBe('string');
    for (const uid of ['leadA1', 'hqHead', 'execA', 'execSub']) expect([uid, text(await list(uid)).includes('updatedBy')]).toEqual([uid, false]);
    for (const uid of ['master', 'admin', 'ceo', 'viewer']) expect([uid, (await one(uid, 'a1'))[0].updatedBy]).toEqual([uid, 'master']);
    // 숫자가 아닌 값은 0 으로, 문서에 딸린 다른 칸은 내려가지 않는다
    seed('attendances', `a2_${YEAR}`, attDoc('a2', { latenessCount: '3', absenceCount: null, memo: 'MEMO-SECRET' }));
    const odd = (await one('leadA1', 'a2'))[0];
    expect([odd.latenessCount, odd.absenceCount, text(odd).includes('MEMO-SECRET')]).toEqual([0, 0, false]);
    expect(text(await list('master'))).not.toContain('MEMO-SECRET');
  });

  it('연도별로 따로다 — 지난 해 근태도 사람을 따라간다(지금 소속 조직의 책임자가 받고, 그때 소속 조직의 책임자는 받지 않는다)', async () => {
    // a1 은 지난 해에 A2팀 소속이었다(지난 해 근태에는 A2팀이 적혀 있다). 지금은 A1팀이다
    seed('attendances', `a1_${YEAR - 1}`, attDoc('a1', { year: YEAR - 1, organizationId: 'teamA2' }));
    expect(who(await list('leadA1', { year: YEAR - 1 }))).toEqual(['a1']);
    expect(who(await list('leadA2', { year: YEAR - 1 }))).toEqual([]);
    expect(who(await list('a1', { year: YEAR - 1 }))).toEqual(['a1']);
    expect(who(await one('leadA1', 'a1', { year: YEAR - 1 }))).toEqual(['a1']);
    expect(await one('leadA2', 'a1', { year: YEAR - 1 })).toEqual([]);
    // 올해 목록에는 지난 해 문서가 섞이지 않는다
    expect((await list('master')).every(d => d.year === YEAR)).toBe(true);
    expect((await list('master', { year: YEAR - 1 })).map(d => d.id)).toEqual([`a1_${YEAR - 1}`]);
  });

  it('근태 문서에 소속이 적혀 있지 않아도 그 사람을 평가하는 사람은 받는다 — 사람의 소속이 없으면 본인과 전체 열람자만', async () => {
    for (const bad of [undefined, null, '', 7]) {
      seed('attendances', `a1_${YEAR}`, attDoc('a1', { organizationId: bad }));
      expect([bad, who(await one('leadA1', 'a1')), who(await one('execA', 'a1')), await one('leadA2', 'a1'), who(await one('a1', 'a1')), who(await one('admin', 'a1'))]).toEqual([bad, ['a1'], ['a1'], [], ['a1'], ['a1']]);
      expect([bad, who(await list('leadA1')).includes('a1'), who(await list('leadA2')).includes('a1')]).toEqual([bad, true, false]);
    }
    // 사람의 소속이 비어 있으면(근태 문서에는 A1팀이 적혀 있어도) 책임자 라인은 받지 못한다
    for (const none of [undefined, null, '', 7]) {
      seedAtt({ users: { a1: { ...USER.a1, organizationId: none } } });
      expect([none, await one('leadA1', 'a1'), await one('execA', 'a1'), who(await one('a1', 'a1')), who(await one('admin', 'a1'))]).toEqual([none, [], [], ['a1'], ['a1']]);
      expect([none, who(await list('leadA1')).includes('a1'), who(await list('hqHead')).includes('a1')]).toEqual([none, false, false]);
    }
  });

  it('문서 ID 와 내용이 어긋난 근태는 내려주지 않는다 — 한 건 조회도 목록도', async () => {
    seed('attendances', `a1_${YEAR}`, attDoc('a3'));                       // a1 자리에 a3 의 내용
    expect(await one('leadA1', 'a1')).toEqual([]);
    expect(await one('master', 'a1')).toEqual([]);
    // 목록에도 섞이지 않는다 — a3 의 진짜 근태만 내려가고, 어긋난 문서는 전체 열람자에게도 가지 않는다
    for (const uid of ['master', 'leadA2', 'a3']) {
      const got = await list(uid);
      expect([uid, got.filter(d => d.userId === 'a3').map(d => d.id)]).toEqual([uid, [`a3_${YEAR}`]]);
      expect([uid, got.some(d => d.id === `a1_${YEAR}`)]).toEqual([uid, false]);
    }
    seed('attendances', `a1_${YEAR}`, attDoc('a1', { year: YEAR - 1 }));   // 연도가 다른 내용
    expect(await one('master', 'a1')).toEqual([]);
    expect(await one('a1', 'a1')).toEqual([]);
    // 목록에서도 같다 — 올해 목록에도 지난 해 목록에도 나오지 않는다
    for (const y of [YEAR, YEAR - 1]) expect([y, (await list('master', { year: y })).some(d => d.userId === 'a1')]).toEqual([y, false]);
    // 엉뚱한 ID 에 든 a1 의 내용 — 화면은 목록을 사람별로 묶어 쓰므로, 섞이면 진짜 근태를 가릴 수 있다
    seedAtt();
    seed('attendances', `zz_${YEAR}`, attDoc('a1', { latenessCount: 99 }));
    for (const uid of ['a1', 'leadA1', 'master']) {
      const mine = (await list(uid)).filter(d => d.userId === 'a1');
      expect([uid, mine.map(d => [d.id, d.latenessCount])]).toEqual([uid, [[`a1_${YEAR}`, SUBJECTS.indexOf('a1') + 1]]]);
    }
  });

  it('근태는 사람의 현재 소속을 따른다 — 근태 문서에 다른 조직이 적혀 있어도', async () => {
    // a1 의 현재 소속은 A1팀인데 근태 문서에는 A2팀이 적혀 있다(옮겨 오기 전에 입력된 근태)
    seed('attendances', `a1_${YEAR}`, attDoc('a1', { organizationId: 'teamA2' }));
    expect([who(await one('leadA1', 'a1')), await one('leadA2', 'a1'), who(await one('hqHead', 'a1')), who(await one('a1', 'a1'))]).toEqual([['a1'], [], ['a1'], ['a1']]);
    expect([who(await list('leadA1')).includes('a1'), who(await list('leadA2')).includes('a1')]).toEqual([true, false]);
    // 평가 문서와 같은 판정이다 — 자기평가도 A1팀장이 받는다
    expect([who(await forms('leadA1', 'selfEvaluations', ['a1'])), who(await forms('leadA2', 'selfEvaluations', ['a1']))]).toEqual([['a1'], []]);
    // 다른 부문의 조직이 적혀 있어도 그 부문의 임원은 받지 못한다
    seed('attendances', `a1_${YEAR}`, attDoc('a1', { organizationId: 'teamB1' }));
    expect([await one('execB', 'a1'), who(await list('execB')).includes('a1'), who(await one('execA', 'a1'))]).toEqual([[], false, ['a1']]);
  });

  it('로그인·계정 확인 — 토큰 없음·틀린 토큰 401, 직원 정보 없음·비활성 계정 403, 활성 표시 칸이 없는 계정은 받는다', async () => {
    expect((await att('')).status).toBe(401);
    expect((await att('bad-token')).status).toBe(401);
    expect((await att('ghost')).status).toBe(403);
    seedAtt({ users: { leadA1: { ...USER.leadA1, isActive: false }, master: { ...USER.master, isActive: false } } });
    expect((await att('leadA1')).status).toBe(403);
    expect((await att('master')).status).toBe(403);
    seedAtt();
    seed('users', 'leadA1', { name: '이름-leadA1', ...USER.leadA1 });   // isActive 칸 없음
    expect(who(await list('leadA1'))).toEqual(['a1', 'a2', 'leadA1', 'rlLead']);
  });

  it('요청 형식 — 연도가 없거나 정수가 아니면 400, 대상자 값이 이상하면 400', async () => {
    for (const year of [undefined, null, '', 'abc', 2027.5, {}, [], true, 0, 1999, 2101, -YEAR]) expect([text(year), (await call(attendancePOST, 'master', { year })).status]).toEqual([text(year), 400]);
    expect((await call(attendancePOST, 'master', { year: String(YEAR) })).status).toBe(200);
    for (const userId of ['', 7, {}, 'a/b', 'x'.repeat(129)]) expect([text(userId).slice(0, 12), (await att('master', { userId })).status]).toEqual([text(userId).slice(0, 12), 400]);
    expect(await one('master', 'nobody')).toEqual([]);
    expect((await att('master', { userId: null })).body.docs).toHaveLength(SUBJECTS.length);   // null 은 '대상자 없음' — 목록
  });

  describe('소속 이전(migrateYear) — 근태도 평가 자료와 함께 옮겨진다', () => {
    const migrate = (uid, body) => call(maintenancePOST, uid, { op: 'migrateYear', year: YEAR, ...body });
    const moveUser = (uid, organizationId) => seed('users', uid, { isActive: true, name: `이름-${uid}`, ...USER[uid], organizationId });
    const attOf = uid => read('attendances', `${uid}_${YEAR}`);

    it('평가 자료와 함께 근태의 소속도 새 조직으로 — 횟수·입력한 사람·입력 시각은 그대로', async () => {
      moveUser('a1', 'teamA2');
      // 열람은 문서의 소속 표시와 무관하다(⑪) — 이전하기 전부터 새 팀장이 받고 옛 팀장은 받지 않는다. 이전은 소속 표시만 맞춘다
      const seenBy = async () => [who(await one('leadA2', 'a1')), await one('leadA1', 'a1'), who(await one('hqHead', 'a1'))];
      expect(await seenBy()).toEqual([['a1'], [], ['a1']]);
      const before = attOf('a1');
      expect(before.organizationId).toBe('teamA1');
      const r = await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect([r.status, r.body.updated]).toEqual([200, 5]);
      expect(attOf('a1')).toEqual({ ...before, organizationId: 'teamA2' });
      expect(Object.keys(attOf('a1')).sort()).toEqual(Object.keys(before).sort());   // 열람 목록 같은 칸을 덧붙이지 않는다
      expect(readAll('auditLogs').map(l => [l.action, l.actorId, l.targetId, l.details])).toEqual([
        ['EVAL_ORG_MOVE', 'admin', 'a1', `${YEAR}년 평가 자료 5건(근태현황 1건 포함) 소속 이전: A1팀 → A2팀`]]);
      // 이전 뒤에도 열람은 같다 — 새 팀장이 받고 옛 팀장은 받지 않는다. 본부장은 두 팀 모두의 위라 그대로 받는다
      expect(await seenBy()).toEqual([['a1'], [], ['a1']]);
    });

    it('평가 문서가 없고 근태만 있는 사람도 옮겨진다', async () => {
      unseed('individualEvaluations', 'ev_a2');
      moveUser('a2', 'teamB1');
      const r = await migrate('master', { userId: 'a2', newOrgId: 'teamB1' });
      expect([r.status, r.body.updated, attOf('a2').organizationId]).toEqual([200, 1, 'teamB1']);
      expect(readAll('auditLogs').map(l => l.details)).toEqual([`${YEAR}년 평가 자료 1건(근태현황 1건 포함) 소속 이전: A1팀 → B1팀`]);
    });

    it('근태가 이미 그 소속이면 건드리지 않고 세지도 않는다 — 평가 문서만 옮겨지면 종전 기록 그대로', async () => {
      moveUser('a1', 'teamA2');
      seed('attendances', `a1_${YEAR}`, attDoc('a1', { organizationId: 'teamA2' }));
      const before = attOf('a1');
      const r = await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect([r.status, r.body.updated, attOf('a1')]).toEqual([200, 4, before]);
      expect(readAll('auditLogs').map(l => l.details)).toEqual([`${YEAR}년 평가 자료 4건 소속 이전: A1팀 → A2팀`]);
      // 모두 이미 그 소속이면 기록도 없다
      const again = await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect([again.body.updated, readAll('auditLogs').length]).toEqual([4, 1]);
    });

    it('기록의 건수는 실제로 소속이 바뀐 문서만 센다 — 평가 문서는 이미 새 소속이고 근태만 옛 소속인 경우, 섞여 있는 경우', async () => {
      moveUser('a1', 'teamA2');
      seed('attendances', `a1_${YEAR}`, attDoc('a1', { organizationId: 'teamA2' }));
      await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });             // 평가 문서 4건만 옮겨진다
      seed('attendances', `a1_${YEAR}`, attDoc('a1'));                          // 근태만 옛 소속(A1팀)으로 남은 상태
      const r = await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect([r.status, r.body.updated, attOf('a1').organizationId]).toEqual([200, 5, 'teamA2']);   // 고쳐 쓴 문서는 5건(평가 문서는 열람 목록을 새로 맞춘다)
      // 평가 문서 하나와 근태만 옛 소속이면 2건
      seed('selfEvaluations', `a1_${YEAR}`, { ...read('selfEvaluations', `a1_${YEAR}`), organizationId: 'teamA1' });
      seed('attendances', `a1_${YEAR}`, attDoc('a1'));
      const m = await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect([m.body.updated, read('selfEvaluations', `a1_${YEAR}`).organizationId, attOf('a1').organizationId]).toEqual([5, 'teamA2', 'teamA2']);
      // 평가 문서 하나만 옛 소속이면 1건(근태 표시 없음)
      seed('mentoringForms', `a1_${YEAR}`, { ...read('mentoringForms', `a1_${YEAR}`), organizationId: 'teamA1' });
      await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect(readAll('auditLogs').map(l => l.details)).toEqual([
        `${YEAR}년 평가 자료 4건 소속 이전: A1팀 → A2팀`,
        `${YEAR}년 평가 자료 1건(근태현황 1건 포함) 소속 이전: A1팀 → A2팀`,
        `${YEAR}년 평가 자료 2건(근태현황 1건 포함) 소속 이전: A1팀 → A2팀`,
        `${YEAR}년 평가 자료 1건 소속 이전: A1팀 → A2팀`,
      ]);
    });

    it('소속이 적히지 않은 근태는 지금 소속으로 맞춰지고 기록에 남는다', async () => {
      unseed('individualEvaluations', 'ev_a2');
      seed('attendances', `a2_${YEAR}`, attDoc('a2', { organizationId: null }));
      const r = await migrate('admin', { userId: 'a2', newOrgId: 'teamA1' });
      expect([r.body.updated, attOf('a2').organizationId]).toEqual([1, 'teamA1']);
      expect(readAll('auditLogs').map(l => l.details)).toEqual([`${YEAR}년 평가 자료 1건(근태현황 1건 포함) 소속 이전: (소속 없음) → A1팀`]);
    });

    it('거절되면 근태도 그대로다 — 현재 소속이 아닌 조직 · 지난 연도 · 확정된 연도 · 권한 없는 사람', async () => {
      const before = attOf('a1');
      expect((await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' })).status).toBe(409);        // 현재 소속(A1팀)이 아닌 곳
      seed('attendances', `a1_${YEAR - 1}`, attDoc('a1', { year: YEAR - 1 }));
      moveUser('a1', 'teamA2');
      expect((await migrate('admin', { userId: 'a1', newOrgId: 'teamA2', year: YEAR - 1 })).status).toBe(409);   // 지난 연도
      expect(read('attendances', `a1_${YEAR - 1}`).organizationId).toBe('teamA1');
      for (const uid of ['a1', 'leadA2', 'execA', 'viewer']) expect([uid, (await migrate(uid, { userId: 'a1', newOrgId: 'teamA2' })).status]).toEqual([uid, 403]);
      expect([attOf('a1'), readAll('auditLogs')]).toEqual([before, []]);
      seedAtt({ locked: [YEAR] });
      moveUser('a1', 'teamA2');
      expect((await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' })).status).toBe(409);        // 확정된 연도
      expect([attOf('a1').organizationId, readAll('auditLogs')]).toEqual(['teamA1', []]);
    });

    it('다른 사람·다른 해의 근태는 건드리지 않는다', async () => {
      seed('attendances', `a1_${YEAR - 1}`, attDoc('a1', { year: YEAR - 1 }));
      moveUser('a1', 'teamA2');
      const others = () => readAll('attendances').filter(d => d.id !== `a1_${YEAR}`);
      const before = others();
      await migrate('admin', { userId: 'a1', newOrgId: 'teamA2' });
      expect(others()).toEqual(before);
    });
  });
});

// ───────────────────────────────────────────────────────────────────────────────
describe('⑪ 평가 자료의 열람은 사람의 현재 소속 기준 — 기록은 사람을 따라간다', () => {
  // B1팀장을 HR 권한이 없는 보통 팀장으로 둔다(HR 관리자는 육성면담서 전체 열람자라서 소속 판정을 가린다)
  const plain = { leadB1: { role: 'TEAM_LEAD', organizationId: 'teamB1' } };
  const reset = (opts = {}) => seedAll({ ...opts, users: { ...plain, ...(opts.users ?? {}) } });
  beforeEach(() => reset());

  /** 사람의 소속만 옮긴다 — 평가 문서에 적힌 소속은 그대로다('평가 자료 소속 이전'을 하지 않은 상태) */
  const move = (uid, organizationId) => seed('users', uid, { ...read('users', uid), organizationId });
  const single = async (uid, target, year = YEAR) => (await call(individualPOST, uid, { mode: 'single', userId: target, year })).body.evals ?? [];
  const byOrg = async (uid, orgId, year = YEAR) => (await call(individualPOST, uid, { mode: 'org', orgId, year })).body.evals ?? [];
  const every = async (uid, year = YEAR) => (await call(individualPOST, uid, { mode: 'all', year })).body.evals ?? [];
  const formOne = async (uid, collection, target, year = YEAR) => (await call(formsPOST, uid, { collection, mode: 'single', userId: target, year })).body.docs ?? [];
  const formMany = async (uid, collection, userIds, year = YEAR) => (await call(formsPOST, uid, { collection, mode: 'byUsers', userIds, year })).body.docs ?? [];
  const attOne = async (uid, target, year = YEAR) => (await call(attendancePOST, uid, { year, userId: target })).body.docs ?? [];
  const attList = async (uid, year = YEAR) => (await call(attendancePOST, uid, { year })).body.docs ?? [];
  const FORMS = ['selfEvaluations', 'mentoringForms', 'yearEndEvals'];
  const OLD_LINE = ['leadA1', 'hqHead', 'execA', 'execSub'];     // A1팀 → A본부 → A부문
  const NEW_LINE = ['leadB1', 'execB'];                          // B1팀 → B부문
  const attOf = (uid, year = YEAR, organizationId = USER[uid].organizationId) => ({ userId: uid, organizationId, year, latenessCount: 1, absenceCount: 2 });
  const ie = uid => read('individualEvaluations', `ev_${uid}`);
  /** 진행 중인(확정 전) 평가 문서 */
  const fresh = (uid, organizationId, extra = {}) =>
    seed('individualEvaluations', `ev_${uid}`, { userId: uid, organizationId, cycleYear: YEAR, status: 'LEAD_REVIEWED', ...extra });

  it('팀원이 다른 부문으로 옮기면 — 옛 조직의 팀장·본부장·임원은 받지 못하고 새 조직의 팀장·임원이 받는다(문서에는 옛 조직이 적힌 그대로)', async () => {
    move('a1', 'teamB1');
    expect(ie('a1').organizationId).toBe('teamA1');
    for (const uid of OLD_LINE) {
      expect([uid, await single(uid, 'a1')]).toEqual([uid, []]);
      expect([uid, who(await every(uid)).includes('a1')]).toEqual([uid, false]);
      expect([uid, who(await byOrg(uid, 'teamA1')).includes('a1')]).toEqual([uid, false]);
      expect([uid, await byOrg(uid, 'teamB1')]).toEqual([uid, []]);
    }
    // 옛 조직에 남은 사람들의 문서는 그대로 받는다
    expect(who(await byOrg('leadA1', 'teamA1'))).toEqual(['a2', 'leadA1', 'rlLead']);
    expect(others('leadA1', await every('leadA1'))).toEqual(['a2', 'rlLead']);
    for (const uid of NEW_LINE) {
      expect([uid, who(await single(uid, 'a1'))]).toEqual([uid, ['a1']]);
      expect([uid, who(await every(uid)).includes('a1')]).toEqual([uid, true]);
      expect([uid, who(await byOrg(uid, 'teamB1'))]).toEqual([uid, ['a1', 'b1', 'leadB1', 'master']]);
    }
    // 본인과 전체 열람자는 소속과 무관하게 그대로다
    expect(who(await single('a1', 'a1'))).toEqual(['a1']);
    for (const uid of ['master', 'ceo', 'viewer']) expect([uid, who(await single(uid, 'a1')), who(await every(uid)).includes('a1')]).toEqual([uid, ['a1'], true]);
  });

  it('개발자 예시 ① — 임원이 바뀌면: 떠난 A임원은 그 조직을 더는 보지 못하고 새로 온 D임원이 본다(D도 떠나온 조직은 보지 못한다) [종전에도 같은 동작 — 되돌아가지 않게 고정]', async () => {
    // A부문의 A임원(execA)이 B부문으로 가고, B부문의 임원(execB = D임원)이 A부문의 책임자로 왔다
    const A_SIDE = subjectsUnder('divA');     // A부문에 지금 소속된 평가 대상자
    const B_SIDE = subjectsUnder('divB');
    expect([who(await every('execA')), who(await every('execB'))]).toEqual([A_SIDE, B_SIDE]);      // 바뀌기 전
    seed('organizations', 'divA', { ...ORG.divA, leaderId: 'execB' });
    seed('organizations', 'divB', { ...ORG.divB, leaderId: 'execA' });
    move('execB', 'divA');
    move('execA', 'divB');
    expect([who(await every('execB')), who(await every('execA'))]).toEqual([A_SIDE, B_SIDE]);
    // 새 임원은 확정자로서 전부 받는다 — 문서에는 확정자가 옛 임원으로 적혀 있다
    const [got] = await single('execB', 'a1');
    expect([got.execGrade, got.execComment, got.hqComment, got.reviseComment, got.execConfirmedBy]).toEqual(['S', X('a1'), H('a1'), R('a1'), 'execA']);
    // 떠난 임원은 자기가 확정한 사람들의 문서를 어느 조회로도 받지 못한다
    for (const target of A_SIDE) expect([target, await single('execA', target)]).toEqual([target, []]);
    for (const orgId of ['divA', 'hqA', 'teamA1', 'teamA2']) expect([orgId, await byOrg('execA', orgId)]).toEqual([orgId, []]);
    for (const c of FORMS) expect([c, who(await formMany('execA', c, FORM_OWNERS)), who(await formMany('execB', c, FORM_OWNERS))]).toEqual([c, ['b1'], ['a1', 'a3', 'leadA1']]);
    // 새로 온 임원도 떠나온 조직은 보지 못한다
    for (const target of B_SIDE) expect([target, await single('execB', target)]).toEqual([target, []]);
    expect(await byOrg('execB', 'teamB1')).toEqual([]);
  });

  it('개발자 예시 ② — 팀장이 바뀌면: 떠난 B팀장은 팀원을 보지 못하고 새로 온 E팀장이 본다. 그리고 A임원은 떠난 B팀장의 기록을 더는 보지 못한다', async () => {
    // A1팀의 B팀장(leadA1)이 B1팀으로 가고, B1팀의 팀장(leadB1 = E팀장)이 A1팀의 책임자로 왔다. A임원(execA)은 그대로다
    seed('organizations', 'teamA1', { ...ORG.teamA1, leaderId: 'leadB1' });
    seed('organizations', 'teamB1', { ...ORG.teamB1, leaderId: 'leadA1' });
    move('leadB1', 'teamA1');
    move('leadA1', 'teamB1');
    // 떠난 팀장 — 옛 팀원(C팀원)을 보지 못하고, 옮겨 간 팀의 팀원을 본다
    expect(others('leadA1', await every('leadA1'))).toEqual(['b1', 'master']);
    for (const target of ['a1', 'a2', 'rlLead']) expect([target, await single('leadA1', target)]).toEqual([target, []]);
    expect([await byOrg('leadA1', 'teamA1'), who(await formMany('leadA1', 'selfEvaluations', FORM_OWNERS))]).toEqual([[], ['b1', 'leadA1']]);
    // 새로 온 팀장 — 그 팀의 팀원을 본다(옛 팀장이 받던 것과 같은 범위: 1차 추천까지), 떠나온 팀의 팀원은 보지 못한다
    expect(others('leadB1', await every('leadB1'))).toEqual(['a1', 'a2', 'rlLead']);
    const [c] = await single('leadB1', 'a1');
    expect([c.leadComment, c.hqComment, c.execGrade, c.reviseComment]).toEqual([L('a1'), undefined, undefined, undefined]);
    expect([await single('leadB1', 'b1'), await byOrg('leadB1', 'teamB1')]).toEqual([[], []]);
    // A임원 — 팀원들과 새로 온 E팀장은 보지만, 떠난 B팀장의 기록(개인평가·자기평가·육성면담서·연말평가)은 더는 받지 못한다
    expect(who(await every('execA')).includes('leadB1')).toBe(true);
    expect([await single('execA', 'leadA1'), who(await every('execA')).includes('leadA1'), who(await byOrg('execA', 'teamA1')).includes('leadA1')]).toEqual([[], false, false]);
    for (const col of FORMS) expect([col, await formOne('execA', col, 'leadA1'), who(await formMany('execA', col, FORM_OWNERS)).includes('leadA1')]).toEqual([col, [], false]);
    expect(await single('hqHead', 'leadA1')).toEqual([]);          // 본부장도 같다
    // 떠난 B팀장의 기록은 지금 소속된 조직의 임원이 받는다
    expect([who(await single('execB', 'leadA1')), who(await formOne('execB', 'selfEvaluations', 'leadA1'))]).toEqual([['leadA1'], ['leadA1']]);
    expect(await single('execB', 'leadB1')).toEqual([]);
  });

  it('같은 본부의 다른 팀으로 옮기면 — 옛 팀장만 잃고 새 팀장이 얻는다(두 팀 위의 본부장·임원은 그대로)', async () => {
    move('a1', 'teamA2');
    expect([await single('leadA1', 'a1'), who(await single('leadA2', 'a1'))]).toEqual([[], ['a1']]);
    for (const uid of ['hqHead', 'execA', 'execSub']) expect([uid, who(await single(uid, 'a1'))]).toEqual([uid, ['a1']]);
    expect([who(await every('leadA1')).includes('a1'), who(await every('leadA2')).includes('a1')]).toEqual([false, true]);
  });

  it('자기평가·육성면담서·연말평가·근태도 같다 — 한 건으로 물어도 여러 명으로 물어도', async () => {
    seed('attendances', `a1_${YEAR}`, attOf('a1'));
    move('a1', 'teamB1');
    for (const c of FORMS) {
      expect(read(c, `a1_${YEAR}`).organizationId).toBe('teamA1');
      for (const uid of OLD_LINE) {
        expect([c, uid, await formOne(uid, c, 'a1')]).toEqual([c, uid, []]);
        expect([c, uid, who(await formMany(uid, c, FORM_OWNERS)).includes('a1')]).toEqual([c, uid, false]);
      }
      for (const uid of NEW_LINE) {
        expect([c, uid, who(await formOne(uid, c, 'a1'))]).toEqual([c, uid, ['a1']]);
        expect([c, uid, who(await formMany(uid, c, FORM_OWNERS))]).toEqual([c, uid, ['a1', 'b1']]);
      }
      expect([c, who(await formOne('a1', c, 'a1')), who(await formOne('master', c, 'a1'))]).toEqual([c, ['a1'], ['a1']]);
    }
    for (const uid of OLD_LINE) expect([uid, await attOne(uid, 'a1'), await attList(uid)]).toEqual([uid, [], []]);
    for (const uid of NEW_LINE) expect([uid, who(await attOne(uid, 'a1')), who(await attList(uid))]).toEqual([uid, ['a1'], ['a1']]);
    expect(who(await attOne('a1', 'a1'))).toEqual(['a1']);
  });

  it('지난 연도 기록도 사람을 따라간다 — 옮겨 온 사람이 이전 조직에서 받은 지난 해 등급·의견을 새 조직의 책임자가 받고, 옛 조직의 책임자는 받지 못한다', async () => {
    const PREV = YEAR - 1;
    seed('evaluationPeriods', String(PREV), { year: PREV, isPublished: true });
    seed('individualEvaluations', 'ev_a1_prev', { ...evalDoc('a1'), cycleYear: PREV, leadSubmittedBy: 'leadA1' });
    for (const c of FORMS) seed(c, `a1_${PREV}`, { userId: 'a1', organizationId: 'teamA1', cycleYear: PREV, status: 'SUBMITTED', mark: `PREV-${c}-` });
    seed('attendances', `a1_${PREV}`, attOf('a1', PREV));
    // 옮기기 전: 그 해 문서를 옛 조직의 책임자가 받는다
    expect([who(await single('leadA1', 'a1', PREV)), await single('leadB1', 'a1', PREV)]).toEqual([['a1'], []]);
    move('a1', 'teamB1');
    for (const uid of OLD_LINE) {
      expect([uid, await single(uid, 'a1', PREV), await byOrg(uid, 'teamA1', PREV), await every(uid, PREV)]).toEqual([uid, [], [], []]);
      for (const c of FORMS) expect([uid, c, await formOne(uid, c, 'a1', PREV), await formMany(uid, c, ['a1'], PREV)]).toEqual([uid, c, [], []]);
      expect([uid, await attOne(uid, 'a1', PREV), await attList(uid, PREV)]).toEqual([uid, [], []]);
    }
    // 새 조직의 팀장 — 공개·최종 확정된 그 해 결과(최종 등급·의견)와 1차 추천까지. 2차 의견·수정요청 사유·확정자 정보는 받지 못한다
    const [forLead] = await single('leadB1', 'a1', PREV);
    expect([forLead.cycleYear, forLead.execGrade, forLead.execComment, forLead.leadComment]).toEqual([PREV, 'S', X('a1'), L('a1')]);
    expect(['hqGrade', 'hqComment', 'hqReviewedBy', 'reviseComment', 'reviseBy', 'execConfirmedBy', 'unitConfirmedBy'].filter(k => forLead[k] !== undefined)).toEqual([]);
    // 새 조직의 확정자(임원) — 전부
    const [forExec] = await single('execB', 'a1', PREV);
    expect([forExec.execGrade, forExec.hqComment, forExec.reviseComment, forExec.execConfirmedBy]).toEqual(['S', H('a1'), R('a1'), 'execA']);
    for (const uid of NEW_LINE) {
      expect([uid, who(await byOrg(uid, 'teamB1', PREV)), who(await every(uid, PREV))]).toEqual([uid, ['a1'], ['a1']]);
      for (const c of FORMS) expect([uid, c, text(await formOne(uid, c, 'a1', PREV)).includes(`PREV-${c}-`), who(await formMany(uid, c, ['a1'], PREV))]).toEqual([uid, c, true, ['a1']]);
      expect([uid, who(await attOne(uid, 'a1', PREV)), who(await attList(uid, PREV))]).toEqual([uid, ['a1'], ['a1']]);
    }
    // 공개되지 않은 해의 결과는 새 팀장도 받지 못한다(공개 규칙은 그대로 — 올해 문서)
    const [thisYear] = await single('leadB1', 'a1');
    expect([thisYear.cycleYear, thisYear.execGrade, thisYear.execComment]).toEqual([YEAR, undefined, undefined]);
  });

  it('옛 평가자는 떠난 사람에게 자기가 썼던 추천·2차 의견·확정 등급도 다시 받지 못한다', async () => {
    seed('individualEvaluations', 'ev_a1', { ...evalDoc('a1'), leadSubmittedBy: 'leadA1', hqReviewedBy: 'hqHead', execConfirmedBy: 'execA' });
    // 옮기기 전에는 각자 자기가 쓴 것을 받는다
    expect([text(await single('leadA1', 'a1')).includes(L('a1')), text(await single('hqHead', 'a1')).includes(H('a1')), text(await single('execA', 'a1')).includes(X('a1'))]).toEqual([true, true, true]);
    move('a1', 'teamB1');
    for (const uid of ['leadA1', 'hqHead', 'execA']) {
      const got = text([await single(uid, 'a1'), await every(uid), await byOrg(uid, 'teamA1'), await byOrg(uid, 'hqA'), await byOrg(uid, 'teamB1')]);
      for (const mark of [L('a1'), H('a1'), X('a1'), R('a1')]) expect([uid, mark, got.includes(mark)]).toEqual([uid, mark, false]);
    }
  });

  it('가리는 칸은 지금 그 사람을 평가하는 자리 기준이다 — 2차 의견은 지금의 본부장·확정자만, 확정 정보는 지금의 확정자만', async () => {
    // b1 이 B부문(본부 없음)에서 A1팀으로 옮겨 왔다 — 문서에는 B1팀이 적혀 있고, 2차 의견은 다른 사람이 쓴 것이다
    seed('individualEvaluations', 'ev_b1', { ...evalDoc('b1'), hqReviewedBy: 'someoneElse' });
    move('b1', 'teamA1');
    expect(ie('b1').organizationId).toBe('teamB1');
    const pick = d => [d.leadComment, d.hqComment, d.execGrade, d.reviseComment, d.execConfirmedBy];
    const want = {
      leadA1: [L('b1'), undefined, undefined, undefined, undefined],     // 지금의 팀장 — 1차 추천까지
      hqHead: [L('b1'), H('b1'), undefined, undefined, undefined],       // 지금의 본부장 — 2차 의견까지
      execSub: [L('b1'), undefined, undefined, undefined, undefined],    // 차순위 임원 — 팀장과 같다
      execA: [L('b1'), H('b1'), 'S', R('b1'), 'execA'],                  // 지금의 확정자 — 전부
    };
    for (const [uid, expected] of Object.entries(want)) {
      expect([uid, pick((await single(uid, 'b1'))[0])]).toEqual([uid, expected]);
      expect([uid, pick((await every(uid)).find(e => e.userId === 'b1'))]).toEqual([uid, expected]);
      expect([uid, pick((await byOrg(uid, 'teamA1')).find(e => e.userId === 'b1'))]).toEqual([uid, expected]);
    }
    // 옛 조직의 확정자·팀장은 더는 받지 못한다
    for (const uid of NEW_LINE) expect([uid, await single(uid, 'b1'), who(await every(uid)).includes('b1')]).toEqual([uid, [], false]);
    // 공개 뒤에는 지금의 팀장·본부장도 최종 등급·의견을 받는다(수정요청 사유·확정자 정보는 지금의 확정자만)
    reset({ published: true });
    seed('individualEvaluations', 'ev_b1', { ...evalDoc('b1'), hqReviewedBy: 'someoneElse' });
    move('b1', 'teamA1');
    expect(pick((await single('leadA1', 'b1'))[0])).toEqual([L('b1'), undefined, 'S', undefined, undefined]);
    expect(pick((await single('hqHead', 'b1'))[0])).toEqual([L('b1'), H('b1'), 'S', undefined, undefined]);
    expect(pick((await single('execA', 'b1'))[0])).toEqual([L('b1'), H('b1'), 'S', R('b1'), 'execA']);
  });

  it('퇴사(비활성)했거나 소속이 없는 사람의 기록은 책임자 라인에 가지 않는다 — 본인·전체 열람자만', async () => {
    for (const [label, change, stillMember] of [['비활성', { isActive: false }, true], ['소속 없음', { organizationId: '' }, false], ['소속 칸 없음', { organizationId: undefined }, false], ['소속이 글자가 아님', { organizationId: 7 }, false]]) {
      reset();
      seed('attendances', `a1_${YEAR}`, attOf('a1'));
      seed('users', 'a1', { ...read('users', 'a1'), ...change });
      for (const uid of OLD_LINE) {
        expect([label, uid, await single(uid, 'a1'), who(await every(uid)).includes('a1'), who(await byOrg(uid, 'teamA1')).includes('a1')]).toEqual([label, uid, [], false, false]);
        for (const c of FORMS) expect([label, uid, c, await formOne(uid, c, 'a1'), who(await formMany(uid, c, FORM_OWNERS)).includes('a1')]).toEqual([label, uid, c, [], false]);
        expect([label, uid, await attOne(uid, 'a1'), await attList(uid)]).toEqual([label, uid, [], []]);
      }
      // 전체 열람자는 그대로 받는다 — 조직별 조회에서는 그 조직에 적(籍)이 남아 있는 사람만
      for (const uid of ['master', 'ceo']) {
        expect([label, uid, who(await single(uid, 'a1')), who(await every(uid)).includes('a1'), who(await byOrg(uid, 'teamA1')).includes('a1')]).toEqual([label, uid, ['a1'], true, stillMember]);
        for (const c of FORMS) expect([label, uid, c, who(await formOne(uid, c, 'a1'))]).toEqual([label, uid, c, ['a1']]);
        expect([label, uid, who(await attOne(uid, 'a1'))]).toEqual([label, uid, ['a1']]);
      }
    }
    // 활성 표시 칸이 없는 계정은 재직자다 — 종전대로 받는다
    reset();
    const noFlag = read('users', 'a1');
    delete noFlag.isActive;
    seed('users', 'a1', noFlag);
    expect([who(await single('leadA1', 'a1')), who(await byOrg('leadA1', 'teamA1')).includes('a1'), who(await formOne('leadA1', 'selfEvaluations', 'a1'))]).toEqual([['a1'], true, ['a1']]);
  });

  it('계정이 지워진 사람의 문서는 조직이 적혀 있어도 책임자 라인에 가지 않는다 — 전체 열람자의 전체 조회에만 남는다', async () => {
    seed('attendances', `a1_${YEAR}`, attOf('a1'));
    unseed('users', 'a1');
    for (const uid of OLD_LINE) {
      expect([uid, await single(uid, 'a1'), who(await every(uid)).includes('a1'), who(await byOrg(uid, 'teamA1')).includes('a1')]).toEqual([uid, [], false, false]);
      for (const c of FORMS) expect([uid, c, await formOne(uid, c, 'a1'), who(await formMany(uid, c, FORM_OWNERS)).includes('a1')]).toEqual([uid, c, [], false]);
      expect([uid, await attOne(uid, 'a1'), await attList(uid)]).toEqual([uid, [], []]);
    }
    expect([who(await single('master', 'a1')), who(await every('master')).includes('a1'), who(await byOrg('master', 'teamA1')).includes('a1')]).toEqual([['a1'], true, false]);
    // 주인 칸이 이상한 문서(글자가 아니거나 경로 글자가 든 값)는 책임자 라인에 가지 않고, 요청도 실패하지 않는다
    for (const bad of [7, 'a/b', '', null]) {
      seed('individualEvaluations', 'ev_odd', { ...evalDoc('a1'), userId: bad });
      const res = await call(individualPOST, 'leadA1', { mode: 'all', year: YEAR });
      expect([text(bad), res.status, res.body.evals.some(e => e.id === 'ev_odd')]).toEqual([text(bad), 200, false]);
      expect([text(bad), (await every('master')).some(e => e.id === 'ev_odd')]).toEqual([text(bad), true]);
    }
  });

  it('조직별 조회는 지금 그 조직에 있는 사람 기준이다 — 전체 열람자도, 문서에 적힌 소속과 무관하게', async () => {
    move('a1', 'teamA2');
    for (const uid of ['master', 'ceo', 'hqHead', 'execA']) {
      expect([uid, who(await byOrg(uid, 'teamA1'))]).toEqual([uid, ['a2', 'leadA1', 'rlLead']]);
      expect([uid, who(await byOrg(uid, 'teamA2'))]).toEqual([uid, ['a1', 'a3', 'admin', 'leadA2']]);
    }
    expect(who(await byOrg('leadA2', 'teamA2'))).toEqual(['a1', 'a3', 'admin', 'leadA2']);
    expect(await byOrg('leadA2', 'teamA1')).toEqual([]);          // 범위 밖 조직은 비어 있다
    expect(await byOrg('leadA1', 'teamA2')).toEqual([]);
    // 아래 조직 사람은 섞이지 않는다(그 조직에 직접 소속된 사람만) · 다른 해 문서도 섞이지 않는다
    expect(who(await byOrg('hqHead', 'hqA'))).toEqual(['hqHead', 'hqRlLead']);
    seed('individualEvaluations', 'ev_a3_prev', { ...evalDoc('a3'), cycleYear: YEAR - 1 });
    expect([who(await byOrg('leadA2', 'teamA2')), who(await byOrg('leadA2', 'teamA2', YEAR - 1))]).toEqual([['a1', 'a3', 'admin', 'leadA2'], ['a3']]);
  });

  it('추천도 사람을 따라간다 — 옮겨 온 사람의 문서에 새 팀장이 이어서 쓰고, 옛 팀장은 쓰지 못한다(문서의 소속 표시도 지금 소속으로 맞춰진다)', async () => {
    fresh('a1', 'teamA1', { status: 'SELF_SUBMITTED' });
    move('a1', 'teamA2');
    const old = await grade('leadA1', { op: 'opinion', userId: 'a1', grade: 'B', comment: '옛 팀장' });
    expect([old.status, ie('a1').leadGrade]).toEqual([403, undefined]);
    const res = await grade('leadA2', { op: 'opinion', userId: 'a1', grade: 'B', comment: '새 팀장 추천' });
    expect([res.status, res.body.ok, res.body.error]).toEqual([200, true, undefined]);
    expect(ie('a1')).toMatchObject({ leadGrade: 'B', leadComment: '새 팀장 추천', leadSubmittedBy: 'leadA2', status: 'LEAD_REVIEWED', organizationId: 'teamA2' });
    expect([ie('a1').viewableBy.includes('leadA2'), ie('a1').viewableBy.includes('leadA1')]).toEqual([true, false]);
    // 새 본부장의 2차 의견도 같다(같은 본부라 본부장은 그대로) · 회수도 된다
    expect((await grade('hqHead', { op: 'opinion', userId: 'a1', grade: 'A', comment: '2차' })).status).toBe(200);
    expect((await grade('hqHead', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect((await grade('leadA2', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(200);
    expect([ie('a1').status, ie('a1').leadGrade, ie('a1').organizationId]).toEqual(['SELF_SUBMITTED', undefined, 'teamA2']);
  });

  it('옛 팀장이 써 둔 추천은 새 팀장이 이어받아 회수한다 — 문서에 옛 조직이 적혀 있어도', async () => {
    fresh('a1', 'teamA1', { leadGrade: 'C', leadComment: '옛 팀장 추천', leadSubmittedBy: 'leadA1', leadSubmittedAt: Timestamp.now() });
    move('a1', 'teamA2');
    expect((await grade('leadA1', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(403);
    const res = await grade('leadA2', { op: 'withdrawOpinion', userId: 'a1' });
    expect([res.status, res.body.error]).toEqual([200, undefined]);
    expect([ie('a1').leadGrade, ie('a1').leadSubmittedBy, ie('a1').status, ie('a1').organizationId]).toEqual([undefined, undefined, 'SELF_SUBMITTED', 'teamA2']);
    expect(readAll('auditLogs').map(l => [l.actorId, l.targetId, l.details])).toEqual([
      ['leadA2', 'a1', `${YEAR}년 평가 / 팀장 의견 회수 (leadGrade: C → ∅) · 작성자 이름-leadA1(지금 이 추천을 쓸 자격이 없음)의 의견을 이름-leadA2 이(가) 회수`]]);
  });

  it('본인의 자기평가 제출 표시도 지금 소속으로 맞춘다', async () => {
    fresh('a1', 'teamA1', { status: 'NOT_STARTED' });
    move('a1', 'teamA2');
    expect((await grade('a1', { op: 'selfSubmit' })).status).toBe(200);
    expect([ie('a1').status, ie('a1').organizationId]).toEqual(['SELF_SUBMITTED', 'teamA2']);
  });

  it('옮겨 온 사람은 새 평가 단위의 인원이다 — 적혀 있던 등급이 새 단위의 자리를 차지하고, 새 확정자가 배정·해제한다(옛 확정자는 하지 못한다)', async () => {
    // B부문 배분표: A 1명 · B 3명 · C 1명. a1 은 A부문에서 A등급이 배정된 채(확정 전) B1팀으로 옮겨 왔다
    fresh('b1', 'teamB1');
    fresh('a1', 'teamA1', { execGrade: 'A', execComment: '옛 임원 의견' });
    move('a1', 'teamB1');
    for (const op of ['assign', 'unassign']) expect([op, (await grade('execA', { op, userId: 'a1', grade: 'B', comment: '' })).status]).toEqual([op, 403]);
    // a1 의 A 가 B부문의 A 자리(1명)를 차지한다
    const full = await grade('execB', { op: 'assign', userId: 'b1', grade: 'A', comment: '' });
    expect([full.status, full.body.error]).toEqual([409, 'A등급은 배분 인원(1명)이 모두 배정되어 있습니다.']);
    // 새 확정자가 a1 의 배정을 풀고 다시 배정한다 — 문서의 소속 표시도 지금 소속으로 맞춰진다
    const off = await grade('execB', { op: 'unassign', userId: 'a1' });
    expect([off.status, ie('a1').execGrade, ie('a1').organizationId]).toEqual([200, undefined, 'teamB1']);
    expect((await grade('execB', { op: 'assign', userId: 'b1', grade: 'A', comment: '' })).status).toBe(200);
    fresh('a1', 'teamA1', { execGrade: 'C' });                 // 다시 옛 조직이 적힌 문서로 — 배정도 그대로 된다
    const on = await grade('execB', { op: 'assign', userId: 'a1', grade: 'B', comment: '새 임원 의견' });
    expect([on.status, ie('a1').execGrade, ie('a1').execComment, ie('a1').organizationId]).toEqual([200, 'B', '새 임원 의견', 'teamB1']);
  });

  it('평가 단위 확정도 지금 그 단위에 있는 사람 기준이다 — 옮겨 온 사람의 문서에 옛 조직이 적혀 있어도 함께 확정된다', async () => {
    for (const uid of ['b1', 'leadB1', 'master']) fresh(uid, 'teamB1', { execGrade: 'B' });
    fresh('a1', 'teamA1', { execGrade: 'A', execComment: '배정 의견' });
    move('a1', 'teamB1');
    expect((await grade('execA', { op: 'unitConfirm', unitId: 'divB' })).status).toBe(403);
    const res = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([res.status, res.body.error, res.body.role, res.body.count, res.body.total]).toEqual([200, undefined, 'SOLE', 4, 4]);
    expect(ie('a1')).toMatchObject({ status: 'EXEC_CONFIRMED', execConfirmedBy: 'execB', execGrade: 'A', execComment: '배정 의견', organizationId: 'teamB1' });
    // 등급이 없는 채 옮겨 온 사람이 있으면 미배정으로 센다(없는 사람으로 치지 않는다)
    reset();
    for (const uid of ['b1', 'leadB1', 'master']) fresh(uid, 'teamB1', { execGrade: 'B' });
    fresh('a1', 'teamA1');
    move('a1', 'teamB1');
    const blocked = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([blocked.status, blocked.body.error]).toEqual([409, '미배정 1명 — 전원에게 등급을 배정해야 확정할 수 있습니다.']);
  });

  // ── 가리는 칸: 옛 자리의 자격이 문서를 따라가지 않는다(두 자리를 함께 맡은 사람) ──
  const pick = d => [d.leadComment, d.hqComment, d.execGrade, d.reviseComment, d.execConfirmedBy];

  it('겸직 확정자(독립 팀의 책임자이면서 본부장) — 그 팀에서 본부 산하로 옮겨 간 사람의 확정 정보는 더는 받지 못한다(문서에는 옛 팀이 적힌 그대로)', async () => {
    seed('organizations', 'teamX', { ...ORG.teamX, leaderId: 'hqHead' });
    expect(pick((await single('hqHead', 'x1'))[0])).toEqual([L('x1'), H('x1'), 'S', R('x1'), 'execA']);      // 옮기기 전: 그 팀의 확정자라 전부
    move('x1', 'teamA1');
    expect(ie('x1').organizationId).toBe('teamX');
    const want = [L('x1'), H('x1'), undefined, undefined, undefined];                                       // 옮긴 뒤: 본부장으로서 2차 의견까지만
    expect(pick((await single('hqHead', 'x1'))[0])).toEqual(want);
    expect(pick((await every('hqHead')).find(e => e.userId === 'x1'))).toEqual(want);
    expect(pick((await byOrg('hqHead', 'teamA1')).find(e => e.userId === 'x1'))).toEqual(want);
  });

  it('겸직 본부장(본부장이면서 다른 부문 팀의 팀장) — 본부 산하에서 그 팀으로 옮겨 간 사람의 2차 의견(남이 쓴 것)은 더는 받지 못한다', async () => {
    reset({ users: { leadB1: { role: 'MEMBER', organizationId: 'teamB1' } } });
    seed('organizations', 'teamB1', { ...ORG.teamB1, leaderId: 'hqHead' });
    seed('individualEvaluations', 'ev_a1', { ...evalDoc('a1'), hqReviewedBy: 'someoneElse' });
    expect(pick((await single('hqHead', 'a1'))[0])).toEqual([L('a1'), H('a1'), undefined, undefined, undefined]);      // 옮기기 전: 본부장으로서 2차 의견까지
    move('a1', 'teamB1');
    const want = [L('a1'), undefined, undefined, undefined, undefined];                                                // 옮긴 뒤: 그 팀의 팀장으로서 1차 추천만
    expect(pick((await single('hqHead', 'a1'))[0])).toEqual(want);
    expect(pick((await every('hqHead')).find(e => e.userId === 'a1'))).toEqual(want);
    expect(pick((await byOrg('hqHead', 'teamB1')).find(e => e.userId === 'a1'))).toEqual(want);
  });

  // ── 본부 확정(1차)을 받은 채 다른 평가 단위로 옮긴 사람 ──
  /** 2단계 단위에서 본부 확정(1차)까지 받은 문서 */
  const unitConfirmed = (uid, organizationId, execGrade = 'B') => fresh(uid, organizationId, {
    status: 'HQ_REVIEWED', execGrade, execComment: '옛 단위 의견', unitConfirmedBy: 'hqHead', unitConfirmedAt: Timestamp.now(),
  });
  const CARRIED = ' (본부 확정 표식이 남아 있던 평가 — 단독 확정 단위라 지금의 확정자가 다시 정함)';
  const LOCKED = '이미 확정되어 수정할 수 없습니다. (수정요청 또는 HR 쿼터 재조정 필요)';

  it('본부 확정을 받은 뒤 단독 확정 단위로 옮겨 온 사람 — 새 확정자가 다시 배정·해제하고, 평가완료 때 함께 최종 확정된다(조용히 빠지지 않는다)', async () => {
    // B부문(단독 확정 — 위에 최종 확정자가 없다) 배분표: A 1 · B 3 · C 1. a1 은 다른 단위에서 B등급으로 본부 확정된 채 B1팀으로 옮겨 왔다
    for (const uid of ['b1', 'leadB1']) fresh(uid, 'teamB1', { execGrade: 'B' });
    fresh('master', 'teamB1', { execGrade: 'C' });
    unitConfirmed('a1', 'teamA1');
    move('a1', 'teamB1');
    expect((await grade('execA', { op: 'assign', userId: 'a1', grade: 'A', comment: '' })).status).toBe(403);      // 옛 단위의 확정자는 손대지 못한다
    // 새 확정자가 등급을 바꾸고, 풀고, 다시 배정한다
    const re = await grade('execB', { op: 'assign', userId: 'a1', grade: 'A', comment: '새 확정자 의견' });
    expect([re.status, re.body.error]).toEqual([200, undefined]);
    expect(ie('a1')).toMatchObject({ execGrade: 'A', execComment: '새 확정자 의견', organizationId: 'teamB1' });
    const off = await grade('execB', { op: 'unassign', userId: 'a1' });
    expect([off.status, off.body.error, ie('a1').execGrade]).toEqual([200, undefined, undefined]);
    const none = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([none.status, none.body.error]).toEqual([409, '미배정 1명 — 전원에게 등급을 배정해야 확정할 수 있습니다.']);
    expect((await grade('execB', { op: 'assign', userId: 'a1', grade: 'B', comment: '다시 배정' })).status).toBe(200);
    // 평가완료 — 옮겨 온 사람까지 전원이 최종 확정된다
    const res = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([res.status, res.body.error, res.body.role, res.body.count, res.body.total]).toEqual([200, undefined, 'SOLE', 4, 4]);
    expect(['a1', 'b1', 'leadB1', 'master'].map(u => [ie(u).status, ie(u).execConfirmedBy])).toEqual(Array(4).fill(['EXEC_CONFIRMED', 'execB']));
    expect(ie('a1')).toMatchObject({ execGrade: 'B', execComment: '다시 배정' });
    expect(readAll('auditLogs').map(l => [l.actorId, l.targetId, l.details.replace(`${YEAR}년 평가 / `, '')])).toEqual([
      ['execB', 'a1', `execGrade: B → A${CARRIED}`],
      ['execB', 'a1', `execGrade: A → ∅ (배정 해제)${CARRIED}`],
      ['execB', 'a1', `execGrade: ∅ → B${CARRIED}`],
      ['execB', 'divB', 'B부문 평가완료(최종 확정) 4명 (본부 확정 표식이 남아 있던 1명 포함)'],
    ]);
    // 최종 확정 뒤에는 새 확정자도 고치지 못한다
    for (const op of ['assign', 'unassign']) {
      const r = await grade('execB', { op, userId: 'a1', grade: 'A', comment: '' });
      expect([op, r.status, r.body.error]).toEqual([op, 409, LOCKED]);
    }
  });

  it('옮겨 온 사람의 등급에 손대지 않고 평가완료만 해도 함께 최종 확정된다 — 그 등급이 배분표를 넘으면 확정 전체가 거절된다', async () => {
    for (const uid of ['b1', 'leadB1', 'master']) fresh(uid, 'teamB1', { execGrade: 'B' });
    unitConfirmed('a1', 'teamA1');                               // B — B 자리(3명)가 넘친다
    move('a1', 'teamB1');
    const over = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([over.status, over.body.error]).toEqual([409, '배분표를 넘는 등급이 있습니다 — B등급 4명(배분 3명). 등급을 조정한 뒤 확정해 주세요.']);
    expect(['a1', 'b1'].map(u => ie(u).status)).toEqual(['HQ_REVIEWED', 'LEAD_REVIEWED']);      // 아무도 확정되지 않았다
    unitConfirmed('a1', 'teamA1', 'A');
    const res = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([res.status, res.body.error, res.body.count, res.body.total]).toEqual([200, undefined, 4, 4]);
    // 누가 본부 확정을 했는지는 기록으로 남는다
    expect(ie('a1')).toMatchObject({ status: 'EXEC_CONFIRMED', execConfirmedBy: 'execB', execGrade: 'A', execComment: '옛 단위 의견', unitConfirmedBy: 'hqHead', organizationId: 'teamB1' });
    expect(readAll('auditLogs').map(l => l.details)).toEqual([`${YEAR}년 평가 / B부문 평가완료(최종 확정) 4명 (본부 확정 표식이 남아 있던 1명 포함)`]);
    expect((await grade('execB', { op: 'unitConfirm', unitId: 'divB' })).body.error).toBe('이미 확정되었습니다.');
  });

  describe('2단계 단위(본부 확정 → 최종 확정)에서는 종전대로다', () => {
    // A2팀을 평가 단위로 지정한다 — 팀장(leadA2)이 본부 확정(1차), 위의 임원(execA)이 최종 확정(2차). x1 은 다른 단위에서 A등급으로 본부 확정된 채 옮겨 왔다
    beforeEach(() => {
      seed('organizations', 'teamA2', { ...ORG.teamA2, isEvalUnit: true });
      seed('divisionGradeQuotas', `teamA2_${YEAR}`, { organizationId: 'teamA2', cycleYear: YEAR, orgGrade: 'B', totalMembers: 4, quotaA: 1, quotaB: 3, quotaC: 1, quotaD: 0, quotaE: 0, status: 'CONFIRMED' });
      for (const uid of ['a3', 'admin', 'leadA2']) fresh(uid, 'teamA2', { execGrade: 'B' });
      unitConfirmed('x1', 'teamX', 'A');
      move('x1', 'teamA2');
    });
    const roles = uid => buildEvalWriteCtx({ id: uid, ...read('users', uid) }, readAll('organizations'), readAll('users')).confirmRoleOfUnit('teamA2');

    it('옮겨 온 사람의 본부 확정은 새 본부 확정자를 묶는다 — 본부 확정은 그 사람을 건너뛰고, 최종 확정자가 함께 최종 확정한다', async () => {
      expect([roles('leadA2'), roles('execA'), roles('leadX')]).toEqual(['UNIT', 'FINAL', null]);
      for (const op of ['assign', 'unassign']) {
        const r = await grade('leadA2', { op, userId: 'x1', grade: 'C', comment: '' });
        expect([op, r.status, r.body.error]).toEqual([op, 409, LOCKED]);
      }
      const early = await grade('execA', { op: 'unitConfirm', unitId: 'teamA2' });
      expect([early.status, early.body.error]).toEqual([409, '본부 확정 대기 중입니다. (미확정 3명) 본부 임원의 본부 확정 후 최종 확정할 수 있습니다.']);
      const unit = await grade('leadA2', { op: 'unitConfirm', unitId: 'teamA2' });
      expect([unit.status, unit.body.error, unit.body.role, unit.body.count, unit.body.total]).toEqual([200, undefined, 'UNIT', 3, 4]);
      const fin = await grade('execA', { op: 'unitConfirm', unitId: 'teamA2' });
      expect([fin.status, fin.body.error, fin.body.role, fin.body.count, fin.body.total]).toEqual([200, undefined, 'FINAL', 4, 4]);
      expect(ie('x1')).toMatchObject({ status: 'EXEC_CONFIRMED', execConfirmedBy: 'execA', execGrade: 'A', unitConfirmedBy: 'hqHead', organizationId: 'teamA2' });
      expect(readAll('auditLogs').map(l => l.details.replace(`${YEAR}년 평가 / `, ''))).toEqual(['A2팀 본부 확정 3명', 'A2팀 최종 확정 4명']);
    });

    it('최종 확정자가 수정요청으로 풀면 새 본부 확정자가 그 사람의 등급을 다시 정한다', async () => {
      const back = await grade('execA', { op: 'revise', unitId: 'teamA2', comment: '다시 봐 주세요' });
      expect([back.status, back.body.error, back.body.count]).toEqual([200, undefined, 1]);            // 본부 확정 상태인 것은 옮겨 온 한 사람뿐
      expect([ie('x1').status, ie('x1').unitConfirmedBy, ie('x1').reviseBy, ie('x1').execGrade]).toEqual(['LEAD_REVIEWED', '', 'execA', 'A']);
      const re = await grade('leadA2', { op: 'assign', userId: 'x1', grade: 'C', comment: '새 단위 의견' });
      expect([re.status, re.body.error, ie('x1').execGrade]).toEqual([200, undefined, 'C']);
      const unit = await grade('leadA2', { op: 'unitConfirm', unitId: 'teamA2' });
      expect([unit.status, unit.body.count, unit.body.total]).toEqual([200, 4, 4]);
      expect(ie('x1')).toMatchObject({ status: 'HQ_REVIEWED', unitConfirmedBy: 'leadA2', execGrade: 'C', organizationId: 'teamA2' });
    });
  });

  it('옛 조직에서 윗단계까지 진행된 채 옮겨 온 사람의 추천 칸 — 2차 의견만 남았으면 새 본부장이 이어받고(본부장이 없는 조직이면 새 팀장은 쓰지 못한 채 확정자가 배정한다), 본부 확정 표식이 남았으면 누구도 고치지 못한다', async () => {
    const HQ_LOCK = '상위 검토가 진행되어 의견을 수정·회수할 수 없습니다.';
    const UNIT_LOCK = '상위 확정이 진행되어 의견을 수정·회수할 수 없습니다.';
    /** A1팀에서 1차 추천과 본부장 2차 의견까지 받은 문서 */
    const withHq = (extra = {}) => fresh('a1', 'teamA1', {
      status: 'HQ_REVIEWED', leadGrade: 'B', leadComment: '옛 팀장 추천', leadSubmittedBy: 'leadA1', leadSubmittedAt: Timestamp.now(),
      hqGrade: 'A', hqComment: '옛 본부장 의견', hqReviewedBy: 'hqHead', hqReviewedAt: Timestamp.now(), ...extra,
    });
    // ① 본부장이 없는 조직(B부문 직속 B1팀)으로 옮겨 온 경우 — 새 팀장은 쓰지도 회수하지도 못하고, 옛 2차 의견이 남은 채 확정자가 배정한다
    withHq();
    move('a1', 'teamB1');
    for (const op of ['opinion', 'withdrawOpinion']) {
      const r = await grade('leadB1', { op, userId: 'a1', grade: 'C', comment: '새 팀장' });
      expect([op, r.status, r.body.error]).toEqual([op, 409, HQ_LOCK]);
    }
    const as = await grade('execB', { op: 'assign', userId: 'a1', grade: 'A', comment: '새 확정자' });
    expect([as.status, as.body.error]).toEqual([200, undefined]);
    expect(ie('a1')).toMatchObject({ status: 'HQ_REVIEWED', leadSubmittedBy: 'leadA1', hqReviewedBy: 'hqHead', hqGrade: 'A', execGrade: 'A', organizationId: 'teamB1' });

    // ② 본부장이 있는 조직으로 옮겨 온 경우 — 새 본부장이 옛 2차 의견을 이어받아 회수하면 새 팀장이 1차 추천을 이어받는다
    const withHqB = () => {
      reset();
      seed('organizations', 'hqB', { name: 'B본부', type: 'HEADQUARTERS', parentId: 'divB', leaderId: 'hqBHead' });
      seed('organizations', 'teamB1', { ...ORG.teamB1, parentId: 'hqB' });
      seed('users', 'hqBHead', { isActive: true, name: '이름-hqBHead', role: 'TEAM_LEAD', organizationId: 'hqB' });
    };
    withHqB();
    withHq();
    move('a1', 'teamB1');
    expect((await grade('leadB1', { op: 'opinion', userId: 'a1', grade: 'C', comment: '새 팀장' })).body.error).toBe(HQ_LOCK);
    expect((await grade('hqHead', { op: 'withdrawOpinion', userId: 'a1' })).status).toBe(403);          // 옛 본부장은 더는 손대지 못한다
    const wd = await grade('hqBHead', { op: 'withdrawOpinion', userId: 'a1' });
    expect([wd.status, wd.body.error]).toEqual([200, undefined]);
    expect([ie('a1').status, ie('a1').hqGrade, ie('a1').hqReviewedBy, ie('a1').leadSubmittedBy]).toEqual(['LEAD_REVIEWED', undefined, undefined, 'leadA1']);
    const lead = await grade('leadB1', { op: 'opinion', userId: 'a1', grade: 'C', comment: '새 팀장 추천' });
    expect([lead.status, lead.body.error]).toEqual([200, undefined]);
    expect(ie('a1')).toMatchObject({ leadGrade: 'C', leadComment: '새 팀장 추천', leadSubmittedBy: 'leadB1', status: 'LEAD_REVIEWED', organizationId: 'teamB1' });
    expect(readAll('auditLogs').map(l => [l.actorId, l.details.replace(`${YEAR}년 평가 / `, '')])).toEqual([
      ['hqBHead', '본부장 의견 회수 (hqGrade: A → ∅) · 작성자 이름-hqHead(지금 이 추천을 쓸 자격이 없음)의 의견을 이름-hqBHead 이(가) 회수'],
      ['leadB1', 'leadGrade: B → C · 작성자 변경: 이름-leadA1 → 이름-leadB1 (종전 작성자는 지금 이 추천을 쓸 자격이 없음)'],
    ]);

    // ③ 본부 확정 표식까지 남은 문서 — 추천·의견은 새 팀장도 새 본부장도 고치지 못한다(등급은 확정 단계의 규칙대로 — 위의 시험들)
    withHqB();
    withHq({ execGrade: 'B', unitConfirmedBy: 'hqHead', unitConfirmedAt: Timestamp.now() });
    move('a1', 'teamB1');
    for (const [actor, op] of [['leadB1', 'opinion'], ['leadB1', 'withdrawOpinion'], ['hqBHead', 'opinion'], ['hqBHead', 'withdrawOpinion']]) {
      const r = await grade(actor, { op, userId: 'a1', grade: 'C', comment: '새 의견' });
      expect([actor, op, r.status, r.body.error]).toEqual([actor, op, 409, UNIT_LOCK]);
    }
    expect([ie('a1').leadSubmittedBy, ie('a1').hqReviewedBy, ie('a1').organizationId]).toEqual(['leadA1', 'hqHead', 'teamA1']);      // 아무것도 바뀌지 않았다
  });

  it('판정 함수 — 본부 확정 표식은 단독 확정자를 묶지 않는다(본부 확정자·최종 확정자·확정자가 아닌 사람은 묶는다)', () => {
    const marked = { status: 'HQ_REVIEWED', unitConfirmedBy: 'hqHead' };
    expect(['SOLE', 'UNIT', 'FINAL', null, undefined].map(r => unitConfirmBinds(marked, r))).toEqual([false, true, true, true, true]);
    // 표식이 없거나(2차 의견만 제출된 상태) 이미 최종 확정된 문서는 누구에게도 '본부 확정'이 아니다
    for (const e of [null, undefined, {}, { status: 'HQ_REVIEWED' }, { status: 'HQ_REVIEWED', unitConfirmedBy: '' }, { status: 'LEAD_REVIEWED', unitConfirmedBy: 'hqHead' }, { status: 'EXEC_CONFIRMED', unitConfirmedBy: 'hqHead' }]) {
      expect([text(e), ['SOLE', 'UNIT', 'FINAL', null].map(r => unitConfirmBinds(e, r))]).toEqual([text(e), [false, false, false, false]]);
    }
  });

  it('옮겨 간 사람은 옛 평가 단위의 인원이 아니다 — 자리를 비워 주고 옛 단위의 확정을 막지 않으며, 옛 단위가 확정해도 그 사람의 문서는 그대로다', async () => {
    // B부문의 A 자리는 1명. b1 이 A 를 배정받은 채(확정 전) A2팀으로 옮겨 갔고, x1 이 B1팀으로 옮겨 왔다
    fresh('b1', 'teamB1', { execGrade: 'A' });
    for (const uid of ['leadB1', 'master']) fresh(uid, 'teamB1', { execGrade: 'B' });
    fresh('x1', 'teamX');
    move('b1', 'teamA2');
    move('x1', 'teamB1');
    const a = await grade('execB', { op: 'assign', userId: 'x1', grade: 'A', comment: '' });           // b1 의 A 는 더는 B부문의 자리를 차지하지 않는다
    expect([a.status, a.body.error]).toEqual([200, undefined]);
    const res = await grade('execB', { op: 'unitConfirm', unitId: 'divB' });
    expect([res.status, res.body.error, res.body.count, res.body.total]).toEqual([200, undefined, 3, 3]);
    expect([ie('b1').status, ie('b1').execGrade, ie('b1').execConfirmedBy, ie('b1').organizationId]).toEqual(['LEAD_REVIEWED', 'A', undefined, 'teamB1']);
    // 옛 확정자는 떠난 사람의 등급에 손대지 못하고, 받지도 못한다
    for (const op of ['assign', 'unassign']) expect([op, (await grade('execB', { op, userId: 'b1', grade: 'B', comment: '' })).status]).toEqual([op, 403]);
    expect(await single('execB', 'b1')).toEqual([]);
  });

  it('배정 해제는 재직 중인 팀원·팀장에게만 — 퇴사한 사람의 문서는 확정자가 읽지도 고치지도 못한다(휴직자에게 남은 등급은 종전대로 푼다)', async () => {
    const DENIED = '이 대상자의 등급 배정을 해제할 권한이 없습니다.';
    fresh('b1', 'teamB1', { execGrade: 'A' });
    seed('users', 'b1', { ...read('users', 'b1'), isActive: false });
    const gone = await grade('execB', { op: 'unassign', userId: 'b1' });
    expect([gone.status, gone.body.error, ie('b1').execGrade]).toEqual([403, DENIED, 'A']);
    expect(await single('execB', 'b1')).toEqual([]);
    // 등급이 없는 문서와 같은 답이다 — 퇴사한 사람에게 등급이 남아 있는지 알려 주지 않는다
    fresh('b1', 'teamB1');
    const empty = await grade('execB', { op: 'unassign', userId: 'b1' });
    expect([empty.status, empty.body.error]).toEqual([403, DENIED]);
    // 평가 대상이 아닌 역할(임원)의 계정
    reset();
    fresh('b1', 'teamB1', { execGrade: 'A' });
    seed('users', 'b1', { ...read('users', 'b1'), role: 'EXECUTIVE' });
    expect([(await grade('execB', { op: 'unassign', userId: 'b1' })).status, ie('b1').execGrade]).toEqual([403, 'A']);
    // 휴직 처리된 사람(재직 중) — 배정 뒤 휴직한 사람에게 남은 등급은 풀 수 있다
    reset();
    fresh('b1', 'teamB1', { execGrade: 'A' });
    seed('users', 'b1', { ...read('users', 'b1'), isOnLeave: true });
    const leave = await grade('execB', { op: 'unassign', userId: 'b1' });
    expect([leave.status, leave.body.error, ie('b1').execGrade]).toEqual([200, undefined, undefined]);
  });

  it('자기평가·육성면담서·연말평가: 주인 칸(userId)이 없는 옛 문서는 문서 ID 의 사람 것으로 본다 — 한 건 조회와 여러 건 조회가 같다', async () => {
    for (const c of FORMS) { const d = read(c, `a1_${YEAR}`); delete d.userId; seed(c, `a1_${YEAR}`, d); }
    const ids = list => list.map(d => d.id).sort();
    const A1 = `a1_${YEAR}`, A3 = `a3_${YEAR}`;
    for (const c of FORMS) {
      expect([c, ids(await formOne('leadA1', c, 'a1')), ids(await formMany('leadA1', c, ['a1', 'a3']))]).toEqual([c, [A1], [A1]]);
      expect([c, ids(await formOne('leadA2', c, 'a1')), ids(await formMany('leadA2', c, ['a1', 'a3']))]).toEqual([c, [], [A3]]);
      expect([c, ids(await formOne('a1', c, 'a1')), ids(await formMany('a1', c, ['a1', 'a3']))]).toEqual([c, [A1], [A1]]);      // 본인
    }
    move('a1', 'teamA2');
    for (const c of FORMS) {
      expect([c, ids(await formOne('leadA1', c, 'a1')), ids(await formMany('leadA1', c, ['a1', 'a3']))]).toEqual([c, [], []]);
      expect([c, ids(await formOne('leadA2', c, 'a1')), ids(await formMany('leadA2', c, ['a1', 'a3']))]).toEqual([c, [A1], [A1, A3]]);
    }
  });

  it('문서 경로에 쓸 수 없는 값이 요청에 섞여도 오류로 끝나지 않는다 — 없는 사람으로 본다(다른 사람의 자료가 대신 나가지도 않는다)', async () => {
    for (const v of ['a/b', 'a/b/c', '.', '..', '__x__', 'x'.repeat(200), 7, true, ['a1'], { id: 'a1' }]) {
      const tag = text(v).slice(0, 24);
      for (const uid of ['leadA1', 'execA', 'a2']) {
        const i1 = await call(individualPOST, uid, { mode: 'single', userId: v, year: YEAR });
        expect([tag, uid, i1.status, i1.body.evals]).toEqual([tag, uid, 200, []]);
        const f1 = await call(formsPOST, uid, { collection: 'selfEvaluations', mode: 'single', userId: v, year: YEAR });
        expect([tag, uid, f1.status, f1.body.docs]).toEqual([tag, uid, 200, []]);
      }
      const f2 = await call(formsPOST, 'leadA1', { collection: 'selfEvaluations', mode: 'byUsers', userIds: [v, 'a1', v], year: YEAR });
      expect([tag, f2.status, who(f2.body.docs ?? [])]).toEqual([tag, 200, ['a1']]);
      const f3 = await call(formsPOST, 'leadA1', { collection: 'selfEvaluations', mode: 'byUsers', userIds: [v], year: YEAR });
      expect([tag, f3.status, f3.body.docs]).toEqual([tag, 200, []]);
      // 근태 — 글자가 아니거나 경로 글자가 들었거나 너무 긴 값은 형식 오류로 돌려보내고, 그 밖의 값은 없는 사람으로 본다(전체 열람자가 물어도 같다)
      const badFormat = typeof v !== 'string' || v.includes('/') || v.length > 128;
      for (const uid of ['leadA1', 'master']) {
        const at = await call(attendancePOST, uid, { year: YEAR, userId: v });
        expect([tag, uid, at.status, at.body.docs, at.body.error]).toEqual(badFormat ? [tag, uid, 400, undefined, 'userId 형식이 올바르지 않습니다.'] : [tag, uid, 200, [], undefined]);
      }
    }
    // 평가 문서의 주인 칸에 그런 값이 든 문서가 있어도 목록 조회가 오류로 끝나지 않는다
    for (const [i, v] of ['a/b', '..', '__x__', 7].entries()) seed('individualEvaluations', `ev_odd${i}`, { ...evalDoc('a1'), userId: v });
    for (const uid of ['leadA1', 'execA']) {
      const all = await call(individualPOST, uid, { mode: 'all', year: YEAR });
      expect([uid, all.status, who(all.body.evals).includes('a1'), all.body.evals.every(e => typeof e.userId === 'string' && USER[e.userId])]).toEqual([uid, 200, true, true]);
    }
  });

  it('판정 함수 — 주인의 지금 소속: 계정 없음·비활성·소속 없음이면 null, 활성 표시 칸이 없으면 재직자', () => {
    expect(evalOwnerOrgId({ isActive: true, organizationId: 'teamA1' })).toBe('teamA1');
    expect(evalOwnerOrgId({ organizationId: 'teamA1' })).toBe('teamA1');
    expect(evalOwnerOrgId({ isActive: 'false', organizationId: 'teamA1' })).toBe('teamA1');     // 정확히 false 일 때만 비활성(다른 서버 경로와 같은 기준)
    for (const none of [null, undefined, { isActive: false, organizationId: 'teamA1' }, { isActive: true }, { organizationId: '' }, { organizationId: null }, { organizationId: 7 }, { organizationId: ['teamA1'] }]) {
      expect([text(none), evalOwnerOrgId(none)]).toEqual([text(none), null]);
    }
    expect([isPlainDocId('a1'), isPlainDocId(''), isPlainDocId('a/b'), isPlainDocId(7), isPlainDocId(null), isPlainDocId('x'.repeat(129)), isPlainDocId('x'.repeat(128))]).toEqual([true, false, false, false, false, false, true]);
    // Firestore 가 문서 id 로 받지 않는 값 — '.' · '..' · '__이름__' 꼴. 비슷하지만 쓸 수 있는 값은 그대로 받는다
    expect(['.', '..', '__x__', '____', '__a.b__'].map(isPlainDocId)).toEqual([false, false, false, false, false]);
    expect(['...', '.a', 'a.', 'a..b', '__x', 'x__', '_x_', '__x_', 'a__b__'].map(isPlainDocId)).toEqual(Array(9).fill(true));
  });

  it('판정 함수 — 평가 문서가 지금 어느 조직의 것인가(HR 화면의 조직별 묶음): 주인의 지금 소속이 먼저, 주인을 모르면 문서에 적힌 소속', () => {
    const users = [{ id: 'a1', organizationId: 'teamB1' }, { id: 'a2', organizationId: '' }, { id: 'a3' }, { id: 'x9', organizationId: 7 }];
    expect(evalRecordOrgId({ userId: 'a1', organizationId: 'teamA1' }, users)).toBe('teamB1');     // 옮겨 간 사람 — 지금 소속
    expect(evalRecordOrgId({ userId: 'a1' }, users)).toBe('teamB1');                               // 문서에 소속이 없어도
    expect(evalRecordOrgId({ userId: 'a2', organizationId: 'teamA1' }, users)).toBe('teamA1');     // 소속이 비어 있는 사람 — 문서에 적힌 소속
    expect(evalRecordOrgId({ userId: 'a3', organizationId: 'teamA2' }, users)).toBe('teamA2');
    expect(evalRecordOrgId({ userId: 'x9', organizationId: 'teamX' }, users)).toBe('teamX');
    expect(evalRecordOrgId({ userId: 'gone', organizationId: 'teamA1' }, users)).toBe('teamA1');   // 목록에 없는 사람(삭제된 계정)
    for (const none of [{ userId: 'gone' }, { userId: 'a2', organizationId: '' }, { userId: 'a3', organizationId: 7 }, { organizationId: null }, {}]) {
      expect([text(none), evalRecordOrgId(none, users)]).toEqual([text(none), null]);
    }
    expect(evalRecordOrgId({ userId: 'a1', organizationId: 'teamA1' }, [])).toBe('teamA1');
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('⑫ 권한 변경 감시 — 소속 변경은 팀원도 알린다(평가 자료의 열람이 사람의 현재 소속을 따르므로)', () => {
  const docs = map => Object.entries(map).map(([id, d]) => ({ id, data: () => d }));
  const ORGS = {
    teamA1: { name: 'A1팀', type: 'TEAM', parentId: 'hqA', leaderId: 'leadA1' },
    teamB1: { name: 'B1팀', type: 'TEAM', parentId: 'divB', leaderId: 'leadB1' },
  };
  const PEOPLE = {
    a1: { name: '김팀원', email: 'a1@x.test', role: 'MEMBER', organizationId: 'teamA1', isActive: true },
    leadA1: { name: '박팀장', email: 'la1@x.test', role: 'TEAM_LEAD', organizationId: 'teamA1', isActive: true },
    old: { name: '최퇴사', email: 'old@x.test', role: 'MEMBER', organizationId: 'teamA1', isActive: false },
  };
  const snap = (users, orgs = ORGS) => buildPrivilegeSnapshot(docs(users), docs(orgs));
  const diff = (after, before = PEOPLE) => diffPrivilegeSnapshots(snap(before), snap(after));

  it('팀원의 소속이 바뀌면 알린다 — 종전에는 팀장·임원급의 소속 변경만 알렸다', () => {
    expect(diff({ ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: 'teamB1' } })).toEqual(['김팀원(팀원): 소속 A1팀 → B1팀']);
    expect(diff({ ...PEOPLE, leadA1: { ...PEOPLE.leadA1, organizationId: 'teamB1' } })).toEqual(['박팀장(팀장): 소속 A1팀 → B1팀']);
    // 소속을 비우거나 새로 넣는 것, 없는 조직으로 옮기는 것도 변경이다
    expect(diff({ ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: null } })).toEqual(['김팀원(팀원): 소속 A1팀 → 없음']);
    expect(diff(PEOPLE, { ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: '' } })).toEqual(['김팀원(팀원): 소속 없음 → A1팀']);
    expect(diff({ ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: 'gone' } })).toEqual(['김팀원(팀원): 소속 A1팀 → (알 수 없는 조직)']);
    // 퇴사(비활성)한 사람의 소속을 바꾼 것도 알린다 — 다시 활성화하면 그 조직의 책임자가 기록을 보게 된다
    expect(diff({ ...PEOPLE, old: { ...PEOPLE.old, organizationId: 'teamB1' } })).toEqual(['최퇴사(팀원): 소속 A1팀 → B1팀']);
  });

  it('소속과 역할이 함께 바뀌면 둘 다 알린다 · 권한과 무관한 변경(이름)과 변경 없음은 알리지 않는다', () => {
    expect(diff({ ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: 'teamB1', role: 'TEAM_LEAD' } })).toEqual([
      '김팀원: 역할 팀원 → 팀장', '김팀원(팀장): 소속 A1팀 → B1팀']);
    expect(diff({ ...PEOPLE, a1: { ...PEOPLE.a1, name: '김개명' } })).toEqual([]);
    expect(diff(PEOPLE)).toEqual([]);
    // 새로 등록된 팀원은 알리지 않는다(종전과 같다) — 평가 자료가 아직 없는 사람이다
    expect(diff({ ...PEOPLE, n1: { name: '신입', email: 'n1@x.test', role: 'MEMBER', organizationId: 'teamB1', isActive: true } })).toEqual([]);
  });

  it('팀원의 소속 변경은 다른 변경 뒤에 둔다 — 역할·책임자 변경이 알림의 앞줄을 차지한다(종전부터 알리던 변경들 사이의 순서는 그대로)', () => {
    const after = { ...PEOPLE, a1: { ...PEOPLE.a1, organizationId: 'teamB1' }, leadA1: { ...PEOPLE.leadA1, organizationId: 'teamB1' } };
    const orgsAfter = { ...ORGS, teamA1: { ...ORGS.teamA1, leaderId: 'a1' } };
    expect(diffPrivilegeSnapshots(snap(PEOPLE), snap(after, orgsAfter))).toEqual([
      '박팀장(팀장): 소속 A1팀 → B1팀', '조직 A1팀: 책임자 박팀장 → 김팀원', '김팀원(팀원): 소속 A1팀 → B1팀']);
  });

  it('감사 로그 나누기 — 한도 안이면 한 건(종전과 같은 글), 넘으면 줄 단위로 여러 건, 건수 한도를 넘는 줄은 마지막 건에 건수만 적는다', () => {
    expect(chunkPrivilegeDetails(['가', '나', '다'])).toEqual(['가 / 나 / 다']);
    expect(chunkPrivilegeDetails([])).toEqual([]);
    const lines = Array.from({ length: 200 }, (_, i) => `사람${String(i).padStart(3, '0')}(팀원): 소속 A1팀 → B1팀`);
    const parts = chunkPrivilegeDetails(lines);
    expect([parts.length > 1, parts.every(d => d.length <= 2800)]).toEqual([true, true]);
    expect(parts.flatMap(d => d.split(' / '))).toEqual(lines);                                       // 빠진 줄도 겹친 줄도 없다
    // 경계 — 꼭 맞으면 한 건에 담고, 한 글자라도 넘으면 다음 건으로
    expect(chunkPrivilegeDetails(['aaaa', 'bbbb', 'cc'], 11)).toEqual(['aaaa / bbbb', 'cc']);
    expect(chunkPrivilegeDetails(['aaaa', 'bbbbb'], 11)).toEqual(['aaaa', 'bbbbb']);
    // 건수 한도 — 정확히 한도까지는 생략이 없고, 넘으면 마지막 건에 남은 줄 수를 적는다
    const five = ['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc', 'dddddddddd', 'eeeeeeeeee'];
    expect(chunkPrivilegeDetails(five.slice(0, 3), 20, 3)).toEqual(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc']);
    expect(chunkPrivilegeDetails(five, 20, 3)).toEqual(['aaaaaaaaaa', 'bbbbbbbbbb', 'cccccccccc / … 외 2건']);
    expect(chunkPrivilegeDetails(five.slice(0, 2), 20, 1)).toEqual(['aaaaaaaaaa / … 외 1건']);
    // 한 줄이 한도보다 길면 그 줄만 자른다
    expect(chunkPrivilegeDetails(['x'.repeat(30), 'yy'], 20)).toEqual(['x'.repeat(20) + ' …', 'yy']);
  });

  it('주기 스캔 — 한 번에 많은 사람이 옮겨도 감사 로그에는 전부 남는다(여러 건으로 나눠서). 알림은 앞의 15줄과 나머지 건수이고, 책임자 변경이 맨 앞에 온다', async () => {
    seedAll();
    const ids = Array.from({ length: 120 }, (_, i) => `m${String(i).padStart(3, '0')}`);
    for (const id of ids) seed('users', id, { isActive: true, name: `이름-${id}`, role: 'MEMBER', organizationId: 'teamA1' });
    expect((await scanPrivilegeChanges(fakeDb)).baseline).toBe(true);
    for (const id of ids) seed('users', id, { ...read('users', id), organizationId: 'teamB1' });
    seed('organizations', 'teamA2', { ...ORG.teamA2, leaderId: 'a3' });                              // 같은 주기에 책임자도 바뀌었다
    const r = await scanPrivilegeChanges(fakeDb);
    const moves = ids.map(id => `이름-${id}(팀원): 소속 A1팀 → B1팀`);
    const leader = '조직 A2팀: 책임자 이름-leadA2 → 이름-a3';
    expect([r.changes.length, r.changes[0], r.notified]).toEqual([121, leader, 1]);
    expect(r.changes.slice(1)).toEqual(moves);
    expect(readAll('notifications').map(n => n.userId)).toEqual(['master']);
    expect(readAll('notifications')[0].message.split('\n')).toEqual([
      '권한에 영향을 주는 변경 121건이 감지되었습니다.', `· ${leader}`, ...moves.slice(0, 14).map(m => `· ${m}`),
      '· 외 106건 (감사 로그에서 확인)', '직접 하신 변경이 아니면 사용자 관리·조직 관리에서 확인해 주세요.']);
    const logs = readAll('auditLogs').map(l => [l.action, l.actorId, l.details]).sort((a, b) => a[2].localeCompare(b[2]));
    expect(logs.map(l => l.slice(0, 2))).toEqual(logs.map(() => ['PRIVILEGE_CHANGE_DETECTED', 'system']));
    const details = logs.map(l => l[2]);
    expect(details.length).toBeGreaterThan(1);
    expect(details.map((d, i) => [d.startsWith(`(${i + 1}/${details.length}) `), d.length <= 2800 + 8])).toEqual(details.map(() => [true, true]));
    expect(details.flatMap(d => d.replace(/^\(\d+\/\d+\) /, '').split(' / '))).toEqual([leader, ...moves]);      // 알림에서 생략된 줄까지 전부
  });

  it('주기 스캔 — 팀원의 소속이 바뀌면 HR 마스터에게 알림이 가고 감사 로그에 남는다. 같은 변경을 두 번 알리지 않는다', async () => {
    seedAll();
    expect(await scanPrivilegeChanges(fakeDb)).toEqual({ baseline: true, changes: [], notified: 0 });          // 첫 실행은 기준만 저장
    seed('users', 'a1', { ...read('users', 'a1'), organizationId: 'teamB1' });
    const line = '이름-a1(팀원): 소속 A1팀 → B1팀';
    expect(await scanPrivilegeChanges(fakeDb, { dryRun: true })).toEqual({ baseline: false, changes: [line], notified: 0 });
    expect([readAll('notifications'), readAll('auditLogs')]).toEqual([[], []]);                                  // 미리 보기는 아무것도 쓰지 않는다
    expect(await scanPrivilegeChanges(fakeDb)).toEqual({ baseline: false, changes: [line], notified: 1 });
    expect(readAll('notifications').map(n => [n.userId, n.type, n.message.includes(`· ${line}`)])).toEqual([['master', 'SECURITY_PRIVILEGE_CHANGE', true]]);
    expect(readAll('auditLogs').map(l => [l.action, l.actorId, l.details])).toEqual([['PRIVILEGE_CHANGE_DETECTED', 'system', line]]);
    expect(await scanPrivilegeChanges(fakeDb)).toEqual({ baseline: false, changes: [], notified: 0 });
    expect([readAll('notifications').length, readAll('auditLogs').length]).toEqual([1, 1]);
    // 되돌려 놓으면 그것도 변경으로 알린다(한 주기 안에 바꿨다가 되돌린 것은 견줄 값이 같아 잡히지 않는다 — 이 방식의 한계)
    seed('users', 'a1', { ...read('users', 'a1'), organizationId: 'teamA1' });
    expect((await scanPrivilegeChanges(fakeDb)).changes).toEqual(['이름-a1(팀원): 소속 B1팀 → A1팀']);
  });
});
