import type { SimpleTaskItem } from '@/types';
import { toggleStarredBy } from './major-general';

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
  /** 팀장 별표(실적 항목) — 팀장 본인 id 를 starredBy 에 추가·제거. 작성자 별표(important)와 별개. */
  | { kind: 'setLeadStar'; id: string; userId: string; on: boolean }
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
    if (op.kind === 'setLeadStar') {
      if (hd.some(i => i.id === op.id)) {
        hd = hd.map(i => {
          if (i.id !== op.id) return i;
          const { starredBy, ...rest } = i;
          const next = toggleStarredBy(starredBy, op.userId, op.on);
          return next ? { ...rest, starredBy: next } : rest;
        });
      }
      continue;
    }
    const list = op.section === 'hd' ? hd : wd;
    let next = list;
    if (op.kind === 'upsertItem') {
      // 수정 저장 — 편집 폼이 다루지 않는 '팀장 지정(starredBy)'은 서버의 현재 값을 유지한다
      //   (폼을 열어 둔 사이 팀장이 지정·해제한 것을 덮어쓰지 않게)
      const keep = (cur: SimpleTaskItem): SimpleTaskItem => {
        const { starredBy: _drop, ...rest } = op.item;
        void _drop;
        return cur.starredBy?.length ? { ...rest, starredBy: cur.starredBy } : rest;
      };
      next = list.some(i => i.id === op.item.id)
        ? list.map(i => (i.id === op.item.id ? keep(i) : i))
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
