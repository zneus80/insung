/**
 * 목표 소속 조직 결정·폼 밖 상신의 본인 단계 자동 승인 — 계산 로직 검증
 *
 *  1. resolveGoalOrgId        — 수정 저장 때 목표 소속(organizationId)을 어디로 둘지
 *  2. computeDirectSubmitApproval — 상세 화면 '상신'·목록 '재상신'의 결재 시작 상태
 *  3. currentPendingStageIdx  — 완료 확인의 대기 단계(본부장 본인 목표는 본부장 단계를 건너뜀)
 *
 * 에뮬레이터 없이 실행:
 *   npx vitest run tests/goal-org-submit.test.mjs
 */
import { describe, it, expect } from 'vitest';
import {
  resolveGoalOrgId,
  isOrgInGoalScope,
  computeDirectSubmitApproval,
  computeSubmitterAutoApproval,
  buildApprovalChain,
  currentPendingStageIdx,
  getApprovalRowState,
  filterMyActionableGoals,
} from '../src/lib/approval-filters.ts';

// 회사 > 상위부문 > 부문 > 본부 > 팀A·팀B, 부문 직속 팀C·팀D, 다른 부문의 팀X
const ORGS = [
  { id: 'co',    type: 'COMPANY',      parentId: null,   leaderId: null },
  { id: 'top',   type: 'DIVISION',     parentId: 'co',   leaderId: 'u-top' },
  { id: 'div',   type: 'DIVISION',     parentId: 'top',  leaderId: 'u-exec' },
  { id: 'hq',    type: 'HEADQUARTERS', parentId: 'div',  leaderId: 'u-hq' },
  { id: 'teamA', type: 'TEAM',         parentId: 'hq',   leaderId: 'u-leadA' },
  { id: 'teamB', type: 'TEAM',         parentId: 'hq',   leaderId: 'u-leadA' },   // 겸직: A·B 모두 u-leadA
  { id: 'teamC', type: 'TEAM',         parentId: 'div',  leaderId: 'u-leadC' },
  { id: 'teamD', type: 'TEAM',         parentId: 'div',  leaderId: null },
  { id: 'div2',  type: 'DIVISION',     parentId: 'co',   leaderId: 'u-exec2' },
  { id: 'teamX', type: 'TEAM',         parentId: 'div2', leaderId: 'u-leadX' },
  { id: 'old',   type: 'TEAM',         parentId: 'hq',   leaderId: null, archivedAt: new Date('2026-01-01') },
];

describe('resolveGoalOrgId — 목표 소속 조직', () => {
  const base = { ownerId: 'u-leadA', ownerHomeOrgId: 'teamA', allOrgs: ORGS };

  it('신규: 산하 팀 탭에서 추가하면 그 팀, 아니면 수행자의 주 소속 (종전과 같음)', () => {
    expect(resolveGoalOrgId({ ...base, targetOrgId: 'teamB' })).toBe('teamB');
    expect(resolveGoalOrgId({ ...base })).toBe('teamA');
  });

  it('수정 + 수행자 그대로: 산하 팀에 등록한 목표는 그 팀에 그대로 둔다 (겸직 팀장)', () => {
    const editGoal = { userId: 'u-leadA', organizationId: 'teamB' };
    expect(resolveGoalOrgId({ ...base, editGoal })).toBe('teamB');
    // 수정 중에 보고 있는 탭(targetOrgId)은 소속을 바꾸지 않는다
    expect(resolveGoalOrgId({ ...base, editGoal, targetOrgId: 'teamA' })).toBe('teamB');
  });

  it('수정 + 수행자 그대로: 본부장이 산하 팀에 등록한 본인 목표도 그 팀에 그대로 둔다', () => {
    const editGoal = { userId: 'u-hq', organizationId: 'teamA' };
    expect(resolveGoalOrgId({ editGoal, ownerId: 'u-hq', ownerHomeOrgId: 'hq', allOrgs: ORGS })).toBe('teamA');
  });

  it('수정 + 수행자 그대로: 주 소속에 등록한 목표는 주 소속 그대로', () => {
    const editGoal = { userId: 'u-leadA', organizationId: 'teamA' };
    expect(resolveGoalOrgId({ ...base, editGoal })).toBe('teamA');
  });

  it('수정 + 수행자 변경: 새 수행자의 주 소속으로 옮긴다 (종전과 같음)', () => {
    const editGoal = { userId: 'u-leadA', organizationId: 'teamB' };
    expect(resolveGoalOrgId({ editGoal, ownerId: 'u-memberC', ownerHomeOrgId: 'teamC', allOrgs: ORGS })).toBe('teamC');
  });

  it('기존 소속이 수행자의 범위 밖이면 종전처럼 주 소속으로 되돌린다 (조직 이동 뒤 남은 옛 소속)', () => {
    expect(resolveGoalOrgId({ ...base, editGoal: { userId: 'u-leadA', organizationId: 'teamX' } })).toBe('teamA');
    expect(resolveGoalOrgId({ ...base, editGoal: { userId: 'u-leadA', organizationId: 'teamC' } })).toBe('teamA');
    // 보관된 조직·기록이 없는 조직도 범위 밖
    expect(resolveGoalOrgId({ ...base, editGoal: { userId: 'u-leadA', organizationId: 'old' } })).toBe('teamA');
    expect(resolveGoalOrgId({ ...base, editGoal: { userId: 'u-leadA', organizationId: 'gone' } })).toBe('teamA');
  });

  it('조직 목록을 못 불러와 범위를 판단할 수 없으면 옮기지 않는다', () => {
    const editGoal = { userId: 'u-leadA', organizationId: 'teamB' };
    expect(resolveGoalOrgId({ ...base, allOrgs: [], editGoal })).toBe('teamB');
  });

  it('기존 소속 값이 비어 있으면 수행자의 주 소속', () => {
    expect(resolveGoalOrgId({ ...base, editGoal: { userId: 'u-leadA', organizationId: '' } })).toBe('teamA');
  });
});

describe('isOrgInGoalScope — 목표를 둘 수 있는 조직', () => {
  it('주 소속과 그 산하, 책임 조직과 그 산하만 범위', () => {
    // 본부장(주 소속 본부): 본부와 산하 팀
    expect(isOrgInGoalScope('hq', 'u-hq', 'hq', ORGS)).toBe(true);
    expect(isOrgInGoalScope('teamA', 'u-hq', 'hq', ORGS)).toBe(true);
    expect(isOrgInGoalScope('teamC', 'u-hq', 'hq', ORGS)).toBe(false);
    // 겸직 팀장(주 소속 팀A, 팀B 책임)
    expect(isOrgInGoalScope('teamB', 'u-leadA', 'teamA', ORGS)).toBe(true);
    expect(isOrgInGoalScope('hq', 'u-leadA', 'teamA', ORGS)).toBe(false);
    // 일반 팀원
    expect(isOrgInGoalScope('teamA', 'u-member', 'teamA', ORGS)).toBe(true);
    expect(isOrgInGoalScope('teamB', 'u-member', 'teamA', ORGS)).toBe(false);
  });
});

describe('computeDirectSubmitApproval — 상세 화면 상신·목록 재상신', () => {
  const submit = (goalOrgId, ownerRole, me, myRole, myOrg) => computeDirectSubmitApproval({
    goal: { organizationId: goalOrgId }, ownerRole, allOrgs: ORGS,
    submitterId: me, submitterRole: myRole, submitterOrgId: myOrg,
  });

  it('팀장 역할 본부장이 산하 팀에 등록한 본인 목표: 본부장 단계 자동 승인 → 임원 단계 대기', () => {
    const r = submit('teamA', 'TEAM_LEAD', 'u-hq', 'TEAM_LEAD', 'hq');
    expect(r.status).toBe('LEAD_APPROVED');
    expect(r.stageRole).toBe('HQ_HEAD');
    expect(r.fields.hqApprovedBy).toBe('u-hq');
    expect(r.fields.hqApprovedAt).toBeInstanceOf(Date);
    // 보안 규칙이 받는 모양: 본부장 단계 기록만, 팀장·임원 단계 기록은 없음
    expect(Object.keys(r.fields).sort()).toEqual(['hqApprovedAt', 'hqApprovedBy']);

    // 저장 직후 상태에서 다음 결재자는 임원(부문) — 본인 단계에서 멈추지 않는다
    const goal = { organizationId: 'teamA', userId: 'u-hq', status: r.status, ...r.fields };
    const chain = buildApprovalChain(goal, ORGS, 'TEAM_LEAD');
    expect(chain.map(s => s.role)).toEqual(['HQ_HEAD', 'EXEC', 'TOP_EXEC']);
    expect(chain[currentPendingStageIdx(goal, chain)].userId).toBe('u-exec');
  });

  it('자동 승인이 없으면(종전) 같은 목표가 본인 단계에서 멈춘다 — 고치려는 문제의 확인', () => {
    const goal = { organizationId: 'teamA', userId: 'u-hq', status: 'PENDING_APPROVAL' };
    const chain = buildApprovalChain(goal, ORGS, 'TEAM_LEAD');
    expect(chain[currentPendingStageIdx(goal, chain)].userId).toBe('u-hq');
  });

  it('본부장이 본부 명의로 둔 본인 목표: 본부장 단계가 없으므로 종전대로 승인요청', () => {
    const r = submit('hq', 'TEAM_LEAD', 'u-hq', 'TEAM_LEAD', 'hq');
    expect(r).toEqual({ status: 'PENDING_APPROVAL', fields: {}, stageRole: null });
  });

  it('팀원·팀장·겸직 팀장의 본인 목표: 결재선에 본인이 없으므로 종전대로 승인요청', () => {
    expect(submit('teamA', 'MEMBER', 'u-member', 'MEMBER', 'teamA').status).toBe('PENDING_APPROVAL');
    expect(submit('teamA', 'TEAM_LEAD', 'u-leadA', 'TEAM_LEAD', 'teamA').status).toBe('PENDING_APPROVAL');
    expect(submit('teamB', 'TEAM_LEAD', 'u-leadA', 'TEAM_LEAD', 'teamA').status).toBe('PENDING_APPROVAL');
    expect(submit('teamC', 'TEAM_LEAD', 'u-leadC', 'TEAM_LEAD', 'teamC').status).toBe('PENDING_APPROVAL');
  });

  it('규칙이 받지 않는 자동 승인은 적용하지 않는다 — 종전대로 승인요청', () => {
    // 임원 역할: 폼은 임원 단계까지 자동 승인하지만, 이 경로는 종전 동작을 유지한다
    const viaForm = computeSubmitterAutoApproval({
      newOwnerOrgId: 'teamC', newOwnerRole: 'EXECUTIVE', allOrgs: ORGS,
      submitterId: 'u-exec', submitterRole: 'EXECUTIVE', submitterOrgId: 'div',
    });
    expect(viaForm.stageRole).toBe('EXEC');
    expect(submit('teamC', 'EXECUTIVE', 'u-exec', 'EXECUTIVE', 'div'))
      .toEqual({ status: 'PENDING_APPROVAL', fields: {}, stageRole: null });
    // 팀장 역할인데 임원 단계(부문) 책임자인 경우 — 임원 단계 자동 승인은 규칙이 거절한다
    const orgs = ORGS.map(o => (o.id === 'div' ? { ...o, leaderId: 'u-tl-div' } : o));
    const r = computeDirectSubmitApproval({
      goal: { organizationId: 'teamC' }, ownerRole: 'TEAM_LEAD', allOrgs: orgs,
      submitterId: 'u-tl-div', submitterRole: 'TEAM_LEAD', submitterOrgId: 'div',
    });
    expect(r).toEqual({ status: 'PENDING_APPROVAL', fields: {}, stageRole: null });
    // 팀원 역할인데 팀 책임자로 지정된 경우 — 팀장 단계 자동 승인도 규칙이 거절한다
    const orgs2 = ORGS.map(o => (o.id === 'teamD' ? { ...o, leaderId: 'u-odd' } : o));
    const r2 = computeDirectSubmitApproval({
      goal: { organizationId: 'teamD' }, ownerRole: 'MEMBER', allOrgs: orgs2,
      submitterId: 'u-odd', submitterRole: 'MEMBER', submitterOrgId: 'teamD',
    });
    expect(r2).toEqual({ status: 'PENDING_APPROVAL', fields: {}, stageRole: null });
  });

  it('조직 목록이 비어 있으면 종전대로 승인요청', () => {
    const r = computeDirectSubmitApproval({
      goal: { organizationId: 'teamA' }, ownerRole: 'TEAM_LEAD', allOrgs: [],
      submitterId: 'u-hq', submitterRole: 'TEAM_LEAD', submitterOrgId: 'hq',
    });
    expect(r.status).toBe('PENDING_APPROVAL');
  });
});

describe('수정 폼: 소속 유지가 자동 승인 계산에 미치는 영향', () => {
  // 폼은 resolveGoalOrgId 결과를 그대로 computeSubmitterAutoApproval 의 조직으로 넘긴다
  const formSubmit = (editGoal) => {
    const orgId = resolveGoalOrgId({ editGoal, ownerId: 'u-hq', ownerHomeOrgId: 'hq', allOrgs: ORGS });
    return { orgId, ...computeSubmitterAutoApproval({
      newOwnerOrgId: orgId, newOwnerRole: 'TEAM_LEAD', allOrgs: ORGS,
      submitterId: 'u-hq', submitterRole: 'TEAM_LEAD', submitterOrgId: 'hq',
    }) };
  };

  it('본부장이 산하 팀 목표를 수정·재상신: 소속은 그 팀, 본부장 단계는 자동 승인', () => {
    const r = formSubmit({ userId: 'u-hq', organizationId: 'teamA' });
    expect(r.orgId).toBe('teamA');
    expect(r.status).toBe('LEAD_APPROVED');
    expect(r.stageRole).toBe('HQ_HEAD');
  });

  it('신규 등록(산하 팀 탭)과 수정 재상신의 결과가 같다', () => {
    const created = computeSubmitterAutoApproval({
      newOwnerOrgId: resolveGoalOrgId({ targetOrgId: 'teamA', ownerId: 'u-hq', ownerHomeOrgId: 'hq', allOrgs: ORGS }),
      newOwnerRole: 'TEAM_LEAD', allOrgs: ORGS,
      submitterId: 'u-hq', submitterRole: 'TEAM_LEAD', submitterOrgId: 'hq',
    });
    const edited = formSubmit({ userId: 'u-hq', organizationId: 'teamA' });
    expect(edited.status).toBe(created.status);
    expect(edited.stageRole).toBe(created.stageRole);
  });
});

describe('완료 확인의 대기 단계 — 본부장 본인 목표', () => {
  // 대기 단계의 결재자(없으면 null)
  const pending = (goal, ownerRole, orgs = ORGS) => {
    const chain = buildApprovalChain(goal, orgs, ownerRole);
    const i = currentPendingStageIdx(goal, chain);
    return i < 0 ? null : { role: chain[i].role, userId: chain[i].userId };
  };
  // 상위조직이 없는 구조: 회사 > 부문 > 본부 > 팀
  const FLAT = [
    { id: 'co',   type: 'COMPANY',      parentId: null,  leaderId: null },
    { id: 'div',  type: 'DIVISION',     parentId: 'co',  leaderId: 'u-exec' },
    { id: 'hq',   type: 'HEADQUARTERS', parentId: 'div', leaderId: 'u-hq' },
    { id: 'team', type: 'TEAM',         parentId: 'hq',  leaderId: 'u-lead' },
  ];
  const USERS = {
    'u-hq':     { id: 'u-hq',     role: 'TEAM_LEAD', organizationId: 'hq' },
    'u-exec':   { id: 'u-exec',   role: 'EXECUTIVE', organizationId: 'div' },
    'u-top':    { id: 'u-top',    role: 'EXECUTIVE', organizationId: 'top' },
    'u-leadA':  { id: 'u-leadA',  role: 'TEAM_LEAD', organizationId: 'teamA' },
    'u-lead':   { id: 'u-lead',   role: 'TEAM_LEAD', organizationId: 'team' },
    'u-member': { id: 'u-member', role: 'MEMBER',    organizationId: 'teamA' },
  };
  const own = { organizationId: 'teamA', userId: 'u-hq', status: 'COMPLETED' };   // 본부장이 산하 팀에 둔 본인 목표

  it('완료 요청 직후: 본부장 단계(본인)를 건너뛰고 임원이 확인한다', () => {
    // 결재선 자체는 그대로다 — 완료 확인의 대기 단계만 달라진다
    expect(buildApprovalChain(own, ORGS, 'TEAM_LEAD').map(s => s.role)).toEqual(['HQ_HEAD', 'EXEC', 'TOP_EXEC']);
    expect(pending(own, 'TEAM_LEAD')).toEqual({ role: 'EXEC', userId: 'u-exec' });
  });

  it('임원 확인 뒤에는 상위임원, 최종 확인 뒤에는 대기 단계가 없다(승인대기함에 남지 않는다)', () => {
    expect(pending({ ...own, completionExecApprovedBy: 'u-exec' }, 'TEAM_LEAD')).toEqual({ role: 'TOP_EXEC', userId: 'u-top' });
    expect(pending({ ...own, completionExecApprovedBy: 'u-exec', completionTopApprovedBy: 'u-top' }, 'TEAM_LEAD')).toBeNull();
    // 상위조직이 없으면 임원 확인이 최종
    const flatOwn = { organizationId: 'team', userId: 'u-hq', status: 'COMPLETED' };
    expect(pending(flatOwn, 'TEAM_LEAD', FLAT)).toEqual({ role: 'EXEC', userId: 'u-exec' });
    expect(pending({ ...flatOwn, completionExecApprovedBy: 'u-exec' }, 'TEAM_LEAD', FLAT)).toBeNull();
  });

  it('승인대기함: 임원에게는 처리할 건으로, 본부장 본인에게는 보이지 않는다', () => {
    expect(getApprovalRowState(own, ORGS, USERS, 'u-exec', 'EXECUTIVE').state).toBe('NEXT');
    expect(getApprovalRowState(own, ORGS, USERS, 'u-top', 'EXECUTIVE').state).toBe('UPSTREAM');
    expect(getApprovalRowState(own, ORGS, USERS, 'u-hq', 'TEAM_LEAD').state).toBe('NONE');
    // 최종 확인이 끝나면 임원·상위임원의 대기함과 대기 건수에서 빠진다
    const done = { ...own, completionExecApprovedBy: 'u-exec', completionTopApprovedBy: 'u-top' };
    expect(getApprovalRowState(done, ORGS, USERS, 'u-exec', 'EXECUTIVE').state).toBe('NONE');
    expect(filterMyActionableGoals([own, done], ORGS, USERS, 'u-exec', 'EXECUTIVE')).toEqual([own]);
    expect(filterMyActionableGoals([own, done], ORGS, USERS, 'u-hq', 'TEAM_LEAD')).toEqual([]);
  });

  it('다른 사람의 목표는 종전과 같다 — 본부장 단계를 그대로 거친다', () => {
    // 팀원 목표: 팀장 → 본부장 → 임원 → 상위임원
    const m = { organizationId: 'teamA', userId: 'u-member', status: 'COMPLETED' };
    expect(pending(m, 'MEMBER')).toEqual({ role: 'TEAM_LEAD', userId: 'u-leadA' });
    expect(pending({ ...m, completionLeadApprovedBy: 'u-leadA' }, 'MEMBER')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
    expect(pending({ ...m, completionLeadApprovedBy: 'u-leadA', completionHqApprovedBy: 'u-hq' }, 'MEMBER'))
      .toEqual({ role: 'EXEC', userId: 'u-exec' });
    // 팀장·겸직 팀장 목표: 본부장 → 임원
    const t = { organizationId: 'teamA', userId: 'u-leadA', status: 'COMPLETED' };
    expect(pending(t, 'TEAM_LEAD')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
    expect(pending({ ...t, organizationId: 'teamB' }, 'TEAM_LEAD')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
    expect(pending({ ...t, completionHqApprovedBy: 'u-hq' }, 'TEAM_LEAD')).toEqual({ role: 'EXEC', userId: 'u-exec' });
    // 본부장이 그 목표들의 본부장 단계 결재자인 것도 그대로
    expect(getApprovalRowState(t, ORGS, USERS, 'u-hq', 'TEAM_LEAD').state).toBe('NEXT');
    expect(getApprovalRowState(t, ORGS, USERS, 'u-exec', 'EXECUTIVE').state).toBe('UPSTREAM');
  });

  it('본부 명의로 둔 본부장 본인 목표는 종전과 같다 — 결재선에 본부장 단계가 없어 임원이 확인', () => {
    const h = { organizationId: 'hq', userId: 'u-hq', status: 'COMPLETED' };
    expect(buildApprovalChain(h, ORGS, 'TEAM_LEAD').map(s => s.role)).toEqual(['EXEC', 'TOP_EXEC']);
    expect(pending(h, 'TEAM_LEAD')).toEqual({ role: 'EXEC', userId: 'u-exec' });
  });

  it('신규 승인·포기 요청의 대기 단계는 건드리지 않았다', () => {
    // 신규 승인: 본인 단계 자동 승인(상신 쪽 수정)으로 넘기므로 여기서는 종전 계산 그대로
    expect(pending({ ...own, status: 'PENDING_APPROVAL' }, 'TEAM_LEAD')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
    expect(pending({ ...own, status: 'LEAD_APPROVED' }, 'TEAM_LEAD')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
    expect(pending({ ...own, status: 'LEAD_APPROVED', hqApprovedBy: 'u-hq' }, 'TEAM_LEAD')).toEqual({ role: 'EXEC', userId: 'u-exec' });
    // 포기 요청에는 본부장 단계가 원래 없다
    expect(pending({ ...own, status: 'PENDING_ABANDON' }, 'TEAM_LEAD')).toEqual({ role: 'EXEC', userId: 'u-exec' });
  });

  it('수행자를 알 수 없는 목표(합성 객체)는 건너뛰지 않는다', () => {
    expect(pending({ organizationId: 'teamA', status: 'COMPLETED' }, 'TEAM_LEAD')).toEqual({ role: 'HQ_HEAD', userId: 'u-hq' });
  });

  it('임원 역할 본부장의 본인 목표도 같은 기준 — 상세 화면은 원래 임원이 바로 확인했다', () => {
    expect(pending(own, 'EXECUTIVE')).toEqual({ role: 'EXEC', userId: 'u-exec' });
  });
});
