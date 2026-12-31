/**
 * 한 사람이 같은 결재선의 자리를 둘 이상 맡은 경우의 승인, 상위임원 확인 전의 '완료' 표시
 * (lib/approval-filters.ts · lib/approval-groups.ts · components/goals/GoalStatusBadge.tsx, 2026-12-31)
 *
 *  · 이어진 내 단계는 한 번의 승인으로 함께 처리되고, 어떤 겸직 구성에서도 결재가 멈추지 않는다
 *  · 남는 결재 기록은 단계마다 따로 승인했을 때와 같다
 *  · 책임자가 아닌데 승인할 수 있는 사람(차순위 임원)의 단계는 함께 처리하지 않는다
 *  · 상위임원이 최종 확인하기 전에는 상태 배지가 '완료'로 나오지 않는다
 *
 * 에뮬레이터 없이 실행:
 *   npx vitest run tests/approval-own-stages.test.mjs
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildApprovalChain, currentPendingStageIdx, holdsSeveralSeats, combineMyApproval, awaitsTopCompletion,
  computeSubmitterAutoApproval, computeDirectSubmitApproval, getApprovalRowState,
} from '../src/lib/approval-filters.ts';
import { severalSeatsGuide } from '../src/lib/approval-groups.ts';
import GoalStatusBadge from '../src/components/goals/GoalStatusBadge.tsx';

/**
 * 회사 > (상위 부문) > 부문 > (본부) > 팀.
 * 칸을 넘기지 않으면(undefined) 그 조직이 없고, null 이면 조직은 있는데 책임자가 비어 있다.
 */
function orgsOf({ team, hq, div, top }) {
  const out = [{ id: 'co', name: '회사', type: 'COMPANY', parentId: null, leaderId: 'ceo' }];
  let parentId = 'co';
  const add = (id, name, type, leaderId) => {
    if (leaderId === undefined) return;
    out.push({ id, name, type, parentId, leaderId });
    parentId = id;
  };
  add('top', '상위부문', 'DIVISION', top);
  add('div', '부문', 'DIVISION', div);
  add('hq', '본부', 'HEADQUARTERS', hq);
  add('team', '팀', 'TEAM', team);
  return out;
}
const goalOf = (status, extra = {}) => ({ id: 'g', title: '목표', userId: 'owner', organizationId: 'team', cycleYear: 2026, status, ...extra });
const lead = id => ({ id, role: 'TEAM_LEAD' });
const exec = id => ({ id, role: 'EXECUTIVE' });
const roles = plan => plan?.stages.map(s => s.role) ?? null;
/** 저장할 값에서 시각을 뺀 것 — 상태와 '누가 승인했는지' */
const marks = update => Object.fromEntries(Object.entries(update).filter(([k]) => !k.endsWith('At')));

describe('결재선의 자리를 둘 이상 맡았는가', () => {
  it('팀장·본부장·부문장·상위임원 가운데 두 자리의 책임자', () => {
    expect(holdsSeveralSeats('team', orgsOf({ team: 'a', hq: 'a', div: 'x' }), 'a')).toBe(true);
    expect(holdsSeveralSeats('team', orgsOf({ team: 'x', hq: 'a', div: 'a' }), 'a')).toBe(true);
    expect(holdsSeveralSeats('team', orgsOf({ team: 'x', hq: 'y', div: 'a', top: 'a' }), 'a')).toBe(true);
    expect(holdsSeveralSeats('team', orgsOf({ team: 'a', hq: 'x', div: 'a' }), 'a')).toBe(true);
    expect(holdsSeveralSeats('team', orgsOf({ team: 'a', hq: 'a' }), 'a')).toBe(true);          // 부문 없는 본부
  });
  it('팀장이 비어 있는 팀의 본부장(1차 대행)도 두 자리다 — 부문이 없으면 대행 단계가 없다', () => {
    expect(holdsSeveralSeats('team', orgsOf({ team: null, hq: 'a', div: 'x' }), 'a')).toBe(true);
    expect(holdsSeveralSeats('team', orgsOf({ team: null, hq: 'a' }), 'a')).toBe(false);
  });
  it('한 자리만 맡았거나 결재선 밖의 사람은 아니다', () => {
    const orgs = orgsOf({ team: 'a', hq: 'b', div: 'c', top: 'd' });
    for (const id of ['a', 'b', 'c', 'd', 'owner', 'ceo']) expect(holdsSeveralSeats('team', orgs, id)).toBe(false);
    expect(holdsSeveralSeats(undefined, orgs, 'a')).toBe(false);
    expect(holdsSeveralSeats('없는 조직', orgs, 'a')).toBe(false);
  });
});

describe('이어진 내 단계는 한 번에 처리된다', () => {
  it('팀장 겸 본부장 — 신규·완료는 1차·2차를 함께, 포기는 본부장 단계가 없어 1차만', () => {
    const orgs = orgsOf({ team: 'a', hq: 'a', div: 'x' });
    const created = combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'MEMBER', lead('a'));
    expect([created.steps, created.label, created.status]).toEqual(['1차·2차', '1차·2차 승인', 'LEAD_APPROVED']);
    expect(marks(created.update)).toEqual({ status: 'LEAD_APPROVED', leadApprovedBy: 'a', hqApprovedBy: 'a' });
    expect([created.next.stage.userId, created.next.step]).toEqual(['x', '최종']);

    const done = combineMyApproval(goalOf('COMPLETED'), orgs, 'MEMBER', lead('a'));
    expect(done.label).toBe('완료 1차·2차 확인');
    expect(marks(done.update)).toEqual({ completionLeadApprovedBy: 'a', completionHqApprovedBy: 'a' });

    const dropped = combineMyApproval(goalOf('PENDING_ABANDON'), orgs, 'MEMBER', lead('a'));
    expect(dropped.label).toBe('포기 1차 승인');
    expect(marks(dropped.update)).toEqual({ abandonLeadApprovedBy: 'a' });
    expect(dropped.next.stage.role).toBe('EXEC');
  });

  it('본부장 겸 부문장 — 팀장이 1차 승인한 뒤 2차·최종을 함께', () => {
    const orgs = orgsOf({ team: 'x', hq: 'a', div: 'a' });
    expect(combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'MEMBER', exec('a'))).toBeNull();   // 아직 팀장 차례
    const plan = combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'x' }), orgs, 'MEMBER', exec('a'));
    expect(plan.label).toBe('2차·최종 승인');
    expect(marks(plan.update)).toEqual({ status: 'APPROVED', hqApprovedBy: 'a', approvedBy: 'a' });
    expect(plan.next).toBeNull();
  });

  it('부문장 겸 상위임원 — 부문·최종을 함께. 포기 확정에는 다른 화면이 확정 판별에 쓰는 approvedBy 도 남는다', () => {
    const orgs = orgsOf({ team: 'x', div: 'a', top: 'a' });
    const plan = combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'x' }), orgs, 'MEMBER', exec('a'));
    expect(plan.label).toBe('부문·최종 승인');
    expect(marks(plan.update)).toEqual({ status: 'APPROVED', approvedBy: 'a', topApprovedBy: 'a' });

    const dropped = combineMyApproval(goalOf('PENDING_ABANDON', { abandonLeadApprovedBy: 'x' }), orgs, 'MEMBER', exec('a'));
    expect(dropped.label).toBe('포기 부문·최종 승인');
    expect(marks(dropped.update)).toEqual({
      status: 'ABANDONED', abandonExecApprovedBy: 'a', abandonTopApprovedBy: 'a', approvedBy: 'a', topApprovedBy: 'a',
    });
  });

  it('팀장이 비어 있는 팀의 본부장 — 1차(대행)·2차를 함께', () => {
    const orgs = orgsOf({ team: null, hq: 'a', div: 'x' });
    const plan = combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'MEMBER', lead('a'));
    expect(plan.label).toBe('1차·2차 승인');
    expect(plan.stages[0].proxyUserId).toBe('a');
    expect(marks(plan.update)).toEqual({ status: 'LEAD_APPROVED', leadApprovedBy: 'a', hqApprovedBy: 'a' });
  });

  it('사이에 다른 사람의 단계가 있으면 거기서 멈추고, 그 뒤에 다시 내 차례가 된다', () => {
    const orgs = orgsOf({ team: 'a', hq: 'b', div: 'a' });
    const first = combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'MEMBER', exec('a'));
    expect(roles(first)).toEqual(['TEAM_LEAD']);
    expect(first.next.stage.userId).toBe('b');
    expect(combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'a' }), orgs, 'MEMBER', exec('a'))).toBeNull();
    const second = combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'a', hqApprovedBy: 'b' }), orgs, 'MEMBER', exec('a'));
    expect(roles(second)).toEqual(['EXEC']);
    expect(second.status).toBe('APPROVED');
  });

  it('팀장 본인 목표는 본부장 단계가 1차다', () => {
    const orgs = orgsOf({ team: 'owner', hq: 'a', div: 'a' });
    const plan = combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'TEAM_LEAD', exec('a'));
    expect(plan.label).toBe('1차·최종 승인');
    expect(marks(plan.update)).toEqual({ status: 'APPROVED', hqApprovedBy: 'a', approvedBy: 'a' });
  });

  it('상태가 그대로인 단계는 상태를 저장하지 않는다(결재 기록만)', () => {
    const orgs = orgsOf({ team: 'a', hq: 'b', div: 'a', top: 'c' });
    const plan = combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'a', hqApprovedBy: 'b' }), orgs, 'MEMBER', exec('a'));
    expect(marks(plan.update)).toEqual({ approvedBy: 'a' });
    expect([plan.status, plan.next.step]).toEqual(['LEAD_APPROVED', '최종']);
  });
});

describe('함께 처리하지 않는 경우', () => {
  it('자리를 하나만 맡은 사람은 종전 처리를 따른다(null)', () => {
    const orgs = orgsOf({ team: 'a', hq: 'b', div: 'c', top: 'd' });
    for (const [id, status, done] of [
      ['a', 'PENDING_APPROVAL', {}], ['b', 'LEAD_APPROVED', {}], ['c', 'LEAD_APPROVED', { hqApprovedBy: 'b' }],
      ['d', 'LEAD_APPROVED', { hqApprovedBy: 'b', approvedBy: 'c' }],
    ]) expect(combineMyApproval(goalOf(status, done), orgs, 'MEMBER', exec(id))).toBeNull();
  });

  it('차순위 임원 자격으로 승인할 수 있는 부문 단계까지 끝내 버리지 않는다', () => {
    // a 는 팀장이자 본부장이고 부문 소속 임원(부부문장)이다. 부문장은 x.
    const orgs = orgsOf({ team: 'a', hq: 'a', div: 'x' });
    const viceExec = { id: 'a', role: 'EXECUTIVE', organizationId: 'div' };
    const plan = combineMyApproval(goalOf('PENDING_APPROVAL'), orgs, 'MEMBER', viceExec);
    expect(roles(plan)).toEqual(['TEAM_LEAD', 'HQ_HEAD']);
    expect(plan.next.stage.userId).toBe('x');
  });

  it('본인 목표 · 내 차례가 아닌 목표 · 결재가 끝난 목표에는 없다', () => {
    const orgs = orgsOf({ team: 'a', hq: 'a', div: 'x' });
    expect(combineMyApproval(goalOf('PENDING_APPROVAL', { userId: 'a' }), orgs, 'MEMBER', lead('a'))).toBeNull();
    expect(combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'a', hqApprovedBy: 'a' }), orgs, 'MEMBER', lead('a'))).toBeNull();
    for (const status of ['DRAFT', 'REJECTED', 'APPROVED', 'IN_PROGRESS', 'ABANDONED']) {
      expect(combineMyApproval(goalOf(status), orgs, 'MEMBER', lead('a'))).toBeNull();
    }
  });

  it('최고관리자 역할은 임원 단계를 결재하지 않는다(상세 화면의 종전 기준)', () => {
    const orgs = orgsOf({ team: 'x', hq: 'a', div: 'a' });
    const plan = combineMyApproval(goalOf('LEAD_APPROVED', { leadApprovedBy: 'x' }), orgs, 'MEMBER', { id: 'a', role: 'CEO' });
    expect(roles(plan)).toEqual(['HQ_HEAD']);
  });
});

// ── 네 자리를 누가 맡든 결재가 끝까지 간다 ───────────────────────────────
const BY = {
  PENDING_APPROVAL: { TEAM_LEAD: ['leadApprovedBy'], HQ_HEAD: ['hqApprovedBy'], EXEC: ['approvedBy'], TOP_EXEC: ['topApprovedBy'] },
  COMPLETED: { TEAM_LEAD: ['completionLeadApprovedBy'], HQ_HEAD: ['completionHqApprovedBy'], EXEC: ['completionExecApprovedBy'], TOP_EXEC: ['completionTopApprovedBy'] },
  PENDING_ABANDON: { TEAM_LEAD: ['abandonLeadApprovedBy'], EXEC: ['abandonExecApprovedBy'], TOP_EXEC: ['abandonTopApprovedBy', 'approvedBy', 'topApprovedBy'] },
};
const END = { PENDING_APPROVAL: 'APPROVED', COMPLETED: 'COMPLETED', PENDING_ABANDON: 'ABANDONED' };
/** 단계마다 따로 승인했을 때 그 단계가 남기는 칸 — 상위임원이 없으면 부문 임원의 포기 승인이 곧 확정이라 approvedBy 로 남는다 */
const fieldsOf = (start, role, hasTop) => (start === 'PENDING_ABANDON' && role === 'EXEC' && !hasTop ? ['approvedBy'] : BY[start][role]);
/** 자리를 하나만 맡은 승인자의 승인(상세 화면의 종전 처리) */
function approveOne(goal, start, stage, chain, by) {
  const hasTop = chain.some(s => s.role === 'TOP_EXEC');
  const isLast = stage === chain[chain.length - 1];
  const status = start === 'COMPLETED' ? 'COMPLETED' : isLast ? END[start] : start === 'PENDING_ABANDON' ? start : 'LEAD_APPROVED';
  return { ...goal, status, ...Object.fromEntries(fieldsOf(start, stage.role, hasTop).map(f => [f, by])) };
}

describe('자리를 누가 맡든 결재가 멈추지 않는다', () => {
  // 자리마다 세 사람 가운데 누구든 — 팀장은 비어 있을 수 있고, 본부·상위 부문은 없을 수 있다
  const shapes = [];
  for (const team of ['a', 'b', 'c', null])
    for (const hq of ['a', 'b', 'c', undefined])
      for (const div of ['a', 'b', 'c'])
        for (const top of ['a', 'b', 'c', undefined])
          if (!(team === null && hq === undefined)) shapes.push({ team, hq, div, top });   // 팀장도 본부장도 없으면 1차를 맡을 사람이 없다(종전과 같다)

  it.each(['PENDING_APPROVAL', 'COMPLETED', 'PENDING_ABANDON'])('%s — 모든 구성에서 끝나고, 기록은 따로 승인한 것과 같다', start => {
    for (const shape of shapes) for (const ownerRole of ['MEMBER', 'TEAM_LEAD']) {
      const orgs = orgsOf(shape);
      const chain = buildApprovalChain(goalOf(start), orgs, ownerRole);
      const hasTop = chain.some(s => s.role === 'TOP_EXEC');
      const holder = s => s.userId ?? s.proxyUserId;
      const steps = chain.filter(s => BY[start][s.role]);                       // 포기에는 본부장 단계가 없다
      const label = `${start} ${JSON.stringify(shape)} ${ownerRole}`;

      let goal = goalOf(start);
      let clicks = 0;
      for (let idx = currentPendingStageIdx(goal, chain); idx >= 0; idx = currentPendingStageIdx(goal, chain)) {
        const me = exec(holder(chain[idx]));
        const plan = combineMyApproval(goal, orgs, ownerRole, me);
        expect(!!plan, `${label}: 자리를 둘 이상 맡은 사람은 본인 차례에 승인할 수 있다`).toBe(holdsSeveralSeats('team', orgs, me.id));
        expect(getApprovalRowState(goal, orgs, { owner: { role: ownerRole } }, me.id, me.role).state, label).toBe('NEXT');   // 승인 대기함에도 내 차례로 나온다
        goal = plan ? { ...goal, ...plan.update } : approveOne(goal, start, chain[idx], chain, me.id);
        if (plan) expect(goal.status, label).toBe(plan.status);
        if (++clicks > chain.length) throw new Error(`${label}: 끝나지 않음`);
      }

      const expected = Object.fromEntries(steps.flatMap(s => fieldsOf(start, s.role, hasTop).map(f => [f, holder(s)])));
      const actual = Object.fromEntries(Object.entries(goal).filter(([k]) => k.endsWith('By')));
      expect(actual, label).toEqual(expected);
      expect(goal.status, label).toBe(END[start]);
      // 승인 횟수 = 같은 사람이 이어 맡은 묶음의 수
      expect(clicks, label).toBe(steps.filter((s, i) => i === 0 || holder(s) !== holder(steps[i - 1])).length);
    }
  });
});

describe('상신할 때의 자동 승인', () => {
  const submit = (shape, over = {}) => computeSubmitterAutoApproval({
    newOwnerOrgId: 'team', newOwnerRole: 'MEMBER', allOrgs: orgsOf(shape), submitterId: 'a', submitterRole: 'TEAM_LEAD', submitterOrgId: 'team', ...over,
  });

  it('팀장 겸 본부장이 팀원 목표를 올리면 1차·2차가 함께 승인된다', () => {
    const r = submit({ team: 'a', hq: 'a', div: 'x' });
    expect([r.status, r.stageRole, marks(r.fields)]).toEqual(['LEAD_APPROVED', 'HQ_HEAD', { leadApprovedBy: 'a', hqApprovedBy: 'a' }]);
  });

  it('본인 목표의 수행자를 팀원으로 바꾸는 요청이 멈추지 않는다 — 다음 차례는 임원이다', () => {
    const orgs = orgsOf({ team: 'a', hq: 'a', div: 'x' });
    // 최종 승인 전까지 수행자는 본인 그대로다. 본부장 단계가 남으면 본인 목표라 아무도 승인하지 못한다
    const goal = goalOf('LEAD_APPROVED', { userId: 'a', pendingOwnerId: 'm', ...submit({ team: 'a', hq: 'a', div: 'x' }).fields });
    const chain = buildApprovalChain(goal, orgs, 'TEAM_LEAD');
    expect(chain[currentPendingStageIdx(goal, chain)].userId).toBe('x');
  });

  it('한 자리만 맡았으면 종전대로 그 단계만', () => {
    expect(marks(submit({ team: 'a', hq: 'b', div: 'x' }).fields)).toEqual({ leadApprovedBy: 'a' });
    expect(marks(submit({ team: 'b', hq: 'a', div: 'x' }).fields)).toEqual({ hqApprovedBy: 'a' });
    expect(marks(submit({ team: null, hq: 'a', div: 'x' }, { submitterOrgId: 'hq' }).fields)).toEqual({ hqApprovedBy: 'a' });   // 1차 대행
  });

  it('임원 단계까지 자동으로 끝내지 않는다 — 수행자 변경은 임원의 최종 승인 때 확정된다', () => {
    for (const shape of [{ team: 'a', div: 'a' }, { team: 'a', hq: 'a', div: 'a' }, { team: 'a', hq: 'a', div: 'a', top: 'a' }]) {
      const r = submit(shape, { submitterRole: 'EXECUTIVE' });
      expect([r.status, r.fields.approvedBy, r.fields.topApprovedBy]).toEqual(['LEAD_APPROVED', undefined, undefined]);
    }
  });

  it('본인 목표를 올리는 경로는 종전과 같다 — 팀장 단계 기록은 쓰지 않는다', () => {
    const direct = ownerRole => computeDirectSubmitApproval({
      goal: { organizationId: 'team' }, ownerRole, allOrgs: orgsOf({ team: 'a', hq: 'a', div: 'x' }),
      submitterId: 'a', submitterRole: 'TEAM_LEAD', submitterOrgId: 'team',
    });
    expect(marks(direct('TEAM_LEAD').fields)).toEqual({ hqApprovedBy: 'a' });
    expect(direct(undefined)).toEqual({ status: 'PENDING_APPROVAL', fields: {}, stageRole: null });
  });
});

describe('승인 대기함의 제목·안내', () => {
  const guideFor = shape => severalSeatsGuide('team', orgsOf(shape), exec('a'));

  it('이어진 단계 — 한 번에 처리된다고 알리고 다음 결재자를 적는다', () => {
    expect(guideFor({ team: 'a', hq: 'a', div: 'x' })).toEqual({
      steps: '1차·2차',
      guide: '1차·2차 결재를 모두 맡고 있어 한 번의 승인으로 함께 처리됩니다. 그다음 임원에게 최종 승인 요청이 갑니다.',
    });
    expect(guideFor({ team: null, hq: 'a', div: 'x', top: 'y' })).toEqual({
      steps: '1차·2차',
      guide: '1차·2차 결재를 모두 맡고 있어 한 번의 승인으로 함께 처리됩니다. 그다음 임원에게 부문 승인 요청이 갑니다.',
    });
  });
  it('앞 단계가 다른 사람이면 그 승인이 끝난 뒤라고 알린다', () => {
    expect(guideFor({ team: 'x', hq: 'a', div: 'a' })).toEqual({
      steps: '2차·최종', guide: '2차·최종 결재를 모두 맡고 있어, 팀장 1차 승인이 끝나면 한 번의 승인으로 함께 처리됩니다.',
    });
    expect(guideFor({ team: 'x', hq: 'y', div: 'a', top: 'a' })).toEqual({
      steps: '부문·최종', guide: '부문·최종 결재를 모두 맡고 있어, 본부장 2차 승인이 끝나면 한 번의 승인으로 함께 처리됩니다.',
    });
  });
  it('사이에 다른 사람의 단계가 있으면 다시 내 차례가 온다고 알린다', () => {
    expect(guideFor({ team: 'a', hq: 'b', div: 'a' })).toEqual({
      steps: '1차·최종', guide: '1차·최종 결재를 맡고 있습니다. 사이의 본부장 2차 승인이 끝나면 다시 내 차례가 됩니다.',
    });
  });
  it('한 자리만 맡은 사람, 맡은 단계가 하나뿐인 조직에는 없다(종전 문구를 쓴다)', () => {
    expect(guideFor({ team: 'a', hq: 'b', div: 'c' })).toBeNull();
    expect(severalSeatsGuide('hq', orgsOf({ team: 'x', hq: 'a', div: 'a' }), exec('a'))).toBeNull();   // 본부 직속 목표는 임원 단계뿐
  });
});

describe("상위임원이 확인하기 전에는 '완료'가 아니다", () => {
  const TOP = orgsOf({ team: 'l', hq: 'h', div: 'e', top: 't' });
  const NO_TOP = orgsOf({ team: 'l', hq: 'h', div: 'e' });
  const confirmed = { completionLeadApprovedBy: 'l', completionHqApprovedBy: 'h', completionExecApprovedBy: 'e' };
  /** 화면에 나오는 글자와 초록색(완료) 여부 */
  const badge = (goal, props = {}) => {
    const html = renderToStaticMarkup(createElement(GoalStatusBadge, { goal, ...props }));
    return [html.replace(/<[^>]+>/g, ''), html.includes('emerald')];
  };
  const shown = (goal, orgs) => badge(goal, { awaitingTop: awaitsTopCompletion(goal, orgs) });

  it('부문 임원까지 확인하고 상위임원이 남았으면 완료로 보이지 않고, 상위임원이 확인하면 완료다', () => {
    expect(shown(goalOf('COMPLETED', confirmed), TOP)).toEqual(['완료 부문 승인', false]);
    expect(shown(goalOf('COMPLETED', { ...confirmed, completionTopApprovedBy: 't' }), TOP)).toEqual(['완료', true]);
  });
  it('상위임원이 없는 조직은 종전대로 임원 확인이 곧 완료다', () => {
    expect(shown(goalOf('COMPLETED', confirmed), NO_TOP)).toEqual(['완료', true]);
    expect(shown(goalOf('COMPLETED', confirmed), orgsOf({ team: 'l', hq: 'h', div: 'e', top: null }))).toEqual(['완료', true]);   // 상위 부문의 책임자가 비어 있음
  });
  it('그 앞 단계의 표시는 종전과 같다', () => {
    for (const orgs of [TOP, NO_TOP]) {
      expect(shown(goalOf('COMPLETED'), orgs)).toEqual(['완료 요청', false]);
      expect(shown(goalOf('COMPLETED', { completionLeadApprovedBy: 'l' }), orgs)).toEqual(['완료 1차 승인', false]);
      expect(shown(goalOf('COMPLETED', { completionLeadApprovedBy: 'l', completionHqApprovedBy: 'h' }), orgs)).toEqual(['완료 2차 승인', false]);
    }
  });
  it('신규 목표도 부문 임원이 승인하고 상위임원이 남았으면 부문 승인으로 보인다', () => {
    const goal = goalOf('LEAD_APPROVED', { leadApprovedBy: 'l', hqApprovedBy: 'h' });
    expect(badge(goal)[0]).toBe('본부 2차 승인');
    expect(badge({ ...goal, approvedBy: 'e' })[0]).toBe('부문 승인');
  });
  it('완료가 아닌 목표, 부문 임원이 아직 확인하지 않은 목표는 상위임원 차례가 아니다', () => {
    for (const status of ['APPROVED', 'IN_PROGRESS', 'PENDING_ABANDON', 'ABANDONED']) {
      expect(awaitsTopCompletion(goalOf(status, confirmed), TOP)).toBe(false);
    }
    expect(awaitsTopCompletion(goalOf('COMPLETED', { completionLeadApprovedBy: 'l', completionHqApprovedBy: 'h' }), TOP)).toBe(false);
  });
});
