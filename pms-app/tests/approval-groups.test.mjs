/**
 * 승인 대기함의 팀별 구분·참여 인원 — 묶는 규칙 검증 (lib/approval-groups.ts, 2026-12-31)
 *
 *  · 대기 건은 하나도 빠지지 않고 한 번씩만 팀에 들어간다
 *  · 팀의 범위는 '불러온 조직'이 아니라 '결재선에 내 단계가 있는 조직'이다(다른 본부의 팀·사람이 드러나지 않는다)
 *  · 아무것도 올리지 않은 팀과 목표가 없는 사람이 드러난다
 *  · '최종 승인'이라는 말은 결재선의 마지막 단계에만 쓴다
 *
 * 에뮬레이터 없이 실행:
 *   npx vitest run tests/approval-groups.test.mjs
 */
import { describe, it, expect } from 'vitest';
import {
  isApproverOf, myApprovalOrgIds, buildApprovalTeams, approvalGuide, goalParticipants, participantsAfterApproval,
} from '../src/lib/approval-groups.ts';
import {
  getDescendantOrgIds, getApprovalRowState, getOrgChain, getMyApprovalRole, buildApprovalChain, topExecOrgOf, approvalStepName,
} from '../src/lib/approval-filters.ts';

const org = (id, name, type, parentId, leaderId, extra = {}) => ({ id, name, type, parentId, leaderId, ...extra });
const ORGS = [
  org('co', '인성', 'COMPANY', null, 'ceo'),
  // 생산부문 — 본부 둘(제조·품질)과 부문 직속 팀
  org('dP', '생산부문', 'DIVISION', 'co', 'execP', { displayOrder: 1 }),
  org('hA', '제조본부', 'HEADQUARTERS', 'dP', 'hqA'),
  org('tA1', '생산1팀', 'TEAM', 'hA', 'leadA1'),
  org('tA2', '생산2팀', 'TEAM', 'hA', 'leadA2'),
  org('hB', '품질본부', 'HEADQUARTERS', 'dP', 'hqB'),
  org('tB1', '품질팀', 'TEAM', 'hB', 'leadB1'),
  org('tD', '안전팀', 'TEAM', 'dP', 'leadD'),
  org('tOld', '옛 팀', 'TEAM', 'dP', 'leadD', { archivedAt: new Date('2026-01-01') }),
  org('tSec', '비서팀', 'TEAM', 'dP', 'leadSec', { isSimpleEval: true }),
  // 영업 — 부문 위에 상위 부문
  org('dS', '영업총괄', 'DIVISION', 'co', 'execTop', { displayOrder: 2 }),
  org('dS1', '영업1부문', 'DIVISION', 'dS', 'execS1'),
  org('tS1', '영업1팀', 'TEAM', 'dS1', 'leadS1'),
  org('dS2', '영업2부문', 'DIVISION', 'dS', 'execS2'),
  org('tS2', '영업2팀', 'TEAM', 'dS2', 'leadS2'),
  // 팀 없는 본부(본부가 곧 팀처럼 쓰이는 사업소)
  org('hN', '남부사업소', 'HEADQUARTERS', 'dS2', 'hqN'),
];

const user = (id, name, role, organizationId, extra = {}) => ({ id, name, role, organizationId, isActive: true, ...extra });
const USERS = [
  user('ceo', '대표', 'CEO', 'co'),
  user('execP', '생산임원', 'EXECUTIVE', 'dP'),
  user('subP', '부공장장', 'EXECUTIVE', 'dP'),              // 차순위 임원 — 부문 소속, 책임자 아님
  user('hqA', '제조본부장', 'EXECUTIVE', 'hA'),
  user('hqB', '품질본부장', 'TEAM_LEAD', 'hB'),             // 팀장 역할 본부장
  user('leadA1', '가팀장', 'TEAM_LEAD', 'tA1'),
  user('a1x', '김가', 'MEMBER', 'tA1'),
  user('a1y', '나현', 'MEMBER', 'tA1'),
  user('leadA2', '나팀장', 'TEAM_LEAD', 'tA2'),
  user('a2x', '박다', 'MEMBER', 'tA2'),
  user('leadB1', '다팀장', 'TEAM_LEAD', 'tB1'),
  user('b1x', '이라', 'MEMBER', 'tB1'),
  user('leadD', '라팀장', 'TEAM_LEAD', 'tD'),
  user('dx', '최마', 'MEMBER', 'tD'),
  user('leadSec', '비서팀장', 'TEAM_LEAD', 'tSec'),
  user('execTop', '영업총괄임원', 'EXECUTIVE', 'dS'),
  user('execS1', '영업1임원', 'EXECUTIVE', 'dS1'),
  user('leadS1', '마팀장', 'TEAM_LEAD', 'tS1'),
  user('execS2', '영업2임원', 'EXECUTIVE', 'dS2'),
  user('leadS2', '바팀장', 'TEAM_LEAD', 'tS2'),
  user('hqN', '사업소장', 'TEAM_LEAD', 'hN'),
];
const byId = Object.fromEntries(USERS.map(u => [u.id, u]));

let seq = 0;
const goal = (organizationId, userId, status, extra = {}) => ({
  id: extra.id ?? `g${++seq}`, organizationId, userId, status, title: extra.title ?? `목표 ${seq}`,
  collaboratorIds: [], relatedOrgIds: [organizationId], cycleYear: 2026, progress: 0, ...extra,
});

/** 화면(approvals/page.tsx load)과 같은 조회 범위 — 임원은 소속 부문 전체를 불러온다 */
function scopeOf(me) {
  const roots = new Set([me.organizationId, ...ORGS.filter(o => o.leaderId === me.id).map(o => o.id)]);
  if (me.role === 'EXECUTIVE') {
    let cur = ORGS.find(o => o.id === me.organizationId);
    while (cur && cur.type !== 'DIVISION') cur = ORGS.find(o => o.id === cur.parentId);
    if (cur) roots.add(cur.id);
  }
  return [...new Set([...roots].flatMap(id => getDescendantOrgIds(id, ORGS)))];
}
/** 화면과 같은 순서로: 범위의 목표 → 대기함에 오르는 건 → 팀별 묶음 */
function inbox(meId, { all = [], weightReqs = [], users = USERS, year = true, orgs = ORGS } = {}) {
  const me = byId[meId];
  const usersMap = Object.fromEntries(users.map(u => [u.id, u]));
  const scope = scopeOf(me);
  const rows = all.filter(g => scope.includes(g.organizationId)
    && getApprovalRowState(g, orgs, usersMap, me.id, me.role).state !== 'NONE');
  const myOrgIds = myApprovalOrgIds(scope, orgs, me);
  const mine = new Set(myOrgIds);
  const yearGoals = year ? all.filter(g => mine.has(g.organizationId) || (g.relatedOrgIds ?? []).some(o => mine.has(o))) : null;
  return { rows, myOrgIds, teams: buildApprovalTeams({ me, allOrgs: orgs, users, myOrgIds, goals: rows, weightReqs, yearGoals }) };
}
const names = teams => teams.map(t => t.name);
const team = (teams, name) => teams.find(t => t.name === name);

describe('내가 승인하는 조직', () => {
  it('부문 책임 임원은 산하 팀 전부, 차순위 임원도 같다', () => {
    for (const id of ['execP', 'subP']) {
      const teams = myApprovalOrgIds(scopeOf(byId[id]), ORGS, byId[id]).filter(o => o.startsWith('t'));
      expect(teams.sort()).toEqual(['tA1', 'tA2', 'tB1', 'tD']);
    }
  });

  it('본부장은 화면이 부문 전체를 불러와도 본인 본부의 팀만이다', () => {
    expect(scopeOf(byId.hqA)).toEqual(expect.arrayContaining(['tB1', 'tD'])); // 불러오는 범위에는 다른 본부의 팀이 들어 있다
    expect(myApprovalOrgIds(scopeOf(byId.hqA), ORGS, byId.hqA).sort()).toEqual(['tA1', 'tA2']);
    expect(myApprovalOrgIds(scopeOf(byId.hqB), ORGS, byId.hqB)).toEqual(['tB1']);
  });

  it('상위 부문 임원은 아래 부문들의 팀까지, 아래 부문 임원은 자기 부문만', () => {
    expect(myApprovalOrgIds(scopeOf(byId.execTop), ORGS, byId.execTop)).toEqual(expect.arrayContaining(['tS1', 'tS2', 'hN']));
    const s1 = myApprovalOrgIds(scopeOf(byId.execS1), ORGS, byId.execS1);
    expect(s1).toContain('tS1');
    expect(s1).not.toContain('tS2');
  });

  it('보관된 조직·간편평가 조직·회사 최상위 조직은 빠진다', () => {
    const ids = myApprovalOrgIds([...scopeOf(byId.execP), 'co'], ORGS, byId.execP);
    expect(ids).not.toContain('tOld');
    expect(ids).not.toContain('tSec');
    expect(ids).not.toContain('co');
  });

  it('책임자가 아닌 소속 조직은 내 팀이 아니다', () => {
    const plain = user('plain', '소속만', 'TEAM_LEAD', 'tA1');
    expect(isApproverOf('tA1', ORGS, plain)).toBe(false);
    expect(isApproverOf('tA1', ORGS, byId.leadA1)).toBe(true);
  });
});

describe('대기 건 묶기', () => {
  const ALL = () => [
    goal('tA1', 'a1x', 'LEAD_APPROVED', { hqApprovedBy: 'hqA', leadApprovedBy: 'leadA1' }), // 임원 차례
    goal('tA1', 'a1y', 'PENDING_APPROVAL'),                                                 // 팀장 검토 중
    goal('tA2', 'a2x', 'COMPLETED', { completionLeadApprovedBy: 'leadA2', completionHqApprovedBy: 'hqA' }),
    goal('tB1', 'b1x', 'PENDING_ABANDON', { abandonLeadApprovedBy: 'leadB1' }),
    goal('hA', 'hqA', 'PENDING_APPROVAL'),                                                   // 본부장 본인 목표(본부 직속)
    goal('tD', 'dx', 'IN_PROGRESS'),                                                         // 대기 아님
  ];

  it('대기 건은 하나도 빠지지 않고 한 번씩만 들어간다', () => {
    const all = ALL();
    for (const id of ['execP', 'subP', 'hqA', 'hqB', 'leadA1', 'leadA2', 'leadB1', 'leadD']) {
      const { rows, teams } = inbox(id, { all });
      expect(teams.flatMap(t => t.goals.map(g => g.id)).sort()).toEqual(rows.map(g => g.id).sort());
    }
    expect(inbox('execP', { all }).rows).toHaveLength(5);
  });

  it('한 해 목표를 불러오지 못했어도 대기 건은 그대로 묶인다 — 현황은 비워 둔다', () => {
    const { rows, teams } = inbox('execP', { all: ALL(), year: false });
    expect(teams.flatMap(t => t.goals)).toHaveLength(rows.length);
    expect(teams.every(t => t.year === null)).toBe(true);
    expect(names(teams)).toEqual(expect.arrayContaining(['생산1팀', '생산2팀', '품질팀', '안전팀']));
  });

  it('조직도 순서로 나오고, 여러 본부의 팀이면 본부 이름을 함께 알려 준다', () => {
    const { teams } = inbox('execP', { all: ALL() });
    expect(names(teams)).toEqual(['안전팀', '제조본부 직속', '생산1팀', '생산2팀', '품질본부 직속', '품질팀']);
    expect(team(teams, '생산1팀').path).toBe('제조본부');
    expect(team(teams, '품질팀').path).toBe('품질본부');
    expect(team(teams, '안전팀').path).toBe('');            // 부문 바로 아래
    expect(inbox('hqA', { all: ALL() }).teams.every(t => t.path === '')).toBe(true);
  });

  it('상위 부문 임원에게는 아래 부문 이름까지 이어 보여 준다', () => {
    const { teams } = inbox('execTop', { all: [goal('tS2', 'leadS2', 'PENDING_APPROVAL'), goal('hN', 'hqN', 'IN_PROGRESS')] });
    expect(team(teams, '영업2팀').path).toBe('영업2부문');
    expect(team(teams, '남부사업소').path).toBe('영업2부문');   // 아래에 팀이 없는 본부는 '직속'을 붙이지 않는다
  });

  it('표시 순서가 정해진 조직은 그 순서를 따른다', () => {
    const orgs = ORGS.map(o => (o.id === 'tA2' ? { ...o, displayOrder: 1 } : o));
    const { teams } = inbox('hqA', { all: ALL(), orgs });
    expect(names(teams)).toEqual(['생산2팀', '생산1팀']);
  });

  it('팀을 하나만 맡은 팀장은 묶음도 하나다(화면은 종전 목록 그대로)', () => {
    expect(inbox('leadA1', { all: ALL() }).teams).toHaveLength(1);
  });

  it('두 팀을 겸직하는 팀장은 팀이 나뉜다', () => {
    const orgs = ORGS.map(o => (o.id === 'tD' ? { ...o, leaderId: 'leadA1' } : o));
    const all = [goal('tA1', 'a1x', 'PENDING_APPROVAL', { id: 'x1' }), goal('tD', 'dx', 'PENDING_APPROVAL', { id: 'x2' })];
    const me = byId.leadA1;
    const scope = [...new Set(['tA1', 'tD'])];
    const myOrgIds = myApprovalOrgIds(scope, orgs, me);
    const teams = buildApprovalTeams({ me, allOrgs: orgs, users: USERS, myOrgIds, goals: all, weightReqs: [], yearGoals: all });
    expect(names(teams).sort()).toEqual(['생산1팀', '안전팀']);
    expect(team(teams, '안전팀').goals.map(g => g.id)).toEqual(['x2']);
  });

  it('가중치 변경 요청은 요청한 사람의 지금 소속 팀에 들어간다', () => {
    const weightReqs = [
      { id: 'w1', userId: 'leadD', organizationId: 'tA1', cycleYear: 2026 },   // 요청 뒤 소속이 바뀐 경우 — 지금 소속(안전팀)
      { id: 'w2', userId: 'gone', organizationId: 'tA2', cycleYear: 2026 },    // 사용자 목록에 없으면 요청에 적힌 소속
    ];
    const { teams } = inbox('execP', { all: [], weightReqs });
    expect(team(teams, '안전팀').weightReqs.map(w => w.id)).toEqual(['w1']);
    expect(team(teams, '생산2팀').weightReqs.map(w => w.id)).toEqual(['w2']);
    expect(teams.flatMap(t => t.weightReqs)).toHaveLength(2);
  });

  it('조직을 알 수 없는 요청도 버리지 않는다(맨 뒤)', () => {
    const { teams } = inbox('execP', { weightReqs: [{ id: 'w9', userId: 'gone', cycleYear: 2026 }] });
    expect(teams.at(-1).name).toBe('소속 조직을 알 수 없음');
    expect(teams.at(-1).weightReqs).toHaveLength(1);
    expect(teams.at(-1).year).toBeNull();
  });
});

describe('다른 조직 정보가 드러나지 않는다', () => {
  it('본부장에게는 다른 본부·부문 직속 팀의 이름·사람·목표가 나오지 않는다', () => {
    const all = [goal('tB1', 'b1x', 'IN_PROGRESS'), goal('tD', 'dx', 'PENDING_APPROVAL'), goal('tA1', 'a1x', 'PENDING_APPROVAL')];
    const { teams } = inbox('hqA', { all });
    expect(names(teams)).toEqual(['생산1팀', '생산2팀']);
    const people = teams.flatMap(t => t.year.without.map(u => u.organizationId));
    expect(new Set(people)).toEqual(new Set(['tA1', 'tA2']));
    expect(teams.flatMap(t => t.year.others.map(g => g.organizationId))).toEqual([]);
  });

  it('겸직자가 다른 팀에 등록한 목표는 소속 팀의 목표로 세지 않는다(핵심목표관리와 같은 기준)', () => {
    const all = [goal('tB1', 'leadA1', 'IN_PROGRESS', { relatedOrgIds: ['tB1', 'tA1'] })];
    const { teams } = inbox('execP', { all });
    expect(team(teams, '생산1팀').year.total).toBe(0);
    expect(team(teams, '품질팀').year.total).toBe(1);
  });
});

describe('팀의 한 해 목표 현황', () => {
  const ALL = () => [
    goal('tA1', 'a1x', 'LEAD_APPROVED', { id: 'wait', leadApprovedBy: 'leadA1' }),
    goal('tA1', 'a1x', 'IN_PROGRESS', { id: 'run', title: '나 목표' }),
    goal('tA1', 'leadA1', 'APPROVED', { id: 'run2', title: '가 목표' }),
    goal('tA1', 'a1x', 'COMPLETED', { id: 'done', completionLeadApprovedBy: 'leadA1', completionHqApprovedBy: 'hqA', completionExecApprovedBy: 'execP' }),
    goal('tA1', 'a1x', 'DRAFT', { id: 'draft' }),
    goal('tA1', 'a1x', 'REJECTED', { id: 'rejected' }),
    goal('tA1', 'a1x', 'ABANDONED', { id: 'abandoned', approvedBy: 'execP' }),
    goal('tA1', 'a1x', 'IN_PROGRESS', { id: 'trash', trashedAt: new Date() }),
    goal('tA1', 'a1x', 'IN_PROGRESS', { id: 'soft', softDeletedAt: new Date() }),
    goal('tA2', 'a2x', 'PENDING_APPROVAL', { id: 'joint', collaboratorIds: ['a1y'], relatedOrgIds: ['tA2', 'tA1'] }),
  ];

  it('승인 대기·진행 중·완료로 세고 임시저장·반려·포기·휴지통은 뺀다', () => {
    const y = team(inbox('hqA', { all: ALL() }).teams, '생산1팀').year;
    expect([y.total, y.waiting, y.active, y.completed]).toEqual([4, 1, 2, 1]);
  });

  it('다른 팀 목표에 참여하는 건은 팀 목표 수에 넣지 않고 따로 센다', () => {
    const { teams } = inbox('hqA', { all: ALL() });
    expect(team(teams, '생산1팀').year.joined).toBe(1);        // a1y 가 생산2팀 목표에 참여
    expect(team(teams, '생산2팀').year).toMatchObject({ total: 1, joined: 0 });
  });

  it('그 밖의 목표에는 대기함에 이미 나온 목표를 다시 넣지 않는다(승인 대기 → 진행 중 → 완료, 이름순. 참여하는 다른 팀 목표는 맨 뒤)', () => {
    const t = team(inbox('hqA', { all: ALL() }).teams, '생산1팀');
    expect(t.goals.map(g => g.id)).toEqual(['wait']);
    expect(t.year.others.map(g => g.id)).toEqual(['run2', 'run', 'done', 'joint']);
  });

  it('내가 앞 단계에서 이미 승인해 대기함에서 빠진 목표도 그 밖의 목표에 남는다', () => {
    const orgs = ORGS.map(o => (o.id === 'tA2' ? { ...o, leaderId: 'leadA1' } : o));
    const all = ALL();
    const me = byId.leadA1;
    const usersMap = byId;
    const rows = all.filter(g => ['tA1', 'tA2'].includes(g.organizationId) && getApprovalRowState(g, orgs, usersMap, me.id, me.role).state !== 'NONE');
    const teams = buildApprovalTeams({ me, allOrgs: orgs, users: USERS, myOrgIds: myApprovalOrgIds(['tA1', 'tA2'], orgs, me), goals: rows, weightReqs: [], yearGoals: all });
    expect(rows.map(g => g.id)).toEqual(['joint']);                                   // 1차 승인을 마친 'wait' 는 대기함에서 빠졌다
    expect(team(teams, '생산1팀').year.others.map(g => g.id)).toContain('wait');
  });

  it('수행하거나 참여하는 목표가 하나도 없는 사람만 짚는다 — 다른 팀 목표에 참여하면 없는 사람이 아니다', () => {
    const { teams } = inbox('execP', { all: ALL() });
    expect(team(teams, '생산1팀').year.without.map(u => u.id)).toEqual([]);            // a1y 는 생산2팀 목표에 참여
    expect(team(teams, '생산2팀').year.without.map(u => u.id)).toEqual(['leadA2']);     // 팀장도 센다
    expect(team(teams, '품질팀').year.without.map(u => u.name)).toEqual(['다팀장', '이라']); // 이름순
  });

  it('임시저장·반려만 있는 사람은 목표가 없는 사람이다', () => {
    const all = [goal('tA1', 'a1x', 'DRAFT'), goal('tA1', 'a1y', 'REJECTED'), goal('tA1', 'leadA1', 'IN_PROGRESS')];
    expect(team(inbox('hqA', { all }).teams, '생산1팀').year.without.map(u => u.id)).toEqual(['a1x', 'a1y']);
  });

  it('휴직자·퇴사자·임원·보는 사람 본인은 목표가 없는 사람으로 짚지 않는다', () => {
    const users = [
      ...USERS,
      user('leave', '휴직', 'MEMBER', 'tA1', { isOnLeave: true }),
      user('left', '퇴사', 'MEMBER', 'tA1', { isActive: false }),
      user('execIn', '팀소속임원', 'EXECUTIVE', 'tA1'),
    ];
    const ids = team(inbox('hqA', { all: [], users }).teams, '생산1팀').year.without.map(u => u.id);
    expect(ids).toEqual(['leadA1', 'a1x', 'a1y']);
    const mine = inbox('leadA1', { all: [], users }).teams[0].year.without.map(u => u.id);
    expect(mine).toEqual(['a1x', 'a1y']);
  });

  it('아무것도 올리지 않은 팀도 나온다. 사람도 목표도 없는 팀은 나오지 않는다', () => {
    const { teams } = inbox('execP', { all: [goal('tA1', 'a1x', 'PENDING_APPROVAL')], users: USERS.filter(u => u.organizationId !== 'tB1') });
    expect(team(teams, '안전팀').goals).toEqual([]);
    expect(team(teams, '안전팀').year).toMatchObject({ total: 0 });
    expect(team(teams, '안전팀').year.without).toHaveLength(2);
    expect(team(teams, '품질팀')).toBeUndefined();
  });

  it('본부 직속은 직속 목표가 있거나 목표 없는 직속 인원이 있을 때만 나온다', () => {
    // 팀장 역할 본부장(hqB)은 본부 직속 인원이다 — 산하 팀에 목표를 등록했으면 나오지 않는다
    expect(names(inbox('execP', { all: [] }).teams)).toContain('품질본부 직속');
    const { teams } = inbox('execP', { all: [goal('tB1', 'hqB', 'IN_PROGRESS')] });
    expect(names(teams)).not.toContain('품질본부 직속');
    expect(names(teams)).not.toContain('제조본부 직속');       // 직속 인원이 임원뿐
    expect(names(teams)).not.toContain('생산부문 직속');
  });
});

describe('참여 인원', () => {
  it('수행자 먼저, 공동수행자 순. 중복은 한 번만', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: ['a1y', 'a1x', 'leadA1', 'a1y'] });
    expect(goalParticipants(g, byId, ORGS).map(p => p.name)).toEqual(['김가', '나현', '가팀장']);
  });

  it('다른 조직 사람에게만 조직 이름을 붙인다', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: ['a1y', 'b1x'] });
    expect(goalParticipants(g, byId, ORGS)).toEqual([
      { id: 'a1x', name: '김가' }, { id: 'a1y', name: '나현' }, { id: 'b1x', name: '이라', orgName: '품질팀' },
    ]);
    // 겸직자가 다른 팀에 등록한 목표 — 수행자의 소속은 카드에 따로 나오므로 붙이지 않는다
    expect(goalParticipants(goal('tD', 'a1x', 'PENDING_APPROVAL'), byId, ORGS)).toEqual([{ id: 'a1x', name: '김가' }]);
  });

  it('목록에 없는 계정(가려졌거나 삭제됨)은 이름도 자리도 내지 않는다', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: ['hidden', 'a1y'] });
    expect(goalParticipants(g, byId, ORGS).map(p => p.id)).toEqual(['a1x', 'a1y']);
  });

  it('공동수행자 칸이 없는 옛 목표도 받는다', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: undefined });
    expect(goalParticipants(g, byId, ORGS).map(p => p.name)).toEqual(['김가']);
  });

  it('수행자 변경 요청이면 승인된 뒤의 인원을 따로 알려 준다', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', {
      collaboratorIds: ['a1y'], pendingOwnerId: 'b1x', pendingOwnerOrgId: 'tB1', pendingCollaboratorIds: ['a1x', 'b1x'],
    });
    expect(goalParticipants(g, byId, ORGS).map(p => p.name)).toEqual(['김가', '나현']);          // 지금 인원
    expect(participantsAfterApproval(g, byId, ORGS)).toEqual([                                   // 바뀔 인원 — 새 팀 기준
      { id: 'b1x', name: '이라' }, { id: 'a1x', name: '김가', orgName: '생산1팀' },
    ]);
  });

  it('바뀔 공동수행자가 따로 없으면 지금 공동수행자를 이어 쓴다(최종 승인 처리와 같다)', () => {
    const g = goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: ['a1y'], pendingOwnerId: 'leadA1' });
    expect(participantsAfterApproval(g, byId, ORGS).map(p => p.name)).toEqual(['가팀장', '나현']);
  });

  it('수행자 변경 요청이 아니면 없다', () => {
    expect(participantsAfterApproval(goal('tA1', 'a1x', 'PENDING_APPROVAL', { collaboratorIds: ['a1y'] }), byId, ORGS)).toBeNull();
  });
});

describe("'최종' 문구는 마지막 결재자에게만", () => {
  // 부문이 없는 본부(본부장이 최종 승인자)까지 넣는다
  const orgs = [...ORGS, org('hX', '직할본부', 'HEADQUARTERS', 'co', 'hqX'), org('tX', '직할팀', 'TEAM', 'hX', 'leadX')];
  const hasTop = orgId => !!topExecOrgOf(getOrgChain(orgId, orgs));

  it('팀마다 결재선의 모든 단계에서, 마지막 단계일 때만 최종이고 나머지는 최종이 아니다', () => {
    const seen = {};
    for (const team of orgs.filter(o => o.type === 'TEAM' && !o.archivedAt)) {
      const g = goal(team.id, 'nobody', 'PENDING_APPROVAL');
      const chain = buildApprovalChain(g, orgs, 'MEMBER');
      seen[team.id] = chain.map((stage, i) => {
        const role = getMyApprovalRole(g, orgs, stage.userId, 'EXECUTIVE', orgs.find(o => o.id === stage.orgId));
        const step = approvalStepName(role, hasTop(team.id));
        expect(step === '최종', `${team.name} ${stage.orgName}`).toBe(i === chain.length - 1);
        return step;
      });
    }
    expect(seen).toMatchObject({
      tA1: ['1차', '2차', '최종'],   // 팀장 → 본부장 → 임원
      tD: ['1차', '최종'],           // 팀장 → 임원
      tS1: ['1차', '부문', '최종'],  // 팀장 → 부문 임원 → 상위임원
      tX: ['1차', '최종'],           // 팀장 → 본부장(부문 없음)
    });
  });

  it('상위임원이 없으면 안내 문구는 종전과 같다', () => {
    expect(approvalGuide('TEAM_LEAD', false, false)).toBe('1차 승인 후 임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('TEAM_LEAD', true, false)).toBe('1차 승인 후 본부장 2차 승인을 거쳐 임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('HQ_HEAD', true, false)).toBe('팀장 1차 승인 완료된 목표입니다. 승인 후 담당 임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('EXEC', false, false)).toBe('팀원 목표(1차 승인 완료) 및 팀장 목표의 최종 승인입니다.');
  });

  it('상위임원이 있으면 최종 승인자를 상위임원으로 알린다', () => {
    expect(approvalGuide('TEAM_LEAD', false, true)).toBe('1차 승인 후 부문 승인을 거쳐 상위임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('TEAM_LEAD', true, true)).toBe('1차 승인 후 본부장 2차 승인과 부문 승인을 거쳐 상위임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('HQ_HEAD', true, true)).toBe('팀장 1차 승인 완료된 목표입니다. 승인 후 부문 승인을 거쳐 상위임원에게 최종 승인 요청이 갑니다.');
    expect(approvalGuide('EXEC', false, true)).toBe('팀원 목표(1차 승인 완료) 및 팀장 목표의 부문 승인입니다. 승인 후 상위임원에게 최종 승인 요청이 갑니다.');
  });

  it('상위임원 본인과 단계를 아직 모를 때(불러오는 중)에는 안내를 내지 않는다', () => {
    expect(approvalGuide('TOP_EXEC', false, true)).toBeNull();
    expect(approvalGuide(null, false, false)).toBeNull();
  });
});
