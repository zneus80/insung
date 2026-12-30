/**
 * 간편평가 업무목표계획서 서버 경로(/api/simple-eval/plan) 검증 — 누가 무엇을 보고 바꿀 수 있는지, 승인 순서.
 *
 * 에뮬레이터 없이 메모리 안의 시험용 Firestore(tests/helpers/fake-admin.mjs)로 서버 경로를 그대로 부른다.
 *   npx vitest run tests/simple-eval-plan-route.test.mjs
 *
 * 조직: 회사 ─ 경영지원부문 ─ 비서실(본부·간편평가, 책임자 실장) ─ 비서팀(책임자 팀장)
 *                         └ 인사팀(표준)
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('firebase-admin/app', async () => (await import('./helpers/fake-admin.mjs')).appModule);
vi.mock('firebase-admin/firestore', async () => (await import('./helpers/fake-admin.mjs')).firestoreModule);
vi.mock('firebase-admin/auth', async () => (await import('./helpers/fake-admin.mjs')).authModule);

import { resetStore, seed, read } from './helpers/fake-admin.mjs';
import { POST } from '../src/app/api/simple-eval/plan/route.ts';

const YEAR = 2027;
const SHEET = uid => `${uid}_${YEAR}`;

function seedAll() {
  resetStore();
  seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [2025, 2026] });
  seed('organizations', 'co', { name: '인성', type: 'COMPANY', parentId: null, leaderId: 'ceo' });
  seed('organizations', 'div', { name: '경영지원부문', type: 'DIVISION', parentId: 'co', leaderId: 'exec' });
  seed('organizations', 'sec', { name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: 'head', isSimpleEval: true });
  seed('organizations', 'secTeam', { name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: 'lead' });
  seed('organizations', 'hr', { name: '인사팀', type: 'TEAM', parentId: 'div', leaderId: 'hrLead' });
  const user = (id, name, role, organizationId, extra = {}) =>
    seed('users', id, { name, role, organizationId, isActive: true, position: '', ...extra });
  user('head', '김실장', 'TEAM_LEAD', 'sec', { position: '실장' });
  user('lead', '이팀장', 'TEAM_LEAD', 'secTeam', { position: '팀장' });
  user('m1', '박팀원', 'MEMBER', 'secTeam', { position: '대리' });
  user('m2', '최팀원', 'MEMBER', 'secTeam');
  user('other', '정타팀', 'MEMBER', 'hr');
  user('hrLead', '한인사', 'TEAM_LEAD', 'hr');
  user('master', '마스터', 'MEMBER', 'hr', { isHrAdmin: true, isHrMaster: true });
  user('admin', '관리자', 'MEMBER', 'hr', { isHrAdmin: true });
  user('ceo', '대표', 'CEO', 'co');
  user('viewer', '조회', 'CEO', 'co', { isCeoViewer: true });
  user('exec', '임원', 'EXECUTIVE', 'div');
  user('gone', '비활성', 'MEMBER', 'secTeam', { isActive: false });
}

const call = async (uid, body) => {
  const req = {
    headers: { get: k => (k.toLowerCase() === 'authorization' && uid ? `Bearer ${uid}` : null) },
    json: async () => body,
  };
  const res = await POST(req);
  return { status: res.status, body: await res.json() };
};

const item = (id, section, weight, extra = {}) => ({ id, section, title: `항목 ${id}`, weight, detail: '달성목표', schedule: '연중', ...extra });
const GOOD = [item('t1', 'TASK', 20), item('g1', 'GENERAL', 50), item('g2', 'GENERAL', 30)];

const submit = (uid, items = GOOD) => call(uid, { op: 'submit', year: YEAR, items });
const approve = (uid, userId) => call(uid, { op: 'approve', year: YEAR, userId });
const reject = (uid, userId, reason) => call(uid, { op: 'reject', year: YEAR, userId, reason });
const get = (uid, userId) => call(uid, { op: 'get', year: YEAR, userId });
const mine = uid => call(uid, { op: 'mine', year: YEAR });

beforeEach(seedAll);

describe('인증', () => {
  it('토큰이 없거나 틀리면 401, 등록되지 않았거나 비활성 계정은 403', async () => {
    expect((await call('', { op: 'mine' })).status).toBe(401);
    expect((await call('bad-token', { op: 'mine' })).status).toBe(401);
    expect((await call('nobody', { op: 'mine' })).status).toBe(403);
    expect((await call('gone', { op: 'mine' })).status).toBe(403);
  });

  it('모르는 작업·잘못된 연도는 400', async () => {
    expect((await call('m1', { op: 'nope', year: YEAR })).status).toBe(400);
    expect((await call('m1', { op: 'mine', year: 'abc' })).status).toBe(400);
    expect((await call('m1', { op: 'mine', year: 1999 })).status).toBe(400);
  });
});

describe('내 계획서 — 작성과 임시저장', () => {
  it('처음에는 계획서가 없고, 승인 단계는 팀장 → 실장', async () => {
    const { status, body } = await mine('m1');
    expect(status).toBe(200);
    expect(body.view.target).toBe(true);
    expect(body.view.top).toBe(false);
    expect(body.view.sheet).toBeNull();
    expect(body.view.sectionWeights).toEqual({ task: 20, general: 80 });
    expect(body.view.steps.map(s => [s.label, s.leaderName, s.state])).toEqual([['팀장', '이팀장', 'todo'], ['실장', '김실장', 'todo']]);
    expect(body.view.can).toEqual({ edit: true, withdraw: false, reopen: false, decide: false });
    expect(body.view.owner).toMatchObject({ name: '박팀원', position: '대리', orgName: '비서팀' });
  });

  it('내용이 덜 된 채로도 임시저장된다', async () => {
    const draft = [{ id: 'a', section: 'TASK', title: '', weight: 0, detail: '', schedule: '' }];
    const r = await call('m1', { op: 'save', year: YEAR, items: draft });
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.status).toBe('DRAFT');
    expect(r.body.notify).toEqual([]);
    const saved = read('simpleEvalSheets', SHEET('m1'));
    expect(saved).toMatchObject({ userId: 'm1', cycleYear: YEAR, organizationId: 'secTeam', rootOrgId: 'sec', status: 'DRAFT' });
    expect(saved.items).toHaveLength(1);
    expect(saved.createdAt).toBeTruthy();
  });

  it('모양이 틀린 항목은 저장하지 않는다', async () => {
    for (const items of [null, 'x', [{ id: 'a' }], [item('a', 'OTHER', 10)], [item('a', 'TASK', 10), item('a', 'TASK', 10)]]) {
      expect((await call('m1', { op: 'save', year: YEAR, items })).status).toBe(400);
    }
    expect(read('simpleEvalSheets', SHEET('m1'))).toBeUndefined();
  });

  it('간편평가 대상이 아닌 사람은 작성할 수 없다', async () => {
    const v = (await mine('other')).body.view;
    expect(v.target).toBe(false);
    expect(v.can.edit).toBe(false);
    for (const uid of ['other', 'master', 'ceo', 'exec']) {
      expect((await call(uid, { op: 'save', year: YEAR, items: GOOD })).status).toBe(403);
      expect((await submit(uid)).status).toBe(403);
    }
  });

  it('확정된 연도·활성 연도가 아닌 해에는 쓰지 못하고, 볼 수는 있다', async () => {
    expect((await call('m1', { op: 'save', year: 2026, items: GOOD })).status).toBe(409);
    expect((await call('m1', { op: 'save', year: 2028, items: GOOD })).status).toBe(409);
    const past = await call('m1', { op: 'mine', year: 2026 });
    expect(past.status).toBe(200);
    expect(past.body.view.writable).toBe(false);
    expect(past.body.view.can.edit).toBe(false);
  });
});

describe('승인 요청', () => {
  it('구분별 가중치 합이 맞지 않으면 요청할 수 없다', async () => {
    const r = await submit('m1', [item('t1', 'TASK', 10), item('g1', 'GENERAL', 80)]);
    expect(r.status).toBe(400);
    expect(r.body.errors.join(' ')).toContain('과제평가 가중치 합이 20%');
    expect(read('simpleEvalSheets', SHEET('m1'))).toBeUndefined();
  });

  it('요청하면 승인 요청 중이 되고 팀장에게 알린다', async () => {
    const r = await submit('m1');
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.status).toBe('PENDING');
    expect(r.body.view.steps.map(s => s.state)).toEqual(['current', 'todo']);
    expect(r.body.view.can).toEqual({ edit: false, withdraw: true, reopen: false, decide: false });
    expect(r.body.notify).toEqual([expect.objectContaining({ userId: 'lead', type: 'SIMPLE_PLAN_SUBMITTED', link: '/simple-plan?user=m1' })]);
    expect(read('simpleEvalSheets', SHEET('m1')).sectionWeights).toEqual({ task: 20, general: 80 });
  });

  it('요청 중에는 고칠 수 없고, 회수하면 다시 작성 중이 된다', async () => {
    await submit('m1');
    expect((await call('m1', { op: 'save', year: YEAR, items: GOOD })).status).toBe(409);
    expect((await submit('m1')).status).toBe(409);
    const w = await call('m1', { op: 'withdraw', year: YEAR });
    expect(w.status).toBe(200);
    expect(w.body.view.sheet.status).toBe('DRAFT');
    expect(w.body.view.can.edit).toBe(true);
    expect((await call('m1', { op: 'withdraw', year: YEAR })).status).toBe(409);
  });

  it('승인자가 지정되지 않았으면(실장 공석) 팀장은 요청할 수 없다', async () => {
    seed('organizations', 'sec', { name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: null, isSimpleEval: true });
    const r = await submit('lead');
    expect(r.status).toBe(409);
    expect(r.body.error).toContain('승인할 책임자가 지정되어 있지 않습니다');
    // 팀원은 팀장 한 단계로 끝난다
    await submit('m1');
    const done = await approve('lead', 'm1');
    expect(done.body.view.sheet.status).toBe('APPROVED');
  });

  it('팀장 공석이면 팀원의 요청은 실장에게 바로 간다', async () => {
    seed('organizations', 'secTeam', { name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: null });
    const r = await submit('m1');
    expect(r.body.notify).toEqual([expect.objectContaining({ userId: 'head' })]);
    expect(r.body.view.steps.map(s => s.label)).toEqual(['실장']);
  });
});

describe('열람 범위', () => {
  it('작성 중인 내용은 본인만 본다', async () => {
    await call('m1', { op: 'save', year: YEAR, items: GOOD });
    for (const uid of ['lead', 'head', 'master', 'admin', 'ceo', 'viewer']) {
      const r = await get(uid, 'm1');
      expect(r.status).toBe(200);
      expect(r.body.view.contentHidden).toBe(true);
      expect(r.body.view.sheet.items).toEqual([]);
      expect(r.body.view.sheet.status).toBe('DRAFT');
    }
    expect((await mine('m1')).body.view.sheet.items).toHaveLength(3);
  });

  it('본인에게는 문서의 마지막 수정 시각을 내려주지 않는다 — 평가자가 점수를 저장·제출한 때를 알 수 없게', async () => {
    await submit('m1');
    expect((await mine('m1')).body.view.sheet.updatedAt).toBeNull();
    expect((await get('m1', 'm1')).body.view.sheet.updatedAt).toBeNull();
    // 승인 단계의 책임자와 전체 열람자에게는 종전대로 내려간다
    for (const uid of ['lead', 'head', 'master']) expect((await get(uid, 'm1')).body.view.sheet.updatedAt).toBeTruthy();
  });

  it('요청된 계획서는 승인 단계의 책임자와 전체 열람자(HR 마스터·HR 관리자·최고관리자)만 본다', async () => {
    await submit('m1');
    for (const uid of ['lead', 'head', 'master', 'admin', 'ceo', 'viewer']) {
      const r = await get(uid, 'm1');
      expect(r.status).toBe(200);
      expect(r.body.view.sheet.items).toHaveLength(3);
    }
    // 같은 팀 동료, 다른 팀 팀장·팀원, 지정 조직 위의 임원은 볼 수 없다
    for (const uid of ['m2', 'other', 'hrLead', 'exec']) {
      const r = await get(uid, 'm1');
      expect(r.status).toBe(403);
      expect(JSON.stringify(r.body)).not.toContain('항목 t1');
    }
  });

  it('전체 열람자가 아닌 사람은 승인 단계의 책임자일 때만 그 자격으로 본다(전체 열람은 아니다)', async () => {
    // 비서팀 책임자를 임원으로 바꾼다 — 팀원의 첫 승인 단계가 임원이다(실장의 계획서는 그 단계에 들지 않는다)
    seed('organizations', 'secTeam', { name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: 'exec' });
    await submit('m1');
    await submit('head');
    const r = await get('exec', 'm1');
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.items).toHaveLength(3);
    expect((await get('exec', 'head')).status).toBe(403);
    const list = (await call('exec', { op: 'list', year: YEAR })).body;
    expect(list.scope).toBe('LED');
    expect(list.rows.map(x => x.userId).sort()).toEqual(['lead', 'm1', 'm2']);
    // 책임자가 아닌 다른 팀 팀장은 그대로 볼 수 없다
    expect((await get('hrLead', 'm1')).status).toBe(403);
    expect((await call('hrLead', { op: 'list', year: YEAR })).body).toMatchObject({ scope: 'NONE', rows: [] });
  });

  it('팀장의 계획서는 실장과 전체 열람자만, 실장의 계획서는 전체 열람자만 본다(팀장·팀원·임원은 못 본다)', async () => {
    await submit('lead');
    await submit('head');
    expect((await get('head', 'lead')).status).toBe(200);
    expect((await get('m1', 'lead')).status).toBe(403);
    expect((await get('lead', 'head')).status).toBe(403);
    expect((await get('m1', 'head')).status).toBe(403);
    for (const uid of ['master', 'admin', 'ceo', 'viewer']) {
      expect((await get(uid, 'head')).status).toBe(200);
      expect((await get(uid, 'lead')).status).toBe(200);
    }
    expect((await get('exec', 'head')).status).toBe(403);
    expect((await get('exec', 'lead')).status).toBe(403);
  });

  it('조회만 하는 사람에게는 승인 버튼이 없다', async () => {
    await submit('m1');
    for (const uid of ['master', 'admin', 'ceo', 'viewer', 'head']) {
      expect((await get(uid, 'm1')).body.view.can).toEqual({ edit: false, withdraw: false, reopen: false, decide: false });
    }
    expect((await get('lead', 'm1')).body.view.can.decide).toBe(true);
  });

  it('없는 사람·잘못된 id', async () => {
    expect((await get('master', 'nobody')).status).toBe(404);
    expect((await get('master', 'a/b')).status).toBe(400);
  });

  it('표시범위 잠금 중에는 숨김 대상자의 계획서가 나오지 않는다', async () => {
    await submit('m2');
    seed('users', 'm2', { name: '최팀원', role: 'MEMBER', organizationId: 'secTeam', isActive: true, viewTag: true });
    seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [], viewScopeLocked: true });
    expect((await get('lead', 'm2')).status).toBe(404);
    expect((await approve('lead', 'm2')).status).toBe(404);
    const rows = (await call('lead', { op: 'list', year: YEAR })).body.rows;
    expect(rows.map(r => r.userId)).toEqual(['m1']);
    expect((await call('lead', { op: 'summary', year: YEAR })).body.pendingMine).toBe(0);
  });
});

describe('승인과 반려', () => {
  it('팀장 → 실장 차례로 승인해야 확정된다', async () => {
    await submit('m1');
    // 실장은 아직 차례가 아니다
    const early = await approve('head', 'm1');
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('승인할 차례가 아닙니다');

    const a1 = await approve('lead', 'm1');
    expect(a1.status).toBe(200);
    expect(a1.body.view.sheet.status).toBe('PENDING');
    expect(a1.body.view.steps.map(s => s.state)).toEqual(['done', 'current']);
    expect(a1.body.notify).toEqual([expect.objectContaining({ userId: 'head', type: 'SIMPLE_PLAN_SUBMITTED', link: '/simple-plan?user=m1' })]);
    // 팀장이 다시 누를 수 없다
    expect((await approve('lead', 'm1')).status).toBe(409);

    const a2 = await approve('head', 'm1');
    expect(a2.status).toBe(200);
    expect(a2.body.view.sheet.status).toBe('APPROVED');
    expect(a2.body.view.sheet.approvedAt).toBeTruthy();
    expect(a2.body.view.sheet.approvals.map(a => [a.label, a.byName])).toEqual([['팀장', '이팀장'], ['실장', '김실장']]);
    expect(a2.body.notify).toEqual([expect.objectContaining({ userId: 'm1', type: 'SIMPLE_PLAN_APPROVED', link: '/simple-plan' })]);
    expect((await approve('head', 'm1')).status).toBe(409);
  });

  it('승인 단계에 없는 사람·본인은 승인·반려할 수 없다', async () => {
    await submit('m1');
    for (const uid of ['m2', 'other', 'hrLead', 'master', 'admin', 'ceo', 'viewer', 'exec']) {
      expect((await approve(uid, 'm1')).status).toBe(403);
      expect((await reject(uid, 'm1', '사유')).status).toBe(403);
    }
    expect((await approve('m1', 'm1')).status).toBe(403);
    expect(read('simpleEvalSheets', SHEET('m1')).status).toBe('PENDING');
  });

  it('반려는 사유가 있어야 하고, 반려되면 작성자가 고쳐서 다시 요청한다', async () => {
    await submit('m1');
    await approve('lead', 'm1');
    expect((await reject('head', 'm1', '  ')).status).toBe(400);
    expect((await reject('head', 'm1', 'x'.repeat(1001))).status).toBe(400);

    const r = await reject('head', 'm1', '과제평가 항목을 더 구체적으로 적어 주세요.');
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.status).toBe('REJECTED');
    expect(r.body.view.sheet.approvals).toEqual([]);
    expect(r.body.view.contentHidden).toBe(true);
    expect(r.body.notify).toEqual([expect.objectContaining({ userId: 'm1', type: 'SIMPLE_PLAN_REJECTED', link: '/simple-plan' })]);

    const my = (await mine('m1')).body.view;
    expect(my.can.edit).toBe(true);
    expect(my.sheet.rejection).toMatchObject({ label: '실장', byName: '김실장', reason: '과제평가 항목을 더 구체적으로 적어 주세요.' });

    // 다시 요청하면 팀장부터 다시 승인한다
    const again = await submit('m1');
    expect(again.body.view.sheet.rejection).toBeNull();
    expect(again.body.view.steps.map(s => s.state)).toEqual(['current', 'todo']);
    expect(again.body.notify[0].userId).toBe('lead');
  });

  it('회수된 계획서는 승인할 수 없다', async () => {
    await submit('m1');
    await call('m1', { op: 'withdraw', year: YEAR });
    expect((await approve('lead', 'm1')).status).toBe(409);
    expect((await reject('lead', 'm1', '사유')).status).toBe(409);
  });

  it('확정 뒤 수정하면 다시 승인을 받아야 한다', async () => {
    await submit('m1');
    await approve('lead', 'm1');
    await approve('head', 'm1');
    expect((await call('m1', { op: 'save', year: YEAR, items: GOOD })).status).toBe(409);
    expect((await mine('m1')).body.view.can).toEqual({ edit: false, withdraw: false, reopen: true, decide: false });

    const r = await call('m1', { op: 'reopen', year: YEAR });
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.status).toBe('DRAFT');
    expect(r.body.view.sheet.approvals).toEqual([]);
    expect(r.body.view.sheet.approvedAt).toBeNull();
    expect((await call('m1', { op: 'reopen', year: YEAR })).status).toBe(409);
    expect((await submit('m1')).body.view.steps.map(s => s.state)).toEqual(['current', 'todo']);
  });

  it('팀장이 승인한 뒤 팀장이 바뀌어도 실장 차례 그대로다', async () => {
    await submit('m1');
    await approve('lead', 'm1');
    seed('users', 'lead2', { name: '새팀장', role: 'TEAM_LEAD', organizationId: 'secTeam', isActive: true });
    seed('organizations', 'secTeam', { name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: 'lead2' });
    expect((await approve('lead2', 'm1')).status).toBe(409);
    expect((await approve('head', 'm1')).body.view.sheet.status).toBe('APPROVED');
  });

  it('대상자가 간편평가 범위 밖으로 옮기면 승인할 수 없다', async () => {
    await submit('m1');
    seed('users', 'm1', { name: '박팀원', role: 'MEMBER', organizationId: 'hr', isActive: true });
    expect((await approve('lead', 'm1')).status).toBe(409);
  });
});

describe('팀장·실장 본인의 계획서', () => {
  it('팀장은 실장 한 단계', async () => {
    const r = await submit('lead');
    expect(r.body.view.steps.map(s => s.label)).toEqual(['실장']);
    expect(r.body.notify).toEqual([expect.objectContaining({ userId: 'head', link: '/simple-plan?user=lead' })]);
    expect((await approve('head', 'lead')).body.view.sheet.status).toBe('APPROVED');
  });

  it('실장은 위에 승인자가 없어 제출하면 바로 확정된다', async () => {
    const before = (await mine('head')).body.view;
    expect(before.top).toBe(true);
    expect(before.steps).toEqual([]);

    const r = await submit('head');
    expect(r.status).toBe(200);
    expect(r.body.view.sheet.status).toBe('APPROVED');
    expect(r.body.view.sheet.approvedAt).toBeTruthy();
    expect(r.body.notify).toEqual([]);
    expect(r.body.view.sheet.history.at(-1)).toMatchObject({ type: 'SUBMITTED', note: '위 승인자가 없어 바로 확정' });
    // 고치려면 수정으로 되돌린 뒤 다시 제출
    expect((await call('head', { op: 'reopen', year: YEAR })).body.view.sheet.status).toBe('DRAFT');
    expect((await submit('head')).body.view.sheet.status).toBe('APPROVED');
  });
});

describe('구분별 가중치', () => {
  it('지정 조직에서 바꾼 가중치로 검증하고, 요청한 계획서는 그때 값을 지킨다', async () => {
    seed('organizations', 'sec', {
      name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: 'head', isSimpleEval: true,
      simpleEvalWeights: { task: 30, general: 70 },
    });
    expect((await submit('m1')).status).toBe(400); // 20 / 80 으로는 통과하지 못한다
    const items = [item('t1', 'TASK', 30), item('g1', 'GENERAL', 70)];
    expect((await submit('m1', items)).status).toBe(200);
    expect((await call('m2', { op: 'save', year: YEAR, items })).status).toBe(200);

    // 요청 뒤에 조직 가중치가 바뀌어도, 요청된 계획서는 30 / 70 그대로 · 작성 중인 계획서는 새 값
    seed('organizations', 'sec', {
      name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: 'head', isSimpleEval: true,
      simpleEvalWeights: { task: 0, general: 100 },
    });
    expect((await mine('m1')).body.view.sectionWeights).toEqual({ task: 30, general: 70 });
    expect((await mine('m2')).body.view.sectionWeights).toEqual({ task: 0, general: 100 });
  });
});

describe('목록·요약', () => {
  it('책임자는 본인이 승인 단계에 든 사람만, 전체 열람자(HR 마스터·HR 관리자·최고관리자)는 전체', async () => {
    await submit('m1');
    const ids = async uid => {
      const b = (await call(uid, { op: 'list', year: YEAR })).body;
      return [b.scope, b.rows.map(r => r.userId).sort()];
    };
    expect(await ids('lead')).toEqual(['LED', ['m1', 'm2']]);
    expect(await ids('head')).toEqual(['LED', ['lead', 'm1', 'm2']]);
    for (const uid of ['master', 'admin', 'ceo', 'viewer']) expect(await ids(uid)).toEqual(['ALL', ['head', 'lead', 'm1', 'm2']]);
    for (const uid of ['m1', 'other', 'hrLead', 'exec']) expect(await ids(uid)).toEqual(['NONE', []]);
  });

  it('목록에는 상태와 내 승인 차례가 표시된다(계획서 내용은 없다)', async () => {
    await submit('m1');
    const leadRows = (await call('lead', { op: 'list', year: YEAR })).body.rows;
    const row = leadRows.find(r => r.userId === 'm1');
    expect(row).toMatchObject({ status: 'PENDING', awaitingMe: true, nextLabel: '팀장', nextApproverName: '이팀장' });
    expect(leadRows.find(r => r.userId === 'm2')).toMatchObject({ status: 'NONE', awaitingMe: false });
    expect(row.items).toBeUndefined();
    const headRow = (await call('head', { op: 'list', year: YEAR })).body.rows.find(r => r.userId === 'm1');
    expect(headRow.awaitingMe).toBe(false);
    const masterRows = (await call('master', { op: 'list', year: YEAR })).body.rows;
    expect(masterRows.every(r => r.awaitingMe === false)).toBe(true);
    expect(masterRows.find(r => r.userId === 'head').top).toBe(true);
  });

  it('요약 — 내 상태와 내 승인 대기 건수', async () => {
    expect((await call('m1', { op: 'summary', year: YEAR })).body).toMatchObject({ target: true, leads: false, myStatus: 'NONE', pendingMine: 0 });
    await submit('m1');
    await submit('m2');
    expect((await call('m1', { op: 'summary', year: YEAR })).body.myStatus).toBe('PENDING');
    expect((await call('lead', { op: 'summary', year: YEAR })).body).toMatchObject({ target: true, leads: true, myStatus: 'NONE', pendingMine: 2 });
    expect((await call('head', { op: 'summary', year: YEAR })).body.pendingMine).toBe(0);
    await approve('lead', 'm1');
    expect((await call('lead', { op: 'summary', year: YEAR })).body.pendingMine).toBe(1);
    expect((await call('head', { op: 'summary', year: YEAR })).body.pendingMine).toBe(1);
    expect((await call('other', { op: 'summary', year: YEAR })).body).toMatchObject({ target: false, leads: false, myStatus: null, pendingMine: 0 });
  });
});

describe('조직 관리의 잠금 확인', () => {
  it('승인 요청·확정된 계획서 수만 돌려준다 — HR·최고관리자(쓰기 자격)만', async () => {
    const info = async (uid, orgId) => call(uid, { op: 'lockInfo', orgId });
    expect((await info('admin', 'sec')).body).toMatchObject({ year: YEAR, submitted: 0 });
    await call('m1', { op: 'save', year: YEAR, items: GOOD }); // 작성 중은 세지 않는다
    expect((await info('admin', 'sec')).body.submitted).toBe(0);
    await submit('m1');
    await submit('head');
    expect((await info('admin', 'sec')).body.submitted).toBe(2);
    expect((await info('master', 'secTeam')).body.submitted).toBe(1);
    expect((await info('ceo', 'hr')).body.submitted).toBe(0);
    expect((await info('ceo', 'div')).body.submitted).toBe(2);
    for (const uid of ['m1', 'lead', 'head', 'other', 'viewer', 'exec']) expect((await info(uid, 'sec')).status).toBe(403);
    expect((await info('admin', 'a/b')).status).toBe(400);
  });
});

describe('기록', () => {
  it('진행 이력을 남기고, 오래된 것부터 잘라 40건까지만 둔다', async () => {
    await submit('m1');
    await approve('lead', 'm1');
    await reject('head', 'm1', '보완');
    const h = read('simpleEvalSheets', SHEET('m1')).history;
    expect(h.map(e => e.type)).toEqual(['SUBMITTED', 'APPROVED', 'REJECTED']);
    expect(h[1]).toMatchObject({ by: 'lead', byName: '이팀장', label: '팀장' });
    expect(h[2]).toMatchObject({ by: 'head', label: '실장', note: '보완' });

    for (let i = 0; i < 25; i++) {
      await submit('m1');
      await call('m1', { op: 'withdraw', year: YEAR });
    }
    expect(read('simpleEvalSheets', SHEET('m1')).history).toHaveLength(40);
  });
});
