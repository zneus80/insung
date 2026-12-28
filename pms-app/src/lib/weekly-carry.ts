import type { SimpleTaskItem } from '@/types';

/**
 * 주간보고 이월(지난 주 Will Do → 이번 주 Has Done) 병합 규칙.
 *
 * 기존 구현은 N주차를 저장할 때마다 N+1주차의 이월 항목을 전부 새로 만들어 덮어썼다.
 * → N+1주차에서 이월 항목에 실적을 적은 뒤 누군가 N주차를 다시 저장하면 그 실적·별표·항목 id 가 사라졌다.
 *
 * 규칙
 *  · 이월 항목에는 이월 당시 원문(carriedBase)을 남긴다.
 *  · N+1주차에서 '손대지 않은' 이월 항목만 N주차 계획 변경을 따라간다(문구·목표연결 갱신, 삭제 반영).
 *  · N+1주차에서 '수정한' 이월 항목은 그대로 보존한다(N주차 계획이 바뀌거나 지워져도 유지).
 *  · carriedBase 가 없는 기존 데이터는 현재 계획과 문구가 같을 때만 '손대지 않음'으로 본다(다르면 보존).
 *  · 항목 id 와 별표(important)는 항상 유지한다(자기평가 '주요 일반업무' 연동이 id·별표 기준).
 */

/**
 * 연도 경계 규칙 — 핵심목표는 연도 단위로 마무리한다(2026-12-28 개발자 결정).
 * 보내는 주차와 받는 주차의 연도(ISO 주 연도)가 다르면, 핵심목표에 연결된 계획(goalId 있음)은 넘기지 않는다.
 *  · 일반업무 계획은 종전대로 넘긴다. 같은 연도 안에서는 전부 넘긴다.
 *  · 연도 전환 전·후와 무관하게 같은 규칙이다(다음 해 주차에는 지난해 목표 칸이 없어, 넘겨도 화면에 보이지 않았다).
 */
export function carryableWillDo(willDo: SimpleTaskItem[], fromYear: number, toYear: number): SimpleTaskItem[] {
  return fromYear === toYear ? willDo : willDo.filter(i => !i.goalId);
}

const sameText = (a: { title?: string; content?: string }, b: { title?: string; content?: string }) =>
  (a.title ?? '') === (b.title ?? '') && (a.content ?? '') === (b.content ?? '');

/** Will Do 1건 → 이월 Has Done 항목(신규) */
export function toCarriedItem(
  src: SimpleTaskItem,
  transform: (i: SimpleTaskItem) => SimpleTaskItem = i => i,
  newId: () => string = () => crypto.randomUUID(),
): SimpleTaskItem {
  // 원본이 갖고 있던 기준문구·팀장 지정(starredBy)은 넘기지 않음(계획 항목의 것이 실적 항목으로 옮겨가지 않게)
  const { carriedBase: _b, starredBy: _s, ...rest } = src;
  void _b; void _s;
  return transform({
    ...rest,
    id: newId(),
    carriedFromId: src.id,
    carriedBase: { title: src.title ?? '', content: src.content ?? '' },
  });
}

/** 이월 항목이 N+1주차에서 수정되었는가 */
function isEdited(existing: SimpleTaskItem, currentSrc?: SimpleTaskItem): boolean {
  if (existing.carriedBase) return !sameText(existing, existing.carriedBase);
  // 기준문구 없는 기존 데이터: 현재 계획과 같으면 미수정, 다르면(어느 쪽이 바뀌었는지 알 수 없으므로) 수정으로 간주해 보존
  return currentSrc ? !sameText(existing, currentSrc) : true;
}

/**
 * N주차 Will Do(willDo) 를 N+1주차 Has Done(nextHasDone) 에 반영한 결과.
 * 반환 순서: 이월 항목(계획 순서) → 계획에서 빠졌지만 보존된 이월 항목 → 직접 입력 항목.
 */
export function mergeCarriedItems(
  willDo: SimpleTaskItem[],
  nextHasDone: SimpleTaskItem[],
  transform: (i: SimpleTaskItem) => SimpleTaskItem = i => i,
  newId: () => string = () => crypto.randomUUID(),
): SimpleTaskItem[] {
  const existingBySrc = new Map<string, SimpleTaskItem>();
  for (const e of nextHasDone) if (e.carriedFromId && !existingBySrc.has(e.carriedFromId)) existingBySrc.set(e.carriedFromId, e);
  const srcIds = new Set(willDo.map(i => i.id));

  const carried = willDo.map(src => {
    const e = existingBySrc.get(src.id);
    if (!e) return toCarriedItem(src, transform, newId);
    if (isEdited(e, src)) return e; // 다음 주에서 손댄 항목 — 보존
    // 손대지 않은 항목 — 계획 변경을 따라가되 id·별표는 유지
    const fresh = toCarriedItem(src, transform, () => e.id);
    return {
      ...fresh,
      ...(e.important !== undefined ? { important: e.important } : {}),
      ...(e.starredBy?.length ? { starredBy: e.starredBy } : {}), // 팀장이 지정한 주요 일반업무 표시도 유지
    };
  });

  // 계획에서 삭제된 이월 항목: 손대지 않았으면 함께 제거, 수정했으면 보존
  const orphans = nextHasDone.filter(e => e.carriedFromId && !srcIds.has(e.carriedFromId) && isEdited(e, undefined) && !!e.carriedBase);
  const legacyOrphans = nextHasDone.filter(e => e.carriedFromId && !srcIds.has(e.carriedFromId) && !e.carriedBase);
  // 같은 원본을 가리키는 중복 이월 항목(과거 데이터)은 첫 건만 위에서 처리 — 나머지는 그대로 보존
  const dupes = nextHasDone.filter(e => e.carriedFromId && srcIds.has(e.carriedFromId) && existingBySrc.get(e.carriedFromId) !== e);
  const own = nextHasDone.filter(e => !e.carriedFromId);
  return [...carried, ...orphans, ...legacyOrphans, ...dupes, ...own];
}

/** 저장 생략 판단용 — 두 목록이 내용상 동일한가 */
export function sameItemList(a: SimpleTaskItem[], b: SimpleTaskItem[]): boolean {
  return a.length === b.length && a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]));
}
