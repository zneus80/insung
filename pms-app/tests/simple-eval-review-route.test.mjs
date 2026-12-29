/**
 * 간편평가 연말 세부 실적 내역·평가(/api/simple-eval/plan 의 review* · score* 작업) 검증
 *   — 작성·제출 조건, 평가 순서, 반려·수정, 그리고 누가 어떤 점수를 받아 볼 수 있는지.
 *
 * 에뮬레이터 없이 메모리 안의 시험용 Firestore(tests/helpers/fake-admin.mjs)로 서버 경로를 그대로 부른다.
 *   npx vitest run tests/simple-eval-review-route.test.mjs
 *
 * 조직: 회사 ─ 경영지원부문 ─ 비서실(본부·간편평가, 책임자 실장) ─ 비서팀(책임자 팀장)
 *                         └ 인사팀(표준)
 * 평가 순서: 팀원 → 팀장 → 실장 / 팀장 → 실장 / 실장 → 없음(제출로 끝)
 * 점수는 항목의 가중치가 만점이다(20 · 50 · 30 → 합계 100점).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('firebase-admin/app', async () => (await import('./helpers/fake-admin.mjs')).appModule);
vi.mock('firebase-admin/firestore', async () => (await import('./helpers/fake-admin.mjs')).firestoreModule);
vi.mock('firebase-admin/auth', async () => (await import('./helpers/fake-admin.mjs')).authModule);

import { resetStore, seed, read, Timestamp } from './helpers/fake-admin.mjs';
import { POST } from '../src/app/api/simple-eval/plan/route.ts';

const YEAR = 2027;
const SHEET = uid => `${uid}_${YEAR}`;

const ORG = {
  co: { name: '인성', type: 'COMPANY', parentId: null, leaderId: 'ceo' },
  div: { name: '경영지원부문', type: 'DIVISION', parentId: 'co', leaderId: 'exec' },
  sec: { name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: 'head', isSimpleEval: true },
  secTeam: { name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: 'lead' },
  hr: { name: '인사팀', type: 'TEAM', parentId: 'div', leaderId: 'hrLead' },
};
const USER = {
  head: { name: '김실장', role: 'TEAM_LEAD', organizationId: 'sec', position: '실장' },
  lead: { name: '이팀장', role: 'TEAM_LEAD', organizationId: 'secTeam', position: '팀장' },
  m1: { name: '박팀원', role: 'MEMBER', organizationId: 'secTeam', position: '대리' },
  m2: { name: '최팀원', role: 'MEMBER', organizationId: 'secTeam', position: '' },
  other: { name: '정타팀', role: 'MEMBER', organizationId: 'hr', position: '' },
  hrLead: { name: '한인사', role: 'TEAM_LEAD', organizationId: 'hr', position: '' },
  master: { name: '마스터', role: 'MEMBER', organizationId: 'hr', position: '', isHrAdmin: true, isHrMaster: true },
  admin: { name: '관리자', role: 'MEMBER', organizationId: 'hr', position: '', isHrAdmin: true },
  ceo: { name: '대표', role: 'CEO', organizationId: 'co', position: '' },
  viewer: { name: '조회', role: 'CEO', organizationId: 'co', position: '', isCeoViewer: true },
  exec: { name: '임원', role: 'EXECUTIVE', organizationId: 'div', position: '' },
};
const setUser = (id, patch = {}) => seed('users', id, { isActive: true, ...USER[id], ...patch });
const setOrg = (id, patch = {}) => seed('organizations', id, { ...ORG[id], ...patch });

function seedAll() {
  resetStore();
  seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [2025, 2026] });
  Object.keys(ORG).forEach(id => setOrg(id));
  Object.keys(USER).forEach(id => setUser(id));
}

const call = async (uid, body) => {
  const req = {
    headers: { get: k => (k.toLowerCase() === 'authorization' && uid ? `Bearer ${uid}` : null) },
    json: async () => body,
  };
  const res = await POST(req);
  return { status: res.status, body: await res.json() };
};
const op = (uid, name, extra = {}) => call(uid, { op: name, year: YEAR, ...extra });

const item = (id, section, weight) => ({ id, section, title: `항목 ${id}`, weight, detail: '달성목표', schedule: '연중' });
const PLAN = [item('t1', 'TASK', 20), item('g1', 'GENERAL', 50), item('g2', 'GENERAL', 30)];

const entry = (itemId, content, selfScore) => ({ itemId, content, selfScore });
const ENTRIES = [entry('t1', '과제를 마쳤습니다', 18), entry('g1', '일정 관리 실적', 45), entry('g2', '의전 실적', 28)]; // 합계 91
const SC = (a, b, c) => [{ itemId: 't1', score: a }, { itemId: 'g1', score: b }, { itemId: 'g2', score: c }];
const LEAD_SCORE = SC(17, 40, 25); // 82
const HEAD_SCORE = SC(15, 44, 27); // 86
const LEAD_COMMENT = '팀장이-남긴-의견';
const HEAD_COMMENT = '실장이-남긴-의견';

/** 계획서를 확정 상태로 만든다 */
async function confirmPlan(uid) {
  expect((await op(uid, 'submit', { items: PLAN })).status).toBe(200);
  if (uid === 'm1' || uid === 'm2') expect((await op('lead', 'approve', { userId: uid })).status).toBe(200);
  if (uid !== 'head') expect((await op('head', 'approve', { userId: uid })).status).toBe(200);
  expect(read('simpleEvalSheets', SHEET(uid)).status).toBe('APPROVED');
}
const mentoring = (uid, status = 'SUBMITTED') =>
  seed('mentoringForms', `${uid}_${YEAR}`, { userId: uid, cycleYear: YEAR, status });
const period = iso => seed('evaluationPeriods', String(YEAR), { year: YEAR, startDate: Timestamp.fromDate(new Date(iso)) });

const save = (uid, entries = ENTRIES) => op(uid, 'reviewSave', { entries });
const submit = (uid, entries = ENTRIES) => op(uid, 'reviewSubmit', { entries });
const withdraw = uid => op(uid, 'reviewWithdraw');
const scoreSave = (uid, userId, scores, comment = '') => op(uid, 'scoreSave', { userId, scores, comment });
const score = (uid, userId, scores, comment = '') => op(uid, 'scoreSubmit', { userId, scores, comment });
const reopenScore = (uid, userId) => op(uid, 'scoreReopen', { userId });
const giveBack = (uid, userId, reason) => op(uid, 'reviewReturn', { userId, reason });
const mine = async uid => (await op(uid, 'mine')).body.view;
const get = (uid, userId) => op(uid, 'get', { userId });
const reviewDoc = uid => read('simpleEvalSheets', SHEET(uid)).review;

/** 팀원 m1 의 평가를 끝까지 진행한다(팀장 82점 → 실장 86점) */
async function finishM1() {
  await confirmPlan('m1');
  mentoring('m1');
  expect((await submit('m1')).status).toBe(200);
  expect((await score('lead', 'm1', LEAD_SCORE, LEAD_COMMENT)).status).toBe(200);
  expect((await score('head', 'm1', HEAD_SCORE, HEAD_COMMENT)).status).toBe(200);
  expect(reviewDoc('m1').status).toBe('DONE');
}

beforeEach(seedAll);

describe('세부 실적 내역 — 작성', () => {
  it('계획서가 확정되기 전에는 작성할 수 없다', async () => {
    const v0 = await mine('m1');
    expect(v0.review).toMatchObject({ planApproved: false, status: null, entries: [], selfTotal: null });
    expect(v0.review.can).toEqual({ edit: false, submit: false, withdraw: false, score: false, return: false, reopenScore: false });
    expect((await save('m1')).status).toBe(409);            // 계획서 없음
    await op('m1', 'save', { items: PLAN });
    expect((await save('m1')).status).toBe(409);            // 작성 중
    await op('m1', 'submit', { items: PLAN });
    expect((await submit('m1')).status).toBe(409);          // 승인 요청 중
    expect(read('simpleEvalSheets', SHEET('m1')).review).toBeUndefined();
  });

  it('확정된 계획서 항목마다 실적 내용과 본인 점수를 임시저장한다', async () => {
    await confirmPlan('m1');
    const v0 = await mine('m1');
    expect(v0.review).toMatchObject({ planApproved: true, periodOpen: true, excluded: null, status: null, mentoring: 'NONE' });
    expect(v0.review.entries).toEqual(PLAN.map(i => entry(i.id, '', null)));
    expect(v0.review.can).toMatchObject({ edit: true, submit: true, withdraw: false });

    const r = await save('m1', [entry('g2', '의전 실적', 28)]);
    expect(r.status).toBe(200);
    expect(r.body.notify).toEqual([]);
    expect(r.body.view.review.status).toBe('DRAFT');
    expect(r.body.view.review.entries).toEqual([entry('t1', '', null), entry('g1', '', null), entry('g2', '의전 실적', 28)]);
    expect(r.body.view.review.selfTotal).toBe(28);
    expect(reviewDoc('m1')).toMatchObject({ status: 'DRAFT', scores: [], submittedAt: null });
    // 계획서 자체는 그대로다
    expect(read('simpleEvalSheets', SHEET('m1'))).toMatchObject({ status: 'APPROVED' });
    expect(read('simpleEvalSheets', SHEET('m1')).items).toHaveLength(3);
  });

  it('모양이 틀린 실적은 저장하지 않는다', async () => {
    await confirmPlan('m1');
    const bad = [
      null, 'x',
      [entry('zz', '계획서에 없는 항목', 1)],
      [entry('t1', 'a', 1), entry('t1', 'b', 2)],
      [entry('t1', 'a', 21)],   // 만점(가중치 20)보다 큰 점수
      [entry('g2', 'a', 31)],
      [entry('t1', 'a', -1)],
      [entry('t1', 'a', 1.5)],
      [{ itemId: 't1', content: 3, selfScore: 1 }],
    ];
    for (const entries of bad) expect((await save('m1', entries)).status).toBe(400);
    expect(read('simpleEvalSheets', SHEET('m1')).review).toBeUndefined();
  });

  it('간편평가 대상이 아니면 작성할 수 없고, 확정된 연도·다른 연도에도 쓰지 못한다', async () => {
    for (const uid of ['other', 'master', 'ceo', 'exec', 'admin']) {
      expect((await save(uid)).status).toBe(403);
      expect((await submit(uid)).status).toBe(403);
      expect((await withdraw(uid)).status).toBe(403);
    }
    await confirmPlan('m1');
    for (const year of [2026, 2028]) {
      const r = await call('m1', { op: 'reviewSave', year, entries: ENTRIES });
      expect(r.status).toBe(409);
      expect(r.body.error).toContain('실적 내역');
    }
    const past = await call('m1', { op: 'mine', year: 2026 });
    expect(past.body.view.review.can.edit).toBe(false);
  });
});

describe('세부 실적 내역 — 제출과 회수', () => {
  it('실적 내용이나 본인 점수가 빠지면 제출할 수 없다', async () => {
    await confirmPlan('m1');
    const r = await submit('m1', [entry('t1', '', 18), entry('g1', '실적', null), entry('g2', '실적', 28)]);
    expect(r.status).toBe(400);
    expect(r.body.errors).toHaveLength(2);
    expect(r.body.errors.join(' ')).toContain('실적 내용');
    expect(r.body.errors.join(' ')).toContain('본인 점수');
    expect(read('simpleEvalSheets', SHEET('m1')).review).toBeUndefined();
  });

  it('제출하면 첫 평가자(팀장)에게 알린다', async () => {
    await confirmPlan('m1');
    const r = await submit('m1');
    expect(r.status).toBe(200);
    expect(r.body.view.review).toMatchObject({ status: 'SUBMITTED', selfTotal: 91 });
    expect(r.body.view.review.submittedAt).toBeTruthy();
    expect(r.body.notify).toEqual([{
      userId: 'lead', type: 'SIMPLE_RESULT_SUBMITTED', category: 'EVALUATION',
      title: '실적 내역 평가 요청',
      message: `박팀원님이 ${YEAR}년 세부 실적 내역을 제출했습니다. 평가해 주세요.`,
      link: '/simple-plan?user=m1&view=result',
    }]);
    const doc = read('simpleEvalSheets', SHEET('m1'));
    expect(doc.review).toMatchObject({ status: 'SUBMITTED', scores: [], returned: null, completedAt: null });
    expect(doc.review.entries).toEqual(ENTRIES);
    expect(doc.history.at(-1)).toMatchObject({ type: 'RESULT_SUBMITTED', by: 'm1', byName: '박팀원' });
  });

  it('제출한 뒤에는 바로 고칠 수 없고, 회수하면 다시 고칠 수 있다', async () => {
    await confirmPlan('m1');
    await submit('m1');
    expect((await save('m1')).status).toBe(409);
    expect((await submit('m1')).status).toBe(409);
    expect((await mine('m1')).review.can).toMatchObject({ edit: false, submit: false, withdraw: true });

    const w = await withdraw('m1');
    expect(w.status).toBe(200);
    expect(w.body.view.review).toMatchObject({ status: 'DRAFT', submittedAt: null });
    expect(w.body.view.review.entries).toEqual(ENTRIES); // 적어 둔 내용은 남는다
    expect(w.body.view.review.can).toMatchObject({ edit: true, withdraw: false });
    expect((await withdraw('m1')).status).toBe(409);      // 제출한 것이 없다
    expect((await save('m1', [entry('t1', '고친 실적', 20)])).status).toBe(200);
    expect(read('simpleEvalSheets', SHEET('m1')).history.map(h => h.type).slice(-2)).toEqual(['RESULT_SUBMITTED', 'RESULT_WITHDRAWN']);
  });

  it('평가가 하나라도 제출된 뒤에는 회수할 수 없다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    await score('lead', 'm1', LEAD_SCORE);
    const w = await withdraw('m1');
    expect(w.status).toBe(409);
    expect(w.body.error).toContain('회수할 수 없습니다');
    expect((await mine('m1')).review.can.withdraw).toBe(false);
  });

  it('평가기간 전에는 임시저장만 되고 제출은 되지 않는다', async () => {
    await confirmPlan('m1');
    period('2999-01-01T00:00:00Z');
    const v = await mine('m1');
    expect(v.review).toMatchObject({ periodOpen: false });
    expect(v.review.periodStart).toBe('2999-01-01T00:00:00.000Z');
    expect(v.review.can).toMatchObject({ edit: true, submit: false });
    expect((await save('m1')).status).toBe(200);
    const r = await submit('m1');
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('평가기간');
    expect(reviewDoc('m1').status).toBe('DRAFT');

    period('2000-01-01T00:00:00Z'); // 평가기간이 시작되면 제출된다
    expect((await mine('m1')).review.can.submit).toBe(true);
    expect((await submit('m1')).status).toBe(200);
  });

  it('휴직자·하반기 입사자는 연말 실적·평가에서 빠진다', async () => {
    await confirmPlan('m1');
    setUser('m1', { isOnLeave: true });
    const v = await mine('m1');
    expect(v.review.excluded).toEqual({ reason: 'LEAVE', text: '휴직 처리됨' });
    expect(v.review.can).toMatchObject({ edit: false, submit: false });
    expect((await save('m1')).status).toBe(409);
    expect((await submit('m1')).status).toBe(409);

    setUser('m1', { hireDate: `${YEAR}-08-01` });
    expect((await mine('m1')).review.excluded).toMatchObject({ reason: 'TENURE' });
    expect((await save('m1')).body.error).toContain('입사 6개월 미만');

    setUser('m1', { hireDate: `${YEAR}-03-01` }); // 상반기 입사는 대상
    expect((await mine('m1')).review.excluded).toBeNull();
    expect((await save('m1')).status).toBe(200);
  });

  it('위에 평가자가 없는 실장은 제출로 끝난다 — 본인에게는 제출 완료까지만 보인다', async () => {
    await confirmPlan('head');
    const r = await submit('head');
    expect(r.status).toBe(200);
    expect(r.body.notify).toEqual([]);
    expect(r.body.view.top).toBe(true);
    expect(r.body.view.review).toMatchObject({ status: 'SUBMITTED', completedAt: null, steps: [], scores: [] });
    const doc = read('simpleEvalSheets', SHEET('head'));
    expect(doc.review.status).toBe('DONE');
    expect(doc.review.completedAt).toBeTruthy();
    expect(doc.history.at(-1)).toMatchObject({ type: 'RESULT_SUBMITTED', note: '위 평가자가 없어 제출로 끝남' });
    // 전체 열람자에게는 끝난 것으로 보인다
    expect((await get('master', 'head')).body.view.review).toMatchObject({ status: 'DONE' });
    // 고치려면 회수한다
    expect(r.body.view.review.can.withdraw).toBe(true);
    expect((await withdraw('head')).body.view.review.status).toBe('DRAFT');
  });

  it('평가할 책임자가 한 명도 없으면 제출할 수 없다(임시저장은 된다)', async () => {
    await confirmPlan('m1');
    setOrg('sec', { leaderId: null });
    setOrg('secTeam', { leaderId: null });
    expect((await mine('m1')).review.can).toMatchObject({ edit: true, submit: false });
    expect((await save('m1')).status).toBe(200);
    const r = await submit('m1');
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('평가할 책임자');
  });

  it('실적 내역을 제출한 뒤에는 계획서를 고칠 수 없다', async () => {
    await confirmPlan('m1');
    await save('m1');
    expect((await mine('m1')).can.reopen).toBe(true); // 작성 중에는 고칠 수 있다
    await submit('m1');
    expect((await mine('m1')).can.reopen).toBe(false);
    const r = await op('m1', 'reopen');
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('실적 내역을 제출한 뒤');
    await withdraw('m1');
    expect((await op('m1', 'reopen')).status).toBe(200);
  });

  it('계획서를 고쳐 다시 확정하면 적어 둔 실적을 새 항목에 맞춘다', async () => {
    await confirmPlan('m1');
    await save('m1');
    await op('m1', 'reopen');
    expect((await mine('m1')).review).toMatchObject({ planApproved: false, entries: [] });
    expect((await save('m1')).status).toBe(409); // 계획서가 확정되기 전에는 쓰지 못한다
    const changed = [item('t1', 'TASK', 20), item('g1', 'GENERAL', 40), item('g9', 'GENERAL', 40)];
    await op('m1', 'submit', { items: changed });
    await op('lead', 'approve', { userId: 'm1' });
    await op('head', 'approve', { userId: 'm1' });
    const v = await mine('m1');
    expect(v.review.status).toBe('DRAFT');
    expect(v.review.entries).toEqual([
      entry('t1', '과제를 마쳤습니다', 18),
      entry('g1', '일정 관리 실적', null), // 만점이 50 → 40으로 줄어 45점은 비운다
      entry('g9', '', null),
    ]);
    // 없어진 항목을 그대로 내면 거절한다
    expect((await save('m1', ENTRIES)).status).toBe(400);
  });
});

describe('평가 — 순서와 조건', () => {
  it('팀장 → 실장 차례로 평가하고, 끝나도 본인에게는 알리지 않는다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');

    const early = await score('head', 'm1', HEAD_SCORE);
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('차례가 아닙니다');

    const leadView = (await get('lead', 'm1')).body.view;
    expect(leadView.review.can).toMatchObject({ score: true, return: true, reopenScore: false });
    expect(leadView.review.steps.map(s => [s.label, s.state])).toEqual([['팀장', 'current'], ['실장', 'todo']]);
    expect(leadView.review.entries).toEqual(ENTRIES);
    expect(leadView.review.selfTotal).toBe(91);
    expect((await get('head', 'm1')).body.view.review.can).toMatchObject({ score: false, return: false });

    const a = await score('lead', 'm1', LEAD_SCORE, LEAD_COMMENT);
    expect(a.status).toBe(200);
    expect(a.body.view.review.status).toBe('SUBMITTED');
    expect(a.body.view.review.steps.map(s => s.state)).toEqual(['done', 'current']);
    expect(a.body.notify).toEqual([{
      userId: 'head', type: 'SIMPLE_RESULT_SUBMITTED', category: 'EVALUATION',
      title: '실적 내역 평가 요청',
      message: `박팀원님의 ${YEAR}년 세부 실적 내역이 팀장 평가를 거쳐 올라왔습니다. 평가해 주세요.`,
      link: '/simple-plan?user=m1&view=result',
    }]);
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(409); // 두 번 낼 수 없다

    const b = await score('head', 'm1', HEAD_SCORE, HEAD_COMMENT);
    expect(b.status).toBe(200);
    expect(b.body.notify).toEqual([]); // 평가가 끝나도 본인에게 알리지 않는다
    expect(b.body.view.review).toMatchObject({ status: 'DONE' });
    expect(b.body.view.review.completedAt).toBeTruthy();

    const doc = reviewDoc('m1');
    expect(doc.status).toBe('DONE');
    expect(doc.scores.map(s => [s.orgId, s.label, s.by, s.comment])).toEqual([
      ['secTeam', '팀장', 'lead', LEAD_COMMENT], ['sec', '실장', 'head', HEAD_COMMENT],
    ]);
    expect(doc.scores[0].items).toEqual(LEAD_SCORE);
    expect(read('simpleEvalSheets', SHEET('m1')).history.map(h => h.type).slice(-3)).toEqual(['RESULT_SUBMITTED', 'SCORED', 'SCORED']);
    expect((await score('head', 'm1', HEAD_SCORE)).status).toBe(409); // 끝난 뒤에는 다시 낼 수 없다
  });

  it('팀장의 실적은 실장이 평가한다', async () => {
    await confirmPlan('lead');
    mentoring('lead');
    const s = await submit('lead');
    expect(s.body.notify.map(n => n.userId)).toEqual(['head']);
    expect((await score('head', 'lead', HEAD_SCORE)).status).toBe(200);
    expect(reviewDoc('lead').status).toBe('DONE');
  });

  it('육성면담서가 제출되기 전에는 평가를 제출할 수 없다(임시저장은 된다)', async () => {
    await confirmPlan('m1');
    await submit('m1');
    expect((await get('lead', 'm1')).body.view.review.mentoring).toBe('NONE');
    expect((await scoreSave('lead', 'm1', LEAD_SCORE)).status).toBe(200);
    const r = await score('lead', 'm1', LEAD_SCORE);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('육성면담서');
    mentoring('m1', 'DRAFT');
    expect((await get('lead', 'm1')).body.view.review.mentoring).toBe('DRAFT');
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(409);
    mentoring('m1');
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(200);
  });

  it('점수가 빠졌거나 만점을 넘으면 제출할 수 없다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    const missing = await score('lead', 'm1', [{ itemId: 't1', score: 17 }]);
    expect(missing.status).toBe(400);
    expect(missing.body.errors[0]).toContain('점수를 적지 않은 항목');
    for (const scores of [SC(21, 40, 25), SC(17, 51, 25), SC(-1, 40, 25), SC(17.5, 40, 25), [{ itemId: 'zz', score: 1 }], null]) {
      expect((await score('lead', 'm1', scores)).status).toBe(400);
      expect((await scoreSave('lead', 'm1', scores)).status).toBe(400);
    }
    expect((await score('lead', 'm1', LEAD_SCORE, 'x'.repeat(1001))).status).toBe(400);
    expect(reviewDoc('m1').scores).toEqual([]);
    expect((await score('lead', 'm1', SC(0, 0, 0))).status).toBe(200); // 0점도 점수다
  });

  it('평가 단계의 책임자가 아니면 평가할 수 없다 — 본인, 전체 열람자 포함', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    for (const uid of ['m1', 'm2', 'other', 'hrLead', 'admin', 'master', 'ceo', 'viewer', 'exec']) {
      for (const name of ['scoreSave', 'scoreSubmit']) {
        expect((await op(uid, name, { userId: 'm1', scores: LEAD_SCORE, comment: '' })).status).toBe(403);
      }
      expect((await reopenScore(uid, 'm1')).status).toBe(403);
      expect((await giveBack(uid, 'm1', '사유')).status).toBe(403);
    }
    expect(reviewDoc('m1')).toMatchObject({ status: 'SUBMITTED', scores: [] });
    expect(reviewDoc('m1').drafts).toEqual({});
  });

  it('제출된 실적 내역이 없으면 평가할 수 없다', async () => {
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(409); // 계획서도 없다
    await confirmPlan('m1');
    mentoring('m1');
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(409); // 실적 미작성
    await save('m1');
    expect((await scoreSave('lead', 'm1', LEAD_SCORE)).status).toBe(409); // 작성 중
    expect((await giveBack('lead', 'm1', '사유')).status).toBe(409);
  });

  it('평가 제외 대상이 되면 평가할 수 없다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    setUser('m1', { isOnLeave: true });
    const r = await score('lead', 'm1', LEAD_SCORE);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('평가 제외');
    expect((await scoreSave('lead', 'm1', LEAD_SCORE)).status).toBe(409);
    const v = (await get('lead', 'm1')).body.view;
    expect(v.review.excluded).toMatchObject({ reason: 'LEAVE' });
    expect(v.review.can.score).toBe(false);
    setUser('m1'); // 복직
    expect((await score('lead', 'm1', LEAD_SCORE)).status).toBe(200);
  });

  it('확정된 연도·다른 연도의 평가는 바꿀 수 없다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [2025, 2026, YEAR] });
    const r = await score('lead', 'm1', LEAD_SCORE);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('확정된 연도');
    expect((await get('lead', 'm1')).body.view.review.can).toMatchObject({ score: false, return: false, reopenScore: false });
  });
});

describe('평가 — 임시저장·수정·반려', () => {
  it('임시저장한 점수는 본인 차례에 본인에게만 다시 보인다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    const s = await scoreSave('lead', 'm1', [{ itemId: 't1', score: 17 }], '쓰다 만 의견');
    expect(s.status).toBe(200);
    expect(s.body.notify).toEqual([]);
    expect(s.body.view.review.myDraft).toEqual({ items: SC(17, null, null), comment: '쓰다 만 의견' });
    expect(s.body.view.review.scores).toEqual([]);
    for (const uid of ['head', 'master', 'admin', 'ceo']) {
      const v = (await get(uid, 'm1')).body.view;
      expect(v.review.myDraft).toBeNull();
      expect(JSON.stringify(v)).not.toContain('쓰다 만 의견');
    }
    const own = await op('m1', 'mine');
    expect(own.body.view.review.myDraft).toBeNull();
    expect(JSON.stringify(own.body)).not.toContain('쓰다 만 의견');
  });

  it('가장 최근에 평가를 제출한 단계의 책임자만 평가를 고칠 수 있다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    expect((await reopenScore('lead', 'm1')).status).toBe(409); // 제출한 평가가 없다
    await score('lead', 'm1', LEAD_SCORE, LEAD_COMMENT);
    expect((await get('lead', 'm1')).body.view.review.can).toMatchObject({ score: false, reopenScore: true });
    expect((await reopenScore('head', 'm1')).status).toBe(409); // 실장은 아직 제출한 평가가 없다

    const r = await reopenScore('lead', 'm1');
    expect(r.status).toBe(200);
    expect(r.body.view.review.scores).toEqual([]);
    expect(r.body.view.review.myDraft).toEqual({ items: LEAD_SCORE, comment: LEAD_COMMENT }); // 낸 점수가 임시저장으로 돌아온다
    expect(r.body.view.review.can).toMatchObject({ score: true, reopenScore: false });
    expect(r.body.view.review.steps.map(s => s.state)).toEqual(['current', 'todo']);

    await score('lead', 'm1', SC(18, 41, 26), LEAD_COMMENT);
    await score('head', 'm1', HEAD_SCORE, HEAD_COMMENT);
    const blocked = await reopenScore('lead', 'm1');
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('윗단계 평가가 제출되어');

    const h = await reopenScore('head', 'm1'); // 마지막 평가자는 끝난 뒤에도 되돌릴 수 있다
    expect(h.status).toBe(200);
    expect(h.body.view.review).toMatchObject({ status: 'SUBMITTED', completedAt: null });
    expect(h.body.view.review.myDraft).toEqual({ items: HEAD_SCORE, comment: HEAD_COMMENT });
    expect(reviewDoc('m1')).toMatchObject({ status: 'SUBMITTED', completedAt: null });
    expect(reviewDoc('m1').scores.map(s => s.by)).toEqual(['lead']);
    expect((await score('head', 'm1', SC(16, 44, 27), HEAD_COMMENT)).status).toBe(200);
    expect(reviewDoc('m1').status).toBe('DONE');
  });

  it('지금 차례인 책임자가 사유를 적어 반려하면 본인이 고쳐 다시 낸다 — 평가는 처음 단계부터 다시', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    expect((await giveBack('lead', 'm1', '  ')).status).toBe(400);            // 사유 필수
    expect((await giveBack('lead', 'm1', 'x'.repeat(1001))).status).toBe(400);
    expect((await giveBack('head', 'm1', '사유')).status).toBe(409);          // 차례가 아니다
    await score('lead', 'm1', LEAD_SCORE, LEAD_COMMENT);
    expect((await giveBack('lead', 'm1', '사유')).status).toBe(409);          // 팀장 차례는 지났다

    const r = await giveBack('head', 'm1', '과제 실적을 구체적으로 적어 주세요');
    expect(r.status).toBe(200);
    expect(r.body.view.review).toMatchObject({ status: 'RETURNED', contentHidden: true, entries: [], scores: [] });
    expect(r.body.notify).toEqual([{
      userId: 'm1', type: 'SIMPLE_RESULT_RETURNED', category: 'EVALUATION',
      title: '실적 내역 반려',
      message: `${YEAR}년 세부 실적 내역이 반려되었습니다. 사유: 과제 실적을 구체적으로 적어 주세요`,
      link: '/simple-plan?tab=result',
    }]);
    const doc = reviewDoc('m1');
    expect(doc).toMatchObject({ status: 'RETURNED', scores: [], returned: { orgId: 'sec', label: '실장', by: 'head', reason: '과제 실적을 구체적으로 적어 주세요' } });
    expect(doc.drafts.secTeam).toMatchObject({ by: 'lead', items: LEAD_SCORE, comment: LEAD_COMMENT }); // 팀장이 낸 점수는 임시저장으로 남는다

    const own = await mine('m1');
    expect(own.review).toMatchObject({ status: 'RETURNED', returned: { label: '실장', byName: '김실장', reason: '과제 실적을 구체적으로 적어 주세요' } });
    expect(own.review.entries).toEqual(ENTRIES);
    expect(own.review.can).toMatchObject({ edit: true, submit: true, withdraw: false });
    expect(JSON.stringify(own)).not.toContain(LEAD_COMMENT);
    expect((await save('m1', ENTRIES)).body.view.review.status).toBe('RETURNED'); // 고치는 동안에도 반려 사유가 보인다

    const again = await submit('m1', [entry('t1', '과제 실적을 자세히 적었습니다', 18), ...ENTRIES.slice(1)]);
    expect(again.status).toBe(200);
    expect(again.body.notify.map(n => n.userId)).toEqual(['lead']); // 처음 단계부터 다시
    expect(again.body.view.review).toMatchObject({ status: 'SUBMITTED', returned: null });
    const leadView = (await get('lead', 'm1')).body.view;
    expect(leadView.review.can.score).toBe(true);
    expect(leadView.review.myDraft).toEqual({ items: LEAD_SCORE, comment: LEAD_COMMENT });
    expect(read('simpleEvalSheets', SHEET('m1')).history.map(h => h.type).slice(-4))
      .toEqual(['RESULT_SUBMITTED', 'SCORED', 'RESULT_RETURNED', 'RESULT_SUBMITTED']);
  });

  it('평가가 끝난 뒤에는 바로 반려할 수 없다(마지막 평가자가 평가를 되돌린 뒤에 반려한다)', async () => {
    await finishM1();
    const r = await giveBack('head', 'm1', '사유');
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('이미 평가가 끝났습니다');
    await reopenScore('head', 'm1');
    expect((await giveBack('head', 'm1', '사유')).status).toBe(200);
  });
});

describe('열람 범위 — 평가 점수는 볼 수 있는 사람에게만 내려간다', () => {
  beforeEach(finishM1);

  it('본인에게는 점수·평가 의견·평가 진행 상황이 내려가지 않는다', async () => {
    const res = await op('m1', 'mine');
    const rv = res.body.view.review;
    expect(rv.status).toBe('SUBMITTED');      // 평가가 끝났어도 '제출 완료'까지만
    expect(rv.completedAt).toBeNull();
    expect(rv.scores).toEqual([]);
    expect(rv.myDraft).toBeNull();
    expect(rv.steps.map(s => s.state)).toEqual(['todo', 'todo']);
    expect(rv.entries).toEqual(ENTRIES);
    expect(rv.selfTotal).toBe(91);
    expect(rv.can).toEqual({ edit: false, submit: false, withdraw: false, score: false, return: false, reopenScore: false });
    const types = res.body.view.sheet.history.map(h => h.type);
    expect(types).toContain('RESULT_SUBMITTED');
    expect(types).not.toContain('SCORED');
    const text = JSON.stringify(res.body);
    for (const secret of [LEAD_COMMENT, HEAD_COMMENT, 'SCORED', 'DONE', '"total"']) expect(text).not.toContain(secret);

    const sum = (await op('m1', 'summary')).body;
    expect(sum).toMatchObject({ myReviewStatus: 'SUBMITTED', pendingScoreMine: 0 });
    expect(JSON.stringify(sum)).not.toContain('DONE');
  });

  it('본인은 주소를 바꿔 불러도 자기 점수를 받지 못한다', async () => {
    const res = await get('m1', 'm1');
    expect(res.status).toBe(200);
    expect(res.body.view.review.scores).toEqual([]);
    expect(JSON.stringify(res.body)).not.toContain(LEAD_COMMENT);
    expect((await op('m1', 'list')).body).toMatchObject({ scope: 'NONE', rows: [] });
  });

  it('팀장은 자기가 준 점수만 받는다 — 실장의 점수·의견은 내려가지 않는다', async () => {
    const res = await get('lead', 'm1');
    const rv = res.body.view.review;
    expect(rv.status).toBe('DONE');
    expect(rv.scores).toHaveLength(1);
    expect(rv.scores[0]).toMatchObject({ orgId: 'secTeam', label: '팀장', by: 'lead', byName: '이팀장', total: 82, comment: LEAD_COMMENT, items: LEAD_SCORE });
    expect(rv.steps.map(s => s.state)).toEqual(['done', 'done']);
    const text = JSON.stringify(res.body);
    expect(text).not.toContain(HEAD_COMMENT);
    expect(text).not.toContain('"total":86');

    const row = (await op('lead', 'list')).body.rows.find(r => r.userId === 'm1');
    expect(row.review).toMatchObject({ status: 'DONE', selfTotal: 91, totals: [{ label: '팀장', total: 82 }], awaitingMyScore: false });
    expect(JSON.stringify((await op('lead', 'list')).body)).not.toContain('"total":86');
  });

  it('실장은 팀장 점수와 자기 점수를 모두 본다', async () => {
    const rv = (await get('head', 'm1')).body.view.review;
    expect(rv.scores.map(s => [s.label, s.total, s.comment])).toEqual([['팀장', 82, LEAD_COMMENT], ['실장', 86, HEAD_COMMENT]]);
    const row = (await op('head', 'list')).body.rows.find(r => r.userId === 'm1');
    expect(row.review.totals).toEqual([{ label: '팀장', total: 82 }, { label: '실장', total: 86 }]);
  });

  it('HR 마스터·HR 관리자·최고관리자는 전부 보되 바꿀 수는 없다', async () => {
    for (const uid of ['master', 'admin', 'ceo', 'viewer']) {
      const v = (await get(uid, 'm1')).body.view;
      expect(v.review.scores.map(s => s.total)).toEqual([82, 86]);
      expect(v.review.can).toEqual({ edit: false, submit: false, withdraw: false, score: false, return: false, reopenScore: false });
      const row = (await op(uid, 'list')).body.rows.find(r => r.userId === 'm1');
      expect(row.review.totals.map(t => t.total)).toEqual([82, 86]);
    }
  });

  it('그 밖의 사람(다른 팀·임원·같은 팀 팀원)은 열어 볼 수 없다', async () => {
    for (const uid of ['other', 'hrLead', 'exec', 'm2']) {
      const res = await get(uid, 'm1');
      expect(res.status).toBe(403);
      expect(JSON.stringify(res.body)).not.toContain(LEAD_COMMENT);
      expect(JSON.stringify(res.body)).not.toContain(HEAD_COMMENT);
      expect((await op(uid, 'list')).body).toMatchObject({ scope: 'NONE', rows: [] });
    }
  });

  it('팀장 본인의 점수도 팀장에게 내려가지 않고, 팀원은 팀장 것을 열 수 없다', async () => {
    await confirmPlan('lead');
    mentoring('lead');
    await submit('lead');
    await score('head', 'lead', HEAD_SCORE, HEAD_COMMENT);
    const own = await op('lead', 'mine');
    expect(own.body.view.review).toMatchObject({ status: 'SUBMITTED', scores: [], completedAt: null });
    expect(JSON.stringify(own.body)).not.toContain(HEAD_COMMENT);
    expect((await get('m1', 'lead')).status).toBe(403);
    expect((await get('head', 'lead')).body.view.review.scores.map(s => s.total)).toEqual([86]);
  });

  it('본인이 HR 관리자여도 자기 점수는 받지 못한다(다른 사람 것은 전부 본다)', async () => {
    setUser('m2', { isHrAdmin: true });
    await confirmPlan('m2');
    mentoring('m2');
    await submit('m2');
    await score('lead', 'm2', LEAD_SCORE, LEAD_COMMENT);
    const own = await op('m2', 'mine');
    expect(own.body.view.review.scores).toEqual([]);
    expect(JSON.stringify(own.body)).not.toContain(LEAD_COMMENT);
    expect((await get('m2', 'm2')).body.view.review.scores).toEqual([]);
    const row = (await op('m2', 'list')).body.rows.find(r => r.userId === 'm2');
    expect(row.review).toMatchObject({ status: 'SUBMITTED', totals: [] });
    expect((await get('m2', 'm1')).body.view.review.scores.map(s => s.total)).toEqual([82, 86]);
  });

  it('본인이 HR 마스터여도 자기 점수는 받지 못한다(다른 사람 것은 전부 본다)', async () => {
    setUser('lead', { isHrAdmin: true, isHrMaster: true });
    await confirmPlan('lead');
    mentoring('lead');
    await submit('lead');
    await score('head', 'lead', HEAD_SCORE, HEAD_COMMENT);
    const own = await op('lead', 'mine');
    expect(own.body.view.review.scores).toEqual([]);
    expect(JSON.stringify(own.body)).not.toContain(HEAD_COMMENT);
    const row = (await op('lead', 'list')).body.rows.find(r => r.userId === 'lead');
    expect(row.review).toMatchObject({ status: 'SUBMITTED', totals: [] });
    expect((await get('lead', 'm1')).body.view.review.scores.map(s => s.total)).toEqual([82, 86]);
  });

  it('팀장이 바뀌면 물러난 팀장은 열 수 없고, 새 팀장은 그 단계의 점수만 본다', async () => {
    setUser('m2', { role: 'TEAM_LEAD' });
    setOrg('secTeam', { leaderId: 'm2' });
    expect((await get('lead', 'm1')).status).toBe(403);
    const rv = (await get('m2', 'm1')).body.view.review;
    expect(rv.scores.map(s => [s.label, s.total])).toEqual([['팀장', 82]]);
  });
});

describe('열람 범위 — 작성 중인 내용', () => {
  it('작성 중·반려 상태의 실적 내용은 본인만 본다', async () => {
    await confirmPlan('m1');
    await save('m1', [entry('t1', '아직-쓰는-중인-실적', 18)]);
    for (const uid of ['lead', 'head', 'master', 'admin', 'ceo']) {
      const res = await get(uid, 'm1');
      expect(res.body.view.review).toMatchObject({ status: 'DRAFT', contentHidden: true, entries: [], selfTotal: null });
      expect(JSON.stringify(res.body)).not.toContain('아직-쓰는-중인-실적');
      const row = (await op(uid, 'list')).body.rows.find(r => r.userId === 'm1');
      expect(row.review).toMatchObject({ status: 'DRAFT', selfTotal: null, totals: [] });
    }
    expect((await mine('m1')).review.entries[0]).toEqual(entry('t1', '아직-쓰는-중인-실적', 18));
  });

  it('계획서가 확정되기 전에는 다른 사람에게 실적 상태가 내려가지 않는다', async () => {
    await confirmPlan('m1');
    await save('m1');
    await op('m1', 'reopen'); // 계획서를 다시 고치는 중
    const res = await get('lead', 'm1');
    expect(res.body.view.review).toMatchObject({ planApproved: false, entries: [], scores: [] });
    const row = (await op('lead', 'list')).body.rows.find(r => r.userId === 'm1');
    expect(row.review.status).toBe('NONE');
  });
});

describe('목록·요약', () => {
  it('목록에는 실적 상태·내 평가 차례·육성면담서 상태가 표시된다', async () => {
    await confirmPlan('m1');
    await confirmPlan('m2');
    await submit('m1');
    const list = await op('lead', 'list');
    expect(list.body).toMatchObject({ scope: 'LED', reviewOpen: true, periodStart: null });
    const row = list.body.rows.find(r => r.userId === 'm1');
    // 육성면담서가 없으면 아직 평가할 수 없지만 차례는 맞다
    expect(row.review).toMatchObject({ status: 'SUBMITTED', awaitingMyScore: true, mentoring: 'NONE', excluded: null, selfTotal: 91, totals: [] });
    expect(row.review.steps.map(s => [s.label, s.state])).toEqual([['팀장', 'current'], ['실장', 'todo']]);
    expect(list.body.rows.find(r => r.userId === 'm2').review).toMatchObject({ status: 'NONE', awaitingMyScore: false });
    expect((await op('head', 'list')).body.rows.find(r => r.userId === 'm1').review.awaitingMyScore).toBe(false);
    expect((await op('master', 'list')).body.rows.every(r => r.review.awaitingMyScore === false)).toBe(true);

    setUser('m2', { isOnLeave: true });
    expect((await op('lead', 'list')).body.rows.find(r => r.userId === 'm2').review.excluded).toBe('휴직 처리됨');

    period('2999-01-01T00:00:00Z');
    expect((await op('lead', 'list')).body).toMatchObject({ reviewOpen: false, periodStart: '2999-01-01T00:00:00.000Z' });
  });

  it('요약 — 내 실적 상태와 지금 평가할 수 있는 건수', async () => {
    expect((await op('m1', 'summary')).body).toMatchObject({ myReviewStatus: 'NONE', myReviewExcluded: null, pendingScoreMine: 0, reviewOpen: true });
    expect((await op('other', 'summary')).body).toMatchObject({ myReviewStatus: null, myReviewExcluded: null, pendingScoreMine: 0 });
    await confirmPlan('m1');
    await confirmPlan('m2');
    await save('m1');
    expect((await op('m1', 'summary')).body.myReviewStatus).toBe('DRAFT');
    await submit('m1');
    await submit('m2');
    expect((await op('m1', 'summary')).body.myReviewStatus).toBe('SUBMITTED');
    // 육성면담서가 제출된 건만 '평가 대기'로 센다
    expect((await op('lead', 'summary')).body.pendingScoreMine).toBe(0);
    mentoring('m1');
    mentoring('m2', 'DRAFT');
    expect((await op('lead', 'summary')).body.pendingScoreMine).toBe(1);
    mentoring('m2');
    expect((await op('lead', 'summary')).body.pendingScoreMine).toBe(2);
    expect((await op('head', 'summary')).body.pendingScoreMine).toBe(0);

    await score('lead', 'm1', LEAD_SCORE);
    expect((await op('lead', 'summary')).body.pendingScoreMine).toBe(1);
    expect((await op('head', 'summary')).body.pendingScoreMine).toBe(1);

    setUser('m2', { isOnLeave: true }); // 평가 제외 대상은 세지 않는다
    expect((await op('lead', 'summary')).body.pendingScoreMine).toBe(0);
    expect((await op('m2', 'summary')).body.myReviewExcluded).toBe('휴직 처리됨');

    await giveBack('head', 'm1', '보완');
    expect((await op('head', 'summary')).body.pendingScoreMine).toBe(0);
    expect((await op('m1', 'summary')).body.myReviewStatus).toBe('RETURNED');

    period('2999-01-01T00:00:00Z');
    expect((await op('m1', 'summary')).body.reviewOpen).toBe(false);
  });

  it('계획서 승인 대기와 평가 대기는 따로 센다', async () => {
    await confirmPlan('m1');
    mentoring('m1');
    await submit('m1');
    await op('m2', 'submit', { items: PLAN });
    expect((await op('lead', 'summary')).body).toMatchObject({ pendingMine: 1, pendingScoreMine: 1 });
  });
});
