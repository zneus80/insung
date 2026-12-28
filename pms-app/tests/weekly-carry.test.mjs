/**
 * 주간보고 이월(지난 주 계획 → 이번 주 실적) — 연도 경계 규칙 검증
 *
 *  핵심목표는 연도 단위로 마무리한다(2026-12-28 개발자 결정):
 *  그 해의 마지막 주차 계획 중 핵심목표에 연결된 항목은 다음 해 첫 주로 넘기지 않는다.
 *  일반업무 계획은 종전대로 넘기고, 같은 연도 안에서는 전부 넘긴다.
 *
 * 에뮬레이터 없이 실행:
 *   npx vitest run tests/weekly-carry.test.mjs
 */
import { describe, it, expect } from 'vitest';
import { carryableWillDo, toCarriedItem, mergeCarriedItems, sameItemList } from '../src/lib/weekly-carry.ts';

// 화면(tasks/page.tsx)의 asGeneral 과 같은 동작 — 목표 연결·참여인원 제거
const asGeneral = (i) => { const c = { ...i }; delete c.goalId; delete c.participantIds; return c; };
const keep = (i) => i;

// 화면이 항목을 나누어 보여 주는 방식: 목표 칸은 '그 주차 연도의 목표'만, 일반업무 칸은 목표 연결 없는 항목만.
const shownOnScreen = (items, goalIdsOfThatYear) => items.filter(i => !i.goalId || goalIdsOfThatYear.includes(i.goalId));

let seq = 0;
const newId = () => `new-${++seq}`;

const PLAN = [
  { id: 'p1', title: '거래처 방문', content: '', authorId: 'u1' },                                             // 일반업무
  { id: 'p2', title: '시제품 2차 시험', content: '조건 B', goalId: 'g2026-a', participantIds: ['u1', 'u2'], authorId: 'u1' }, // 핵심목표 연결
  { id: 'p3', title: '월간 보고 준비', content: '', authorId: 'u2' },                                           // 일반업무
  { id: 'p4', title: '설비 점검표 개정', content: '', goalId: 'g2026-b', authorId: 'u2' },                       // 핵심목표 연결
];

describe('carryableWillDo — 연도 경계에서 넘길 계획 고르기', () => {
  it('같은 연도 안에서는 전부 넘긴다(목표 연결 포함)', () => {
    expect(carryableWillDo(PLAN, 2026, 2026)).toEqual(PLAN);
    expect(carryableWillDo(PLAN, 2027, 2027).map(i => i.id)).toEqual(['p1', 'p2', 'p3', 'p4']);
  });

  it('다음 해로 넘어갈 때는 핵심목표에 연결된 계획을 넘기지 않는다', () => {
    expect(carryableWillDo(PLAN, 2026, 2027).map(i => i.id)).toEqual(['p1', 'p3']);
    expect(carryableWillDo(PLAN, 2027, 2028).map(i => i.id)).toEqual(['p1', 'p3']);
  });

  it('원본 목록을 바꾸지 않는다', () => {
    const before = JSON.stringify(PLAN);
    carryableWillDo(PLAN, 2026, 2027);
    expect(JSON.stringify(PLAN)).toBe(before);
  });

  it('계획이 없거나 전부 핵심목표 연결이면 넘길 것이 없다', () => {
    expect(carryableWillDo([], 2026, 2027)).toEqual([]);
    expect(carryableWillDo(PLAN.filter(i => i.goalId), 2026, 2027)).toEqual([]);
  });

  it('goalId 가 빈 값인 항목은 일반업무로 본다', () => {
    const odd = [{ id: 'x1', title: 'a', content: '', goalId: '' }, { id: 'x2', title: 'b', content: '', goalId: undefined }];
    expect(carryableWillDo(odd, 2026, 2027).map(i => i.id)).toEqual(['x1', 'x2']);
  });
});

describe('새 주차를 처음 열 때의 이월(연도 경계)', () => {
  const firstOpenCarry = (plan, fromYear, toYear, transform) =>
    carryableWillDo(plan, fromYear, toYear).map(i => toCarriedItem(i, transform, newId));

  it('연도 전환을 마친 뒤: 일반업무 계획만 넘어오고 전부 화면에 보인다', () => {
    const carried = firstOpenCarry(PLAN, 2026, 2027, keep);
    expect(carried.map(i => i.carriedFromId)).toEqual(['p1', 'p3']);
    expect(carried.every(i => !i.goalId)).toBe(true);
    expect(shownOnScreen(carried, ['g2027-x']).length).toBe(carried.length);
  });

  it('연도 전환 전(다음 해 주차는 일반업무만): 결과가 같다 — 목표 계획을 일반업무로 바꿔 넘기지 않는다', () => {
    const carried = firstOpenCarry(PLAN, 2026, 2027, asGeneral);
    expect(carried.map(i => i.carriedFromId)).toEqual(['p1', 'p3']);
    expect(carried.map(i => i.title)).toEqual(['거래처 방문', '월간 보고 준비']);
  });

  it('종전 방식(걸러내지 않음)은 전환 뒤 목표 연결 항목이 화면에서 빠졌다 — 고친 이유', () => {
    const old = PLAN.map(i => toCarriedItem(i, keep, newId));
    expect(old.length).toBe(4);
    expect(shownOnScreen(old, ['g2027-x']).map(i => i.carriedFromId)).toEqual(['p1', 'p3']); // p2·p4 는 저장만 되고 안 보임
  });

  it('같은 연도 안의 이월은 종전과 같다(목표 연결 유지)', () => {
    const carried = firstOpenCarry(PLAN, 2026, 2026, keep);
    expect(carried.map(i => i.carriedFromId)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(carried[1].goalId).toBe('g2026-a');
    expect(carried[1].participantIds).toEqual(['u1', 'u2']);
    expect(carried[1].carriedBase).toEqual({ title: '시제품 2차 시험', content: '조건 B' });
  });
});

describe('마지막 주를 저장할 때 다음 해 첫 주와 맞추기(연도 경계)', () => {
  const sync = (plan, nextHasDone, fromYear, toYear, transform = keep) =>
    mergeCarriedItems(carryableWillDo(plan, fromYear, toYear), nextHasDone, transform, newId);

  it('다음 해 첫 주에 아직 손대지 않은 목표 연결 이월 항목은 빠지고, 일반업무 이월은 그대로 따라간다', () => {
    const next = [
      { id: 'n1', title: '거래처 방문', content: '', carriedFromId: 'p1', carriedBase: { title: '거래처 방문', content: '' }, important: true },
      { id: 'n2', title: '시제품 2차 시험', content: '조건 B', goalId: 'g2026-a', carriedFromId: 'p2', carriedBase: { title: '시제품 2차 시험', content: '조건 B' } },
      { id: 'own', title: '직접 적은 실적', content: '' },
    ];
    const out = sync(PLAN, next, 2026, 2027);
    expect(out.map(i => i.id)).toContain('n1');
    expect(out.find(i => i.id === 'n1').important).toBe(true);       // 별표·id 유지
    expect(out.some(i => i.id === 'n2')).toBe(false);                 // 손대지 않은 목표 이월 항목은 제거
    expect(out.some(i => i.goalId)).toBe(false);
    expect(out.map(i => i.id)).toContain('own');                      // 직접 입력 항목 유지
    expect(out.filter(i => i.carriedFromId === 'p3').length).toBe(1); // 새 일반업무 계획은 넘어옴
  });

  it('다음 해 첫 주에서 이미 고쳐 쓴 이월 항목은 지우지 않는다', () => {
    const next = [
      { id: 'n2', title: '시제품 2차 시험 — 완료', content: '결과 양호', goalId: 'g2026-a', carriedFromId: 'p2', carriedBase: { title: '시제품 2차 시험', content: '조건 B' } },
    ];
    const out = sync(PLAN, next, 2026, 2027);
    expect(out.find(i => i.id === 'n2')?.title).toBe('시제품 2차 시험 — 완료');
  });

  it('다음 해 첫 주 문서에 넘어갈 것이 없으면 바뀌는 것도 없다', () => {
    const next = [{ id: 'own', title: '직접 적은 실적', content: '' }];
    const out = sync(PLAN.filter(i => i.goalId), next, 2026, 2027);
    expect(sameItemList(out, next)).toBe(true);
  });

  it('같은 연도 안의 동기화는 종전과 같다(목표 연결 항목도 따라간다)', () => {
    const out = sync(PLAN, [], 2026, 2026);
    expect(out.map(i => i.carriedFromId)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(out.filter(i => i.goalId).map(i => i.goalId)).toEqual(['g2026-a', 'g2026-b']);
  });

  it('전환 전(다음 해 주차는 일반업무만) 저장도 같은 결과다', () => {
    const out = sync(PLAN, [], 2026, 2027, asGeneral);
    expect(out.map(i => i.carriedFromId)).toEqual(['p1', 'p3']);
  });
});
