/**
 * 간편평가 판정(lib/simple-eval.ts) 검증 — 대상자, 승인 단계, 다음 승인자, 가중치·계획서 검증,
 *   연말 세부 실적 내역(본인 점수)·평가 점수 검증과 평가 점수 열람 범위
 *
 *  비서실(본부, 간편평가 지정) 아래 비서팀이 있는 모양을 기본으로 한다(2026-12-28 구성안).
 *    팀원 → 팀장 → 실장 / 팀장 → 실장 / 실장 → 없음(제출하면 확정)
 *
 * 에뮬레이터 없이 실행:
 *   npx vitest run tests/simple-eval.test.mjs
 */
import { describe, it, expect } from 'vitest';
import {
  simpleEvalRoot, isSimpleEvalOrg, simpleEvalOrgIds, anySimpleEvalOrg, isSimpleEvalTarget,
  simpleEvalSteps, isSimpleEvalTop, nextSimpleEvalStep, simpleEvalStepStates,
  isSimpleEvalApproverOf, leadsSimpleEvalOrg, leadsStandardOrg, hidesStandardLeadMenus, simpleEvalLeaderLabel,
  parseSectionWeights, simpleEvalSectionWeights, sanitizeSimplePlanItems, validateSimplePlan,
  simplePlanSectionSum, canFlagSimpleEval, orgChainUp, SIMPLE_EVAL_DEFAULT_WEIGHTS, SIMPLE_PLAN_LIMITS,
  isValidSimpleScore, sanitizeSimpleReviewEntries, sanitizeSimpleScores, alignSimpleReviewEntries, alignSimpleScores,
  validateSimpleReview, validateSimpleScores, simpleSelfTotal, simpleScoreTotal, simpleReviewStepStates,
  visibleSimpleScores, canViewAllSimpleEval, SIMPLE_REVIEW_LIMITS,
} from '../src/lib/simple-eval.ts';

// 회사 ─ 경영지원부문 ─ 비서실(본부·간편평가) ─ 비서팀
//                    └ 인사팀(표준)
const ORGS = [
  { id: 'co', name: '인성', type: 'COMPANY', parentId: null, leaderId: 'ceo' },
  { id: 'div', name: '경영지원부문', type: 'DIVISION', parentId: 'co', leaderId: 'exec' },
  { id: 'sec', name: '비서실', type: 'HEADQUARTERS', parentId: 'div', leaderId: 'head', isSimpleEval: true },
  { id: 'secTeam', name: '비서팀', type: 'TEAM', parentId: 'sec', leaderId: 'lead' },
  { id: 'hr', name: '인사팀', type: 'TEAM', parentId: 'div', leaderId: 'hrLead' },
];
const head = { id: 'head', role: 'TEAM_LEAD', organizationId: 'sec', isActive: true };
const lead = { id: 'lead', role: 'TEAM_LEAD', organizationId: 'secTeam', isActive: true };
const member = { id: 'm1', role: 'MEMBER', organizationId: 'secTeam', isActive: true };
const hrMember = { id: 'h1', role: 'MEMBER', organizationId: 'hr', isActive: true };

const withOrg = (id, patch) => ORGS.map(o => (o.id === id ? { ...o, ...patch } : o));
const leaders = steps => steps.map(s => s.leaderId);

describe('간편평가 범위', () => {
  it('지정 조직과 그 아래 조직만 범위 안이다', () => {
    expect(simpleEvalRoot('secTeam', ORGS)?.id).toBe('sec');
    expect(simpleEvalRoot('sec', ORGS)?.id).toBe('sec');
    expect(isSimpleEvalOrg('hr', ORGS)).toBe(false);
    expect(isSimpleEvalOrg('div', ORGS)).toBe(false);   // 지정 조직의 위는 범위 밖
    expect([...simpleEvalOrgIds(ORGS)].sort()).toEqual(['sec', 'secTeam']);
    expect(anySimpleEvalOrg(ORGS)).toBe(true);
  });

  it('아래 조직에 또 체크가 있어도 가장 위의 지정 조직이 기준이다', () => {
    const orgs = withOrg('secTeam', { isSimpleEval: true });
    expect(simpleEvalRoot('secTeam', orgs)?.id).toBe('sec');
    expect(leaders(simpleEvalSteps(member, orgs))).toEqual(['lead', 'head']);
  });

  it('true 가 아닌 값·보관된 조직의 체크는 지정으로 보지 않는다', () => {
    expect(isSimpleEvalOrg('secTeam', withOrg('sec', { isSimpleEval: 'true' }))).toBe(false);
    expect(isSimpleEvalOrg('secTeam', withOrg('sec', { isSimpleEval: 1 }))).toBe(false);
    expect(isSimpleEvalOrg('secTeam', withOrg('sec', { archivedAt: new Date() }))).toBe(false);
    expect(anySimpleEvalOrg(withOrg('sec', { isSimpleEval: false }))).toBe(false);
  });

  it('없는 조직·빈 값·순환 참조에도 멈춘다', () => {
    expect(simpleEvalRoot(undefined, ORGS)).toBeNull();
    expect(simpleEvalRoot('nope', ORGS)).toBeNull();
    const loop = [
      { id: 'a', name: 'A팀', type: 'TEAM', parentId: 'b', leaderId: 'x' },
      { id: 'b', name: 'B본부', type: 'HEADQUARTERS', parentId: 'a', leaderId: 'y', isSimpleEval: true },
    ];
    expect(orgChainUp('a', loop).map(o => o.id)).toEqual(['a', 'b']);
    expect(simpleEvalRoot('a', loop)?.id).toBe('b');
  });

  it('본부·팀에만 지정할 수 있다', () => {
    expect(canFlagSimpleEval('HEADQUARTERS')).toBe(true);
    expect(canFlagSimpleEval('TEAM')).toBe(true);
    expect(canFlagSimpleEval('DIVISION')).toBe(false);
    expect(canFlagSimpleEval('COMPANY')).toBe(false);
  });
});

describe('대상자', () => {
  it('범위 안의 재직 팀원·팀장만 대상이다', () => {
    expect(isSimpleEvalTarget(member, ORGS)).toBe(true);
    expect(isSimpleEvalTarget(lead, ORGS)).toBe(true);
    expect(isSimpleEvalTarget(head, ORGS)).toBe(true);
    expect(isSimpleEvalTarget(hrMember, ORGS)).toBe(false);
  });

  it('임원·최고관리자, 비활성 계정, 소속 없는 사람은 대상이 아니다', () => {
    expect(isSimpleEvalTarget({ ...member, role: 'EXECUTIVE' }, ORGS)).toBe(false);
    expect(isSimpleEvalTarget({ ...member, role: 'CEO' }, ORGS)).toBe(false);
    expect(isSimpleEvalTarget({ ...member, isActive: false }, ORGS)).toBe(false);
    expect(isSimpleEvalTarget({ ...member, organizationId: undefined }, ORGS)).toBe(false);
    expect(isSimpleEvalTarget(null, ORGS)).toBe(false);
  });
});

describe('승인 단계', () => {
  it('팀원은 팀장 → 실장, 팀장은 실장, 실장은 없음', () => {
    const s = simpleEvalSteps(member, ORGS);
    expect(leaders(s)).toEqual(['lead', 'head']);
    expect(s.map(x => x.label)).toEqual(['팀장', '실장']);
    expect(s.map(x => x.orgId)).toEqual(['secTeam', 'sec']);
    expect(leaders(simpleEvalSteps(lead, ORGS))).toEqual(['head']);
    expect(simpleEvalSteps(head, ORGS)).toEqual([]);
  });

  it('실장만 위에 승인자가 없는 사람이다', () => {
    expect(isSimpleEvalTop(head, ORGS)).toBe(true);
    expect(isSimpleEvalTop(lead, ORGS)).toBe(false);
    expect(isSimpleEvalTop(member, ORGS)).toBe(false);
    expect(isSimpleEvalTop(hrMember, ORGS)).toBe(false);
  });

  it('지정 조직 위의 임원은 단계에 들어가지 않는다', () => {
    expect(leaders(simpleEvalSteps(member, ORGS))).not.toContain('exec');
    expect(isSimpleEvalApproverOf('exec', member, ORGS)).toBe(false);
    expect(leadsSimpleEvalOrg('exec', ORGS)).toBe(false);
  });

  it('범위 밖 사람은 단계가 없다', () => {
    expect(simpleEvalSteps(hrMember, ORGS)).toEqual([]);
    expect(simpleEvalSteps(null, ORGS)).toEqual([]);
  });

  it('실장이 팀장을 겸하면 팀원은 실장 한 단계다', () => {
    const orgs = withOrg('secTeam', { leaderId: 'head' });
    const s = simpleEvalSteps(member, orgs);
    expect(leaders(s)).toEqual(['head']);
    expect(s[0].orgId).toBe('sec');
    expect(s[0].label).toBe('실장');
  });

  it('실장의 소속이 아래 팀이어도 팀장에게 승인받지 않는다', () => {
    const headInTeam = { ...head, organizationId: 'secTeam' };
    expect(simpleEvalSteps(headInTeam, ORGS)).toEqual([]);
    expect(isSimpleEvalTop(headInTeam, ORGS)).toBe(true);
  });

  it('팀장 자리가 비면 팀원은 실장 한 단계다', () => {
    const orgs = withOrg('secTeam', { leaderId: null });
    expect(leaders(simpleEvalSteps(member, orgs))).toEqual(['head']);
  });

  it('실장 자리가 비면 팀원은 팀장 한 단계, 팀장은 승인자가 없지만 실장은 아니다', () => {
    const orgs = withOrg('sec', { leaderId: null });
    expect(leaders(simpleEvalSteps(member, orgs))).toEqual(['lead']);
    expect(simpleEvalSteps(lead, orgs)).toEqual([]);
    expect(isSimpleEvalTop(lead, orgs)).toBe(false);
  });

  it('팀에 직접 지정하면 팀원은 그 팀장 한 단계, 팀장은 제출로 끝난다', () => {
    const orgs = withOrg('secTeam', { isSimpleEval: true }).map(o => (o.id === 'sec' ? { ...o, isSimpleEval: false } : o));
    expect(leaders(simpleEvalSteps(member, orgs))).toEqual(['lead']);
    expect(simpleEvalSteps(lead, orgs)).toEqual([]);
    expect(isSimpleEvalTop(lead, orgs)).toBe(true);
    expect(isSimpleEvalTarget(head, orgs)).toBe(false);   // 위 조직(비서실)은 범위 밖
  });

  it('승인 단계에 든 책임자만 그 사람의 승인자다', () => {
    expect(isSimpleEvalApproverOf('lead', member, ORGS)).toBe(true);
    expect(isSimpleEvalApproverOf('head', member, ORGS)).toBe(true);
    expect(isSimpleEvalApproverOf('head', lead, ORGS)).toBe(true);
    expect(isSimpleEvalApproverOf('lead', lead, ORGS)).toBe(false);
    expect(isSimpleEvalApproverOf('lead', head, ORGS)).toBe(false);
    expect(isSimpleEvalApproverOf('hrLead', member, ORGS)).toBe(false);
    expect(isSimpleEvalApproverOf('', member, ORGS)).toBe(false);
  });

  it('범위 안 조직의 책임자에게만 승인·조회 메뉴가 뜬다', () => {
    expect(leadsSimpleEvalOrg('head', ORGS)).toBe(true);
    expect(leadsSimpleEvalOrg('lead', ORGS)).toBe(true);
    expect(leadsSimpleEvalOrg('hrLead', ORGS)).toBe(false);
    expect(leadsSimpleEvalOrg('m1', ORGS)).toBe(false);
    expect(leadsSimpleEvalOrg(null, ORGS)).toBe(false);
  });

  it('책임자 호칭은 조직 이름 끝말로 정한다', () => {
    expect(simpleEvalLeaderLabel({ name: '비서팀', type: 'TEAM' })).toBe('팀장');
    expect(simpleEvalLeaderLabel({ name: '비서실', type: 'HEADQUARTERS' })).toBe('실장');
    expect(simpleEvalLeaderLabel({ name: '비서실(서울)', type: 'HEADQUARTERS' })).toBe('실장');
    expect(simpleEvalLeaderLabel({ name: '드럼연구센터', type: 'HEADQUARTERS' })).toBe('센터장');
    expect(simpleEvalLeaderLabel({ name: '영업본부', type: 'HEADQUARTERS' })).toBe('본부장');
    expect(simpleEvalLeaderLabel({ name: '기획', type: 'HEADQUARTERS' })).toBe('본부장');
    expect(simpleEvalLeaderLabel({ name: '기획', type: 'TEAM' })).toBe('팀장');
    expect(simpleEvalLeaderLabel({})).toBe('책임자');
  });
});

describe('표준 메뉴 정리', () => {
  // 대상자에게서 표준 평가 메뉴를 감춘다 — 본인용(자기평가 등)은 대상자면, 책임자용(승인 대기함·인사평가·평가등급확정)은
  // 표준 조직을 맡고 있지 않을 때만 (2026-12-29)
  it('범위 밖 조직의 책임자인지 가린다', () => {
    expect(leadsStandardOrg('hrLead', ORGS)).toBe(true);
    expect(leadsStandardOrg('exec', ORGS)).toBe(true);
    expect(leadsStandardOrg('head', ORGS)).toBe(false);
    expect(leadsStandardOrg('lead', ORGS)).toBe(false);
    expect(leadsStandardOrg('m1', ORGS)).toBe(false);
    expect(leadsStandardOrg(null, ORGS)).toBe(false);
    expect(leadsStandardOrg('', ORGS)).toBe(false);
  });

  it('보관 처리된 조직의 책임자는 세지 않는다', () => {
    expect(leadsStandardOrg('hrLead', withOrg('hr', { archivedAt: new Date() }))).toBe(false);
  });

  it('간편평가 조직만 맡은 대상자에게는 책임자용 표준 메뉴를 감춘다', () => {
    expect(hidesStandardLeadMenus(head, ORGS)).toBe(true);
    expect(hidesStandardLeadMenus(lead, ORGS)).toBe(true);
    // 책임자가 아닌 팀장 직책·팀원도 대상자면 감춘다(맡은 표준 조직이 없다)
    expect(hidesStandardLeadMenus({ ...lead, id: 'lead2' }, ORGS)).toBe(true);
    expect(hidesStandardLeadMenus(member, ORGS)).toBe(true);
  });

  it('표준 조직도 함께 맡은 겸직자에게는 그대로 둔다', () => {
    const both = withOrg('hr', { leaderId: 'head' });
    expect(hidesStandardLeadMenus(head, both)).toBe(false);
    // 간편평가 팀의 팀장이 표준 팀도 맡은 경우
    expect(hidesStandardLeadMenus(lead, withOrg('hr', { leaderId: 'lead' }))).toBe(false);
  });

  it('대상자가 아니면 감추지 않는다', () => {
    expect(hidesStandardLeadMenus(hrMember, ORGS)).toBe(false);
    expect(hidesStandardLeadMenus({ id: 'hrLead', role: 'TEAM_LEAD', organizationId: 'hr', isActive: true }, ORGS)).toBe(false);
    // 간편평가 조직에 소속된 임원은 대상자가 아니다
    expect(hidesStandardLeadMenus({ id: 'ex2', role: 'EXECUTIVE', organizationId: 'sec', isActive: true }, ORGS)).toBe(false);
    // 간편평가 조직의 책임자인 임원(대상자 아님)도 그대로
    expect(hidesStandardLeadMenus({ id: 'exec', role: 'EXECUTIVE', organizationId: 'div', isActive: true }, withOrg('sec', { leaderId: 'exec' }))).toBe(false);
    expect(hidesStandardLeadMenus({ ...head, isActive: false }, ORGS)).toBe(false);
    expect(hidesStandardLeadMenus(null, ORGS)).toBe(false);
    expect(hidesStandardLeadMenus(undefined, ORGS)).toBe(false);
  });

  it('지정을 해제하면 감추지 않는다', () => {
    const off = withOrg('sec', { isSimpleEval: false });
    expect(hidesStandardLeadMenus(head, off)).toBe(false);
    expect(hidesStandardLeadMenus(lead, off)).toBe(false);
    expect(leadsStandardOrg('head', off)).toBe(true);
  });
});

describe('다음 승인자', () => {
  const steps = simpleEvalSteps(member, ORGS);

  it('아래부터 차례대로 넘어가고, 끝나면 없다', () => {
    expect(nextSimpleEvalStep(steps, [])?.leaderId).toBe('lead');
    expect(nextSimpleEvalStep(steps, ['secTeam'])?.leaderId).toBe('head');
    expect(nextSimpleEvalStep(steps, ['secTeam', 'sec'])).toBeNull();
    expect(nextSimpleEvalStep([], [])).toBeNull();
  });

  it('위 단계가 승인했으면 아래 단계는 지나간 것으로 본다', () => {
    expect(nextSimpleEvalStep(steps, ['sec'])).toBeNull();
  });

  it('팀장이 승인한 뒤 팀장이 바뀌어도 실장 차례 그대로다', () => {
    const changed = simpleEvalSteps(member, withOrg('secTeam', { leaderId: 'newLead' }));
    expect(nextSimpleEvalStep(changed, ['secTeam'])?.leaderId).toBe('head');
  });

  it('실장이 바뀌면 새 실장 차례가 된다', () => {
    const changed = simpleEvalSteps(member, withOrg('sec', { leaderId: 'newHead' }));
    expect(nextSimpleEvalStep(changed, ['secTeam'])?.leaderId).toBe('newHead');
  });

  it('지금 단계에 없는 조직의 승인 기록은 세지 않는다', () => {
    expect(nextSimpleEvalStep(steps, ['somewhereElse'])?.leaderId).toBe('lead');
  });

  it('단계 표시 — 끝남 / 지금 차례 / 아직', () => {
    expect(simpleEvalStepStates('DRAFT', steps, [])).toEqual(['todo', 'todo']);
    expect(simpleEvalStepStates('REJECTED', steps, [])).toEqual(['todo', 'todo']);
    expect(simpleEvalStepStates('PENDING', steps, [])).toEqual(['current', 'todo']);
    expect(simpleEvalStepStates('PENDING', steps, ['secTeam'])).toEqual(['done', 'current']);
    expect(simpleEvalStepStates('APPROVED', steps, ['secTeam', 'sec'])).toEqual(['done', 'done']);
    expect(simpleEvalStepStates(null, steps, [])).toEqual(['todo', 'todo']);
    expect(simpleEvalStepStates('APPROVED', [], [])).toEqual([]);
  });
});

describe('구분별 가중치', () => {
  it('기본값은 양식대로 20 / 80', () => {
    expect(SIMPLE_EVAL_DEFAULT_WEIGHTS).toEqual({ task: 20, general: 80 });
    expect(simpleEvalSectionWeights(ORGS[2])).toEqual({ task: 20, general: 80 });
    expect(simpleEvalSectionWeights(null)).toEqual({ task: 20, general: 80 });
  });

  it('지정 조직에서 바꾼 값을 쓴다', () => {
    expect(simpleEvalSectionWeights({ id: 'sec', simpleEvalWeights: { task: 30, general: 70 } })).toEqual({ task: 30, general: 70 });
    expect(simpleEvalSectionWeights({ id: 'sec', simpleEvalWeights: { task: 0, general: 100 } })).toEqual({ task: 0, general: 100 });
  });

  it('합이 100이 아니거나 정수가 아니면 기본값으로 돌아간다', () => {
    for (const bad of [{ task: 30, general: 60 }, { task: 20.5, general: 79.5 }, { task: -10, general: 110 },
      { task: '20', general: 80 }, { task: 20 }, null, 'x', [20, 80]]) {
      expect(parseSectionWeights(bad)).toBeNull();
      expect(simpleEvalSectionWeights({ id: 'sec', simpleEvalWeights: bad })).toEqual({ task: 20, general: 80 });
    }
  });

  it('기본값 객체는 호출마다 새로 만든다(바깥에서 고쳐도 기본값이 안 바뀐다)', () => {
    const w = simpleEvalSectionWeights(null);
    w.task = 99;
    expect(simpleEvalSectionWeights(null)).toEqual({ task: 20, general: 80 });
  });
});

describe('계획서 항목', () => {
  const W = { task: 20, general: 80 };
  const item = (id, section, weight, extra = {}) => ({ id, section, title: `항목 ${id}`, weight, detail: '달성목표', schedule: '연중', ...extra });
  const GOOD = [item('a', 'TASK', 20), item('b', 'GENERAL', 50), item('c', 'GENERAL', 30)];

  it('올바른 계획서는 고칠 점이 없다', () => {
    expect(validateSimplePlan(GOOD, W)).toEqual([]);
    expect(simplePlanSectionSum(GOOD, 'GENERAL')).toBe(80);
  });

  it('구분별 합이 맞지 않으면 알려 준다', () => {
    const errs = validateSimplePlan([item('a', 'TASK', 10), item('b', 'GENERAL', 80)], W);
    expect(errs).toHaveLength(1);
    expect(errs[0]).toContain('과제평가 가중치 합이 20%');
    expect(errs[0]).toContain('지금 10%');
  });

  it('합계가 100이어도 구분별 합이 다르면 통과하지 못한다', () => {
    const errs = validateSimplePlan([item('a', 'TASK', 30), item('b', 'GENERAL', 70)], W);
    expect(errs).toHaveLength(2);
  });

  it('항목이 없는 구분, 빈 이름·달성목표, 0 가중치를 알려 준다', () => {
    expect(validateSimplePlan([item('b', 'GENERAL', 80)], W).join(' ')).toContain('과제평가 항목을 1개 이상');
    expect(validateSimplePlan([item('a', 'TASK', 20, { title: ' ' }), item('b', 'GENERAL', 80)], W).join(' ')).toContain('목표(평가)항목이 비어');
    expect(validateSimplePlan([item('a', 'TASK', 20, { detail: '' }), item('b', 'GENERAL', 80)], W).join(' ')).toContain('달성목표 세부내용이 비어');
    expect(validateSimplePlan([item('a', 'TASK', 20), item('b', 'GENERAL', 80), item('c', 'GENERAL', 0)], W).join(' ')).toContain('1~100 사이 정수');
  });

  it('추진 일정은 비워도 된다', () => {
    expect(validateSimplePlan([item('a', 'TASK', 20, { schedule: '' }), item('b', 'GENERAL', 80)], W)).toEqual([]);
  });

  it('가중치가 0%인 구분에는 항목을 둘 수 없고, 없어도 된다', () => {
    const w = { task: 0, general: 100 };
    expect(validateSimplePlan([item('b', 'GENERAL', 100)], w)).toEqual([]);
    expect(validateSimplePlan([item('a', 'TASK', 0), item('b', 'GENERAL', 100)], w).join(' ')).toContain('가중치가 0%');
  });

  it('받은 항목을 다듬는다 — 앞뒤 공백 제거, 과제평가가 앞', () => {
    const out = sanitizeSimplePlanItems([
      item('g1', 'GENERAL', 80, { title: '  일정 지원  ' }),
      item('t1', 'TASK', 20, { extra: '버려지는 값' }),
    ]);
    expect(out.map(i => i.id)).toEqual(['t1', 'g1']);
    expect(out[1].title).toBe('일정 지원');
    expect(Object.keys(out[0]).sort()).toEqual(['detail', 'id', 'schedule', 'section', 'title', 'weight']);
  });

  it('임시저장은 내용이 비어 있어도 받는다', () => {
    expect(sanitizeSimplePlanItems([{ id: 'x', section: 'TASK', title: '', weight: 0, detail: '', schedule: '' }])).toHaveLength(1);
    expect(sanitizeSimplePlanItems([])).toEqual([]);
  });

  it('모양이 틀린 항목은 통째로 거절한다', () => {
    const base = item('a', 'TASK', 20);
    const bads = [
      null, 'x', {}, [null], [[base]],
      [{ ...base, id: '' }], [{ ...base, id: 'a b' }], [{ ...base, id: 123 }],
      [base, { ...base }],                                  // id 중복
      [{ ...base, section: 'OTHER' }],
      [{ ...base, weight: '20' }], [{ ...base, weight: 20.5 }], [{ ...base, weight: -1 }], [{ ...base, weight: 101 }],
      [{ ...base, weight: Number.NaN }],
      [{ ...base, title: 5 }], [{ ...base, detail: null }], [{ ...base, schedule: undefined }],
      [{ ...base, title: 'x'.repeat(SIMPLE_PLAN_LIMITS.title + 1) }],
      [{ ...base, detail: 'x'.repeat(SIMPLE_PLAN_LIMITS.detail + 1) }],
      [{ ...base, schedule: 'x'.repeat(SIMPLE_PLAN_LIMITS.schedule + 1) }],
    ];
    for (const bad of bads) expect(sanitizeSimplePlanItems(bad)).toBeNull();
  });

  it('구분마다 항목 수 한도를 넘으면 거절한다', () => {
    const many = n => Array.from({ length: n }, (_, i) => item(`t${i}`, 'TASK', 1));
    expect(sanitizeSimplePlanItems(many(SIMPLE_PLAN_LIMITS.itemsPerSection))).toHaveLength(SIMPLE_PLAN_LIMITS.itemsPerSection);
    expect(sanitizeSimplePlanItems(many(SIMPLE_PLAN_LIMITS.itemsPerSection + 1))).toBeNull();
  });
});

// ───────── 연말 세부 실적 내역·평가 (2026-12-29) ─────────
// 점수는 항목의 가중치가 만점이다(가중치 20% → 20점 만점). 합계가 100점 만점 총점.
const PLAN = [
  { id: 't1', section: 'TASK', title: '환경 개선', weight: 20, detail: '달성목표', schedule: '' },
  { id: 'g1', section: 'GENERAL', title: '일정 관리', weight: 50, detail: '달성목표', schedule: '' },
  { id: 'g2', section: 'GENERAL', title: '의전', weight: 30, detail: '달성목표', schedule: '' },
];
const entry = (itemId, content, selfScore) => ({ itemId, content, selfScore });

describe('점수 값', () => {
  it('0 이상 가중치 이하인 정수만 받는다', () => {
    for (const v of [0, 1, 19, 20]) expect(isValidSimpleScore(v, 20)).toBe(true);
    for (const v of [-1, 21, 19.5, '20', null, undefined, NaN, Infinity, true]) expect(isValidSimpleScore(v, 20)).toBe(false);
  });
});

describe('세부 실적 내역(본인 작성)', () => {
  it('계획서 항목 순서로 맞추고, 받지 못한 항목은 빈 줄로 채운다', () => {
    const out = sanitizeSimpleReviewEntries([entry('g2', '의전 실적  ', 28), entry('t1', '  들여쓴 실적', 18)], PLAN);
    expect(out).toEqual([
      entry('t1', '  들여쓴 실적', 18), // 줄 앞 들여쓰기는 살리고 끝의 빈칸만 지운다
      entry('g1', '', null),
      entry('g2', '의전 실적', 28),
    ]);
  });

  it('임시저장은 내용·점수가 비어 있어도 받는다', () => {
    expect(sanitizeSimpleReviewEntries([], PLAN)).toEqual(PLAN.map(i => entry(i.id, '', null)));
    expect(sanitizeSimpleReviewEntries([{ itemId: 't1', content: '   ' }], PLAN)[0]).toEqual(entry('t1', '', null));
  });

  it('모양이 틀리면 통째로 거절한다 — 계획서에 없는 항목, 중복, 범위 밖 점수', () => {
    const bad = [
      null, 'x', {},
      [null], ['x'],
      [entry('zz', '없는 항목', 1)],
      [entry('t1', 'a', 1), entry('t1', 'b', 2)],
      [entry('t1', 'a', 21)],        // 가중치(20)보다 큰 점수
      [entry('t1', 'a', -1)],
      [entry('t1', 'a', 10.5)],
      [entry('t1', 'a', '10')],
      [{ itemId: 't1', content: 5, selfScore: 1 }],
      [{ itemId: 5, content: 'a', selfScore: 1 }],
      [entry('t1', 'x'.repeat(SIMPLE_REVIEW_LIMITS.content + 1), 1)],
      [...PLAN.map(i => entry(i.id, 'a', 1)), entry('t1', 'a', 1)], // 계획서 항목보다 많다
    ];
    for (const raw of bad) expect(sanitizeSimpleReviewEntries(raw, PLAN)).toBeNull();
  });

  it('제출하려면 항목마다 실적 내용과 본인 점수가 있어야 한다', () => {
    const full = [entry('t1', '실적', 18), entry('g1', '실적', 45), entry('g2', '실적', 30)];
    expect(validateSimpleReview(full, PLAN)).toEqual([]);
    const zero = [entry('t1', '실적', 0), entry('g1', '실적', 0), entry('g2', '실적', 0)];
    expect(validateSimpleReview(zero, PLAN)).toEqual([]); // 0점도 점수다
    const errors = validateSimpleReview([entry('t1', '', 18), entry('g1', '실적', null), entry('g2', '   ', null)], PLAN);
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain('실적 내용');
    expect(errors[0]).toContain("'환경 개선'");
    expect(errors[0]).toContain("'의전'");
    expect(errors[1]).toContain('본인 점수');
    expect(errors[1]).toContain("'일정 관리'");
    expect(validateSimpleReview([], [])).toHaveLength(1); // 계획서 항목이 없으면 제출할 수 없다
  });

  it('본인 점수 합계 — 빈 점수는 0 으로 센다', () => {
    expect(simpleSelfTotal([entry('t1', '', 18), entry('g1', '', null), entry('g2', '', 30)])).toBe(48);
    expect(simpleSelfTotal([])).toBe(0);
  });

  it('계획서가 바뀌면 저장된 실적을 지금 항목에 맞춘다', () => {
    const stored = [entry('t1', '과제 실적', 20), entry('old', '없어진 항목', 5), entry('g1', '일반 실적', 50)];
    const changed = [{ ...PLAN[0], weight: 10 }, PLAN[1], { ...PLAN[2], id: 'g9' }];
    expect(alignSimpleReviewEntries(stored, changed)).toEqual([
      entry('t1', '과제 실적', null), // 가중치가 줄어 범위를 벗어난 점수는 비운다
      entry('g1', '일반 실적', 50),
      entry('g9', '', null),
    ]);
    expect(alignSimpleReviewEntries(null, PLAN)).toEqual(PLAN.map(i => entry(i.id, '', null)));
    expect(alignSimpleReviewEntries([null, 'x', { itemId: 5 }], PLAN)).toEqual(PLAN.map(i => entry(i.id, '', null)));
  });
});

describe('평가 점수(팀장·실장)', () => {
  const sc = (itemId, score) => ({ itemId, score });

  it('계획서 항목 순서로 맞추고, 모양이 틀리면 거절한다', () => {
    expect(sanitizeSimpleScores([sc('g1', 40), sc('t1', 17)], PLAN)).toEqual([sc('t1', 17), sc('g1', 40), sc('g2', null)]);
    expect(sanitizeSimpleScores([], PLAN)).toEqual(PLAN.map(i => sc(i.id, null)));
    for (const raw of [null, {}, [sc('zz', 1)], [sc('t1', 1), sc('t1', 2)], [sc('t1', 21)], [sc('g2', 31)], [sc('t1', -1)], [sc('t1', 1.5)], [sc('t1', '1')]]) {
      expect(sanitizeSimpleScores(raw, PLAN)).toBeNull();
    }
  });

  it('제출하려면 항목마다 점수가 있어야 한다', () => {
    expect(validateSimpleScores([sc('t1', 17), sc('g1', 40), sc('g2', 0)], PLAN)).toEqual([]);
    const errors = validateSimpleScores([sc('t1', 17), sc('g1', null)], PLAN);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("'일정 관리'");
    expect(errors[0]).toContain("'의전'");
  });

  it('합계와 계획서 변경 뒤 정렬', () => {
    expect(simpleScoreTotal([sc('t1', 17), sc('g1', 40), sc('g2', null)])).toBe(57);
    expect(alignSimpleScores([sc('t1', 20), sc('gone', 3)], [{ ...PLAN[0], weight: 10 }, PLAN[1]])).toEqual([sc('t1', null), sc('g1', null)]);
  });
});

describe('평가 단계 표시', () => {
  const steps = simpleEvalSteps(member, ORGS); // 팀장 → 실장
  it('제출 전·반려는 모두 아직, 제출 뒤에는 차례대로, 끝나면 모두 끝남', () => {
    expect(simpleReviewStepStates(null, steps, [])).toEqual(['todo', 'todo']);
    expect(simpleReviewStepStates('DRAFT', steps, [])).toEqual(['todo', 'todo']);
    expect(simpleReviewStepStates('RETURNED', steps, ['secTeam'])).toEqual(['todo', 'todo']);
    expect(simpleReviewStepStates('SUBMITTED', steps, [])).toEqual(['current', 'todo']);
    expect(simpleReviewStepStates('SUBMITTED', steps, ['secTeam'])).toEqual(['done', 'current']);
    expect(simpleReviewStepStates('DONE', steps, ['secTeam', 'sec'])).toEqual(['done', 'done']);
  });
});

describe('전체 열람 자격 — HR 마스터·HR 관리자·최고관리자 (2026-12-29)', () => {
  it('HR 마스터는 전체 열람자다', () => {
    expect(canViewAllSimpleEval({ role: 'MEMBER', isHrAdmin: true, isHrMaster: true })).toBe(true);
    expect(canViewAllSimpleEval({ role: 'TEAM_LEAD', isHrMaster: true })).toBe(true);
  });

  it('HR 관리자(마스터 아님)도 전체 열람자다 — 옛 역할 값 HR_ADMIN 포함', () => {
    expect(canViewAllSimpleEval({ role: 'MEMBER', isHrAdmin: true })).toBe(true);
    expect(canViewAllSimpleEval({ role: 'TEAM_LEAD', isHrAdmin: true, isHrMaster: false })).toBe(true);
    expect(canViewAllSimpleEval({ role: 'HR_ADMIN' })).toBe(true);
  });

  it('최고관리자와 조회 권한 계정(역할이 최고관리자)도 전체 열람자다', () => {
    expect(canViewAllSimpleEval({ role: 'CEO' })).toBe(true);
    expect(canViewAllSimpleEval({ role: 'CEO', isCeoViewer: true })).toBe(true);
  });

  it('임원·팀장·팀원은 전체 열람자가 아니다 — 조회 권한 표시만 있고 역할이 최고관리자가 아니면 아니다', () => {
    expect(canViewAllSimpleEval({ role: 'EXECUTIVE' })).toBe(false);
    expect(canViewAllSimpleEval({ role: 'TEAM_LEAD' })).toBe(false);
    expect(canViewAllSimpleEval({ role: 'MEMBER' })).toBe(false);
    expect(canViewAllSimpleEval({ role: 'MEMBER', isCeoViewer: true })).toBe(false);
  });

  it('표시는 정확히 true 일 때만 인정한다', () => {
    for (const v of [false, undefined, null, 'true', 1, {}]) {
      expect(canViewAllSimpleEval({ role: 'MEMBER', isHrMaster: v })).toBe(false);
      expect(canViewAllSimpleEval({ role: 'MEMBER', isHrAdmin: v })).toBe(false);
    }
  });

  it('사용자 정보가 없으면 아니다', () => {
    expect(canViewAllSimpleEval(null)).toBe(false);
    expect(canViewAllSimpleEval(undefined)).toBe(false);
    expect(canViewAllSimpleEval({})).toBe(false);
  });
});

describe('평가 점수 열람 범위', () => {
  const steps = simpleEvalSteps(member, ORGS); // 팀장(secTeam) → 실장(sec)
  const scores = [
    { orgId: 'secTeam', by: 'lead', total: 82 },
    { orgId: 'sec', by: 'head', total: 86 },
  ];
  const see = (uid, extra = {}) =>
    visibleSimpleScores(scores, { uid, isOwner: false, allAccess: false, ...extra }, steps).map(s => s.by);

  it('본인에게는 아무 점수도 보이지 않는다 — 전체 열람 권한이 있어도', () => {
    expect(see('m1', { isOwner: true })).toEqual([]);
    expect(see('m1', { isOwner: true, allAccess: true })).toEqual([]);
  });

  it('팀장은 자기 단계의 평가만 본다 — 실장의 평가는 보지 못한다', () => {
    expect(see('lead')).toEqual(['lead']);
  });

  it('실장은 전부 본다', () => {
    expect(see('head')).toEqual(['lead', 'head']);
  });

  it('전체 열람자(HR 마스터·HR 관리자·최고관리자)는 전부 본다', () => {
    expect(see('master', { allAccess: true })).toEqual(['lead', 'head']);
  });

  it('단계에 없는 사람은 아무것도 보지 못한다', () => {
    expect(see('hrLead')).toEqual([]);
    expect(see('m2')).toEqual([]);
  });

  it('팀장이 바뀌면 새 팀장은 그 단계의 평가를 보고, 실장 평가는 여전히 보지 못한다', () => {
    const changed = simpleEvalSteps(member, withOrg('secTeam', { leaderId: 'lead2' }));
    const seen = visibleSimpleScores(scores, { uid: 'lead2', isOwner: false, allAccess: false }, changed).map(s => s.by);
    expect(seen).toEqual(['lead']);
    // 물러난 팀장은 자기가 제출한 평가만 남는다(화면을 여는 권한은 서버가 따로 막는다)
    expect(visibleSimpleScores(scores, { uid: 'lead', isOwner: false, allAccess: false }, changed).map(s => s.by)).toEqual(['lead']);
  });

  it('지금 단계에 없는 조직에서 남긴 평가는 그 평가를 한 사람과 전체 열람자만 본다', () => {
    const stray = [...scores, { orgId: 'gone', by: 'x', total: 1 }];
    const seen = uid => visibleSimpleScores(stray, { uid, isOwner: false, allAccess: false }, steps).map(s => s.by);
    expect(seen('head')).toEqual(['lead', 'head']);
    expect(seen('x')).toEqual(['x']);
    expect(visibleSimpleScores(stray, { uid: 'master', isOwner: false, allAccess: true }, steps)).toHaveLength(3);
  });
});
