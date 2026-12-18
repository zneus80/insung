import type { SimpleTaskItem } from '@/types';

/**
 * 팀 주간보고 '변경분' 저장.
 *
 * 기존 구현은 항목 하나만 바꿔도 화면에 있던 실적·계획·진행률 전체를 문서에 덮어썼다.
 * → 두 사람이 약 1초 안에 같은 문서를 고치면 먼저 저장한 사람의 입력이 사라졌다.
 *
 * 이제 화면은 "무엇을 바꿨는지"만 보내고, 저장 시점에 서버의 최신 문서를 읽어 그 변경만 반영한다
 * (읽기·쓰기를 한 트랜잭션으로 묶어 중간에 다른 저장이 끼어들 수 없다).
 * 모든 변경은 같은 것을 두 번 적용해도 결과가 같다(재시도·화면 덧입히기에 안전).
 */
export type WeeklySection = 'hd' | 'wd';

export type WeeklyOp =
  /** 항목 추가 또는 통째 교체(id 기준). 없으면 끝에 추가. */
  | { kind: 'upsertItem'; section: WeeklySection; item: SimpleTaskItem }
  /** 항목 일부 필드만 변경(별표 등). 그 사이 삭제됐으면 아무 것도 하지 않음. */
  | { kind: 'patchItem'; section: WeeklySection; id: string; patch: Partial<SimpleTaskItem> }
  | { kind: 'deleteItem'; section: WeeklySection; id: string }
  /** 목표 1건의 진행률만 변경 — 다른 목표의 진행률은 건드리지 않음 */
  | { kind: 'setProgress'; goalId: string; value: number };

export interface WeeklyBody {
  hasDoneItems: SimpleTaskItem[];
  willDoItems: SimpleTaskItem[];
  goalProgress: Record<string, number>;
}

export const EMPTY_WEEKLY_BODY: WeeklyBody = { hasDoneItems: [], willDoItems: [], goalProgress: {} };

/** 변경분을 본문에 적용한 새 본문을 돌려준다(입력은 바꾸지 않음). */
export function applyWeeklyOps(body: WeeklyBody, ops: WeeklyOp[]): WeeklyBody {
  let hd = body.hasDoneItems ?? [];
  let wd = body.willDoItems ?? [];
  let gp = body.goalProgress ?? {};
  for (const op of ops) {
    if (op.kind === 'setProgress') {
      if (gp[op.goalId] !== op.value) gp = { ...gp, [op.goalId]: op.value };
      continue;
    }
    const list = op.section === 'hd' ? hd : wd;
    let next = list;
    if (op.kind === 'upsertItem') {
      next = list.some(i => i.id === op.item.id)
        ? list.map(i => (i.id === op.item.id ? op.item : i))
        : [...list, op.item];
    } else if (op.kind === 'patchItem') {
      if (list.some(i => i.id === op.id)) next = list.map(i => (i.id === op.id ? { ...i, ...op.patch } : i));
    } else if (op.kind === 'deleteItem') {
      if (list.some(i => i.id === op.id)) next = list.filter(i => i.id !== op.id);
    }
    if (op.section === 'hd') hd = next; else wd = next;
  }
  return { hasDoneItems: hd, willDoItems: wd, goalProgress: gp };
}
