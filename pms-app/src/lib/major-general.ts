import type { SimpleTaskItem } from '@/types';

/**
 * 주요 일반업무(자기평가 일반업무 20% — 항목당 4%, 1인당 연 5개) 판정.
 *
 * 한 사람의 '주요 일반업무'가 되는 경우는 두 가지다.
 *  · 본인이 작성한 일반업무에 별표(important)가 켜진 경우 — 기존 방식
 *  · 팀장이 본인 팀(또는 책임 조직·산하)의 다른 사람 일반업무를 본인의 주요 업무로 지정한 경우(starredBy)
 *    — 팀장은 직접 수행보다 지시·감독이 많아 본인 작성분만으로는 20%를 채우기 어렵기 때문.
 * 두 표시는 서로 독립이다. 같은 항목을 작성자(important)와 팀장(starredBy)이 각자 지정할 수 있고,
 * 연 5개 한도도 각자 따로 센다.
 */
type DocLike = { userId?: string; weekNumber?: number; hasDoneItems?: SimpleTaskItem[] };

export const MAX_MAJOR_GENERAL = 5;

export function isMajorGeneralFor(item: SimpleTaskItem, docUserId: string | undefined, uid: string): boolean {
  if (!uid || item.goalId) return false;
  const owner = item.authorId ?? docUserId;
  return (!!item.important && owner === uid) || (item.starredBy ?? []).includes(uid);
}

/** 문서 묶음에서 uid 의 주요 일반업무 목록 — 항목 id 중복 제거, 주차 오름차순 */
export function listMajorGeneral(docs: DocLike[], uid: string): { id: string; title: string }[] {
  const seen = new Set<string>();
  const out: { id: string; title: string }[] = [];
  for (const d of [...docs].sort((a, b) => (a.weekNumber ?? 0) - (b.weekNumber ?? 0))) {
    for (const i of d.hasDoneItems ?? []) {
      if (!isMajorGeneralFor(i, d.userId, uid) || seen.has(i.id)) continue;
      const title = (i.title || i.content || '').trim();
      if (!title) continue;
      seen.add(i.id);
      out.push({ id: i.id, title });
    }
  }
  return out;
}

/** starredBy 에 uid 를 넣거나 뺀 새 배열(없어지면 undefined — 필드 제거용) */
export function toggleStarredBy(list: string[] | undefined, uid: string, on: boolean): string[] | undefined {
  const cur = (list ?? []).filter(x => x !== uid);
  const next = on ? [...cur, uid] : cur;
  return next.length ? next : undefined;
}
