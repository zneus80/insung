/**
 * 간편평가 판정 — 화면·서버 공용 순수 함수(firebase 의존 없음). (2026-12-28)
 *
 * 간편평가: 특별한 목표를 잡기 어려운 조직(예: 비서실)을 표준 평가(핵심목표·주간업무보고·조직평가·등급) 대신
 *   업무목표계획서 작성 → 승인 → 연말 자기평가·육성면담서 → 팀장·실장의 점수 평가로 끝내는 방식.
 *
 *  · 켜는 곳: 조직 관리에서 본부·팀에 '간편평가' 체크(Organization.isSimpleEval). 체크한 조직과 그 아래 조직에 적용된다.
 *    아래 조직에 또 체크가 있어도 달라지지 않는다 — 가장 위의 지정 조직이 기준이다.
 *  · 대상자: 재직 중인 팀원·팀장 가운데 소속 조직이 그 범위 안에 있는 사람.
 *  · 승인(·평가) 단계: 소속 조직에서 지정 조직까지 올라가며 만나는 각 조직의 책임자가 아래부터 차례대로 맡는다.
 *      팀원 → 팀장 → 실장 / 팀장 → 실장 / 실장(지정 조직의 책임자) → 없음(제출하면 확정)
 *    - 본인이 책임자인 조직을 만나면 그 아래에서 모은 단계는 버린다(윗사람이 아랫사람에게 승인받지 않는다).
 *    - 같은 사람이 아래·위 조직을 함께 맡으면 위 조직 단계 하나로 본다.
 *    - 책임자가 비어 있는 조직은 건너뛴다.
 *  · 구분별 가중치: 양식 기본값은 과제평가 20% · 일반업무 80%. 지정 조직에서 바꿀 수 있다(simpleEvalWeights).
 *  · 연말 실적·평가(세부 실적 내역, 2026-12-29): 확정된 계획서 항목마다 본인이 실적 내용과 본인 점수를 적어 제출하고,
 *    위의 단계 순서대로 책임자가 항목별 점수를 준다. 점수는 그 항목의 가중치가 만점이고(가중치 20% → 0~20점),
 *    합계가 100점 만점 총점이다. 점수·의견은 본인에게 보이지 않고, 윗단계 평가는 아랫단계 평가자에게 보이지 않는다.
 *
 * 화면(메뉴·계획서)과 서버(/api/simple-eval/plan)가 모두 이 파일의 판정을 쓴다 — 기준이 갈리지 않게 한곳에 둔다.
 */
import type {
  Organization, SimplePlanItem, SimplePlanSection, SimplePlanStatus,
  SimpleReviewEntry, SimpleReviewStatus, SimpleScoreItem,
} from '@/types';

/** 판정에 쓰는 조직 값 — 화면의 Organization 과 서버의 Firestore 원본을 모두 받는다 */
export interface SimpleOrg {
  id: string;
  name?: unknown;
  type?: unknown;
  parentId?: unknown;
  leaderId?: unknown;
  isSimpleEval?: unknown;
  simpleEvalWeights?: unknown;
  archivedAt?: unknown;
}

/** 판정에 쓰는 사람 값 */
export interface SimplePerson {
  id: string;
  role?: unknown;
  organizationId?: unknown;
  isActive?: unknown;
}

export interface SectionWeights { task: number; general: number }

/** 양식 기본값 — 과제평가 20% · 일반업무 80% */
export const SIMPLE_EVAL_DEFAULT_WEIGHTS: SectionWeights = { task: 20, general: 80 };

export const SIMPLE_PLAN_SECTIONS: SimplePlanSection[] = ['TASK', 'GENERAL'];
export const SIMPLE_PLAN_SECTION_LABEL: Record<SimplePlanSection, string> = { TASK: '과제평가', GENERAL: '일반업무' };
export const SIMPLE_PLAN_STATUS_LABEL: Record<SimplePlanStatus, string> = {
  DRAFT: '작성 중', PENDING: '승인 요청 중', APPROVED: '확정', REJECTED: '반려',
};

/** 입력 한도 — 화면과 서버가 같이 쓴다 */
export const SIMPLE_PLAN_LIMITS = {
  itemsPerSection: 10,
  title: 100,
  detail: 1000,
  schedule: 200,
  reason: 1000,
} as const;

const MAX_DEPTH = 12; // 조직 상위 탐색 깊이 상한(순환 방어)
const ITEM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const flagged = (o: SimpleOrg): boolean => o.isSimpleEval === true && !o.archivedAt;

/** 소속 조직에서 최상위까지의 조직(자기 조직 포함, 아래 → 위) */
export function orgChainUp(orgId: unknown, orgs: SimpleOrg[]): SimpleOrg[] {
  const map = new Map(orgs.map(o => [o.id, o]));
  const out: SimpleOrg[] = [];
  const seen = new Set<string>();
  let cur = typeof orgId === 'string' && orgId ? map.get(orgId) : undefined;
  while (cur && !seen.has(cur.id) && out.length < MAX_DEPTH) {
    seen.add(cur.id);
    out.push(cur);
    const pid = str(cur.parentId);
    cur = pid ? map.get(pid) : undefined;
  }
  return out;
}

/** 간편평가 지정 조직 — 소속 조직에서 위로 올라가며 만나는 지정 조직 가운데 가장 위의 것. 없으면 null */
export function simpleEvalRoot(orgId: unknown, orgs: SimpleOrg[]): SimpleOrg | null {
  let root: SimpleOrg | null = null;
  for (const o of orgChainUp(orgId, orgs)) if (flagged(o)) root = o;
  return root;
}

/** 이 조직이 간편평가 범위 안인가(자기 또는 상위 조직이 지정됨) */
export function isSimpleEvalOrg(orgId: unknown, orgs: SimpleOrg[]): boolean {
  return simpleEvalRoot(orgId, orgs) !== null;
}

/** 간편평가 범위 안의 조직 id 모음 */
export function simpleEvalOrgIds(orgs: SimpleOrg[]): Set<string> {
  const out = new Set<string>();
  for (const o of orgs) if (!o.archivedAt && isSimpleEvalOrg(o.id, orgs)) out.add(o.id);
  return out;
}

/** 간편평가로 지정된 조직이 하나라도 있는가 */
export function anySimpleEvalOrg(orgs: SimpleOrg[]): boolean {
  return orgs.some(flagged);
}

/** 간편평가 대상자인가 — 재직 중인 팀원·팀장이고 소속 조직이 간편평가 범위 안 */
export function isSimpleEvalTarget(u: SimplePerson | null | undefined, orgs: SimpleOrg[]): boolean {
  if (!u || u.isActive === false) return false;
  if (u.role !== 'MEMBER' && u.role !== 'TEAM_LEAD') return false;
  return isSimpleEvalOrg(u.organizationId, orgs);
}

/** 책임자 호칭 — 조직 이름의 끝말로 정한다(비서팀 → 팀장, 비서실 → 실장). 모르면 조직 유형으로 */
export function simpleEvalLeaderLabel(o: { name?: unknown; type?: unknown }): string {
  // 이름 끝의 괄호 설명은 빼고 본다 — "비서실(서울)" → "비서실"
  const name = str(o.name).replace(/\s*[(（][^)）]*[)）]\s*$/, '').trim();
  const SUFFIX: Array<[string, string]> = [
    ['센터', '센터장'], ['본부', '본부장'], ['부문', '부문장'], ['공장', '공장장'],
    ['파트', '파트장'], ['그룹', '그룹장'], ['팀', '팀장'], ['실', '실장'],
  ];
  for (const [end, label] of SUFFIX) if (name.endsWith(end)) return label;
  if (o.type === 'TEAM') return '팀장';
  if (o.type === 'HEADQUARTERS') return '본부장';
  if (o.type === 'DIVISION') return '부문장';
  return '책임자';
}

/** 승인(·평가) 단계 하나 — 어느 조직의 책임자가 맡는지 */
export interface SimpleEvalStep {
  orgId: string;
  orgName: string;
  leaderId: string;
  /** 팀장·실장 등 */
  label: string;
}

/**
 * 이 사람의 승인(·평가) 단계 — 아래부터 차례대로.
 * 간편평가 범위 밖이면 빈 배열. 지정 조직의 책임자 본인은 위에 아무도 없어 빈 배열이다(isSimpleEvalTop 으로 구분).
 */
export function simpleEvalSteps(u: SimplePerson | null | undefined, orgs: SimpleOrg[]): SimpleEvalStep[] {
  if (!u) return [];
  const root = simpleEvalRoot(u.organizationId, orgs);
  if (!root) return [];
  const steps: SimpleEvalStep[] = [];
  for (const o of orgChainUp(u.organizationId, orgs)) {
    const leader = str(o.leaderId);
    if (leader === u.id) {
      // 본인이 책임자인 조직 — 그 아래 조직의 책임자에게 승인받지 않는다
      steps.length = 0;
    } else if (leader) {
      // 같은 사람이 아래·위 조직을 함께 맡으면 위 조직 단계 하나로 본다
      const dup = steps.findIndex(s => s.leaderId === leader);
      if (dup >= 0) steps.splice(dup, 1);
      steps.push({ orgId: o.id, orgName: str(o.name), leaderId: leader, label: simpleEvalLeaderLabel(o) });
    }
    if (o.id === root.id) break;
  }
  return steps;
}

/** 지정 조직의 책임자 본인인가 — 위에 승인자가 없어, 제출하면 바로 확정된다 */
export function isSimpleEvalTop(u: SimplePerson | null | undefined, orgs: SimpleOrg[]): boolean {
  if (!u) return false;
  const root = simpleEvalRoot(u.organizationId, orgs);
  return !!root && str(root.leaderId) === u.id;
}

/**
 * 다음 승인 단계 — 승인된 단계 가운데 가장 위 단계의 바로 다음. 승인된 것이 없으면 첫 단계.
 * 모두 끝났거나 단계가 없으면 null.
 * (위 단계가 승인했으면 그 아래 단계는 지나간 것으로 본다 — 책임자가 바뀌어도 이미 받은 승인을 다시 받지 않는다)
 */
export function nextSimpleEvalStep(steps: SimpleEvalStep[], approvedOrgIds: Iterable<string>): SimpleEvalStep | null {
  const done = new Set(approvedOrgIds);
  let last = -1;
  steps.forEach((s, i) => { if (done.has(s.orgId)) last = i; });
  return steps[last + 1] ?? null;
}

/** 단계별 진행 표시 — 끝남 / 지금 차례 / 아직 */
export type SimpleStepState = 'done' | 'current' | 'todo';
export function simpleEvalStepStates(
  status: SimplePlanStatus | null | undefined,
  steps: SimpleEvalStep[],
  approvedOrgIds: Iterable<string>,
): SimpleStepState[] {
  if (status === 'APPROVED') return steps.map(() => 'done');
  if (status !== 'PENDING') return steps.map(() => 'todo');
  const next = nextSimpleEvalStep(steps, approvedOrgIds);
  const at = next ? steps.indexOf(next) : steps.length;
  return steps.map((_, i) => (i < at ? 'done' : i === at ? 'current' : 'todo'));
}

/** uid 가 이 사람의 승인(·평가) 단계에 들어 있는가 */
export function isSimpleEvalApproverOf(uid: string, target: SimplePerson | null | undefined, orgs: SimpleOrg[]): boolean {
  return !!uid && simpleEvalSteps(target, orgs).some(s => s.leaderId === uid);
}

/** uid 가 간편평가 범위 안 조직의 책임자인가 — 메뉴 노출 판단(실제 열람·승인 권한은 단계로 따진다) */
export function leadsSimpleEvalOrg(uid: string | null | undefined, orgs: SimpleOrg[]): boolean {
  if (!uid) return false;
  return orgs.some(o => !o.archivedAt && o.leaderId === uid && isSimpleEvalOrg(o.id, orgs));
}

/**
 * 간편평가 전체 열람 자격 — 대상자 전원의 계획서·실적 내역·평가(점수·의견 포함)를 열람만 하는 사람:
 * **HR 마스터 · HR 관리자 · 최고관리자(조회 권한 계정 포함)**. (2026-12-29 개발자 결정)
 *  · 처음(2026-12-28)에는 HR 마스터·최고관리자였고, 2026-12-29 에 HR 마스터만으로 좁혔다가 같은 날 지금 범위로 넓혔다.
 *  · HR 관리자(마스터 아님)는 개발자가 범위 선택지(진행 상황·계획서만 / 평가 점수·의견 제외 / 전부)를 보고 '전부'로 정했다
 *    — 표준 평가에서는 HR 관리자가 개인 평가등급·자기평가를 보지 못하지만, 간편평가는 평가 점수·의견까지 본다.
 * 임원·팀장·팀원은 해당하지 않으며, 승인(·평가) 단계의 책임자일 때만 그 자격으로 본다.
 * 서버(api/simple-eval/plan — 전체 자료를 내려줄지), 화면('간편평가조직' 진입 — SimplePlanScreen), 메뉴(Sidebar)가 모두 이 판정을 쓴다.
 * HR 관리자 판정은 다른 서버 경로와 같다(isHrAdmin 표시, 또는 옛 role 값 HR_ADMIN).
 */
export function canViewAllSimpleEval(
  u: { isHrMaster?: unknown; isHrAdmin?: unknown; role?: unknown } | null | undefined,
): boolean {
  if (!u) return false;
  return u.isHrMaster === true || u.isHrAdmin === true || u.role === 'HR_ADMIN' || u.role === 'CEO';
}

/** uid 가 간편평가 범위 밖(표준 평가) 조직의 책임자인가 — 표준 결재·평가 메뉴를 남길지 판단 */
export function leadsStandardOrg(uid: string | null | undefined, orgs: SimpleOrg[]): boolean {
  if (!uid) return false;
  return orgs.some(o => !o.archivedAt && o.leaderId === uid && !isSimpleEvalOrg(o.id, orgs));
}

/**
 * 간편평가 대상자에게 책임자용 표준 메뉴(승인 대기함·인사평가·평가등급확정)를 감출지 — 메뉴 정리용 판단. (2026-12-29)
 * 대상자이고, 간편평가 범위 밖 조직을 맡고 있지 않을 때 감춘다(표준 조직도 함께 맡은 겸직자는 그대로 둔다).
 * 본인용 표준 메뉴(핵심목표관리·주간업무보고·자기평가·평가결과 확인)는 대상자면 감춘다 — isSimpleEvalTarget.
 * 화면 자체와 서버 권한은 바꾸지 않는다.
 */
export function hidesStandardLeadMenus(u: SimplePerson | null | undefined, orgs: SimpleOrg[]): boolean {
  return isSimpleEvalTarget(u, orgs) && !leadsStandardOrg(u?.id, orgs);
}

/** 구분별 가중치 값이 올바른가 — 0 이상의 정수 두 개, 합 100. 아니면 null */
export function parseSectionWeights(raw: unknown): SectionWeights | null {
  if (!raw || typeof raw !== 'object') return null;
  const { task, general } = raw as { task?: unknown; general?: unknown };
  if (typeof task !== 'number' || typeof general !== 'number') return null;
  if (!Number.isInteger(task) || !Number.isInteger(general)) return null;
  if (task < 0 || general < 0 || task + general !== 100) return null;
  return { task, general };
}

/** 지정 조직의 구분별 가중치 — 설정이 없거나 잘못됐으면 양식 기본값 */
export function simpleEvalSectionWeights(root: SimpleOrg | null | undefined): SectionWeights {
  return parseSectionWeights(root?.simpleEvalWeights) ?? { ...SIMPLE_EVAL_DEFAULT_WEIGHTS };
}

/**
 * 받은 항목 목록을 저장할 모양으로 다듬는다 — 모양이 틀리면 null(서버가 거절).
 * 과제평가가 앞, 일반업무가 뒤. 내용이 비어 있어도 통과한다(임시저장) — 내용 검증은 validateSimplePlan.
 */
export function sanitizeSimplePlanItems(raw: unknown): SimplePlanItem[] | null {
  if (!Array.isArray(raw) || raw.length > SIMPLE_PLAN_LIMITS.itemsPerSection * SIMPLE_PLAN_SECTIONS.length) return null;
  const seen = new Set<string>();
  const bySection: Record<SimplePlanSection, SimplePlanItem[]> = { TASK: [], GENERAL: [] };
  for (const r of raw) {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
    const { id, section, title, weight, detail, schedule } = r as Record<string, unknown>;
    if (typeof id !== 'string' || !ITEM_ID_RE.test(id) || seen.has(id)) return null;
    if (section !== 'TASK' && section !== 'GENERAL') return null;
    if (typeof title !== 'string' || typeof detail !== 'string' || typeof schedule !== 'string') return null;
    if (typeof weight !== 'number' || !Number.isInteger(weight) || weight < 0 || weight > 100) return null;
    const t = title.trim(), d = detail.trim(), s = schedule.trim();
    if (t.length > SIMPLE_PLAN_LIMITS.title || d.length > SIMPLE_PLAN_LIMITS.detail || s.length > SIMPLE_PLAN_LIMITS.schedule) return null;
    seen.add(id);
    bySection[section].push({ id, section, title: t, weight, detail: d, schedule: s });
  }
  if (SIMPLE_PLAN_SECTIONS.some(sec => bySection[sec].length > SIMPLE_PLAN_LIMITS.itemsPerSection)) return null;
  return [...bySection.TASK, ...bySection.GENERAL];
}

/** 구분별 가중치 합 */
export function simplePlanSectionSum(items: Pick<SimplePlanItem, 'section' | 'weight'>[], section: SimplePlanSection): number {
  return items.filter(i => i.section === section).reduce((s, i) => s + (Number.isFinite(i.weight) ? i.weight : 0), 0);
}

/**
 * 승인 요청(제출)할 수 있는 계획서인가 — 고쳐야 할 점을 문장으로 돌려준다(없으면 빈 배열).
 *  · 가중치가 있는 구분에는 항목이 1개 이상, 항목마다 이름·달성목표·가중치(1~100 정수)
 *  · 구분별 가중치 합 = 그 구분의 가중치
 *  · 가중치가 0%인 구분에는 항목을 두지 않는다
 */
export function validateSimplePlan(items: SimplePlanItem[], weights: SectionWeights): string[] {
  const errors: string[] = [];
  const want: Record<SimplePlanSection, number> = { TASK: weights.task, GENERAL: weights.general };
  for (const sec of SIMPLE_PLAN_SECTIONS) {
    const name = SIMPLE_PLAN_SECTION_LABEL[sec];
    const list = items.filter(i => i.section === sec);
    if (want[sec] === 0) {
      if (list.length > 0) errors.push(`${name}는 가중치가 0%라 항목을 둘 수 없습니다.`);
      continue;
    }
    if (list.length === 0) { errors.push(`${name} 항목을 1개 이상 적어 주세요.`); continue; }
    if (list.some(i => !i.title.trim())) errors.push(`${name}에 목표(평가)항목이 비어 있는 줄이 있습니다.`);
    if (list.some(i => !i.detail.trim())) errors.push(`${name}에 달성목표 세부내용이 비어 있는 줄이 있습니다.`);
    if (list.some(i => !Number.isInteger(i.weight) || i.weight < 1 || i.weight > 100)) {
      errors.push(`${name}의 가중치는 항목마다 1~100 사이 정수로 적어 주세요.`);
    }
    const sum = simplePlanSectionSum(list, sec);
    if (sum !== want[sec]) errors.push(`${name} 가중치 합이 ${want[sec]}%가 되어야 합니다(지금 ${sum}%).`);
  }
  return errors;
}

/** 조직 유형이 간편평가를 지정할 수 있는 유형인가 — 본부·팀 */
export function canFlagSimpleEval(type: Organization['type'] | string | undefined): boolean {
  return type === 'HEADQUARTERS' || type === 'TEAM';
}

// ─────────────────────────────────────────────────────────────
// 연말 세부 실적 내역과 평가 (2026-12-29)
//   확정된 계획서 항목마다 본인이 실적 내용·본인 점수를 적어 제출 → 팀장 → 실장이 차례로 항목별 점수를 준다.
//   점수는 그 항목의 가중치가 만점이다(가중치 20% → 0~20점 정수). 합계가 100점 만점 총점.
// ─────────────────────────────────────────────────────────────
export const SIMPLE_REVIEW_STATUS_LABEL: Record<SimpleReviewStatus, string> = {
  DRAFT: '작성 중', SUBMITTED: '제출 완료', RETURNED: '반려', DONE: '평가 완료',
};

/** 입력 한도 — 화면과 서버가 같이 쓴다 */
export const SIMPLE_REVIEW_LIMITS = {
  content: 2000,
  comment: 1000,
  reason: 1000,
} as const;

/** 점수 값이 올바른가 — 0 이상, 그 항목의 가중치 이하인 정수 */
export function isValidSimpleScore(v: unknown, weight: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= weight;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * 받은 실적 목록을 저장할 모양으로 다듬는다 — 모양이 틀리면 null(서버가 거절).
 * 계획서 항목 순서로 맞추고, 받지 못한 항목은 빈 줄로 채운다. 계획서에 없는 항목·중복·범위 밖 점수는 거절한다.
 * 내용이 비어 있어도 통과한다(임시저장) — 내용 검증은 validateSimpleReview.
 */
export function sanitizeSimpleReviewEntries(raw: unknown, items: SimplePlanItem[]): SimpleReviewEntry[] | null {
  if (!Array.isArray(raw) || raw.length > items.length) return null;
  const byId = new Map(items.map(i => [i.id, i]));
  const got = new Map<string, SimpleReviewEntry>();
  for (const r of raw) {
    if (!isRecord(r)) return null;
    const { itemId, content, selfScore } = r;
    if (typeof itemId !== 'string' || got.has(itemId)) return null;
    const item = byId.get(itemId);
    if (!item || typeof content !== 'string') return null;
    // 줄 앞 들여쓰기는 살리고 끝의 빈칸만 지운다
    const text = content.trim() ? content.trimEnd() : '';
    if (text.length > SIMPLE_REVIEW_LIMITS.content) return null;
    let score: number | null = null;
    if (selfScore !== null && selfScore !== undefined) {
      if (!isValidSimpleScore(selfScore, item.weight)) return null;
      score = selfScore;
    }
    got.set(itemId, { itemId, content: text, selfScore: score });
  }
  return items.map(i => got.get(i.id) ?? { itemId: i.id, content: '', selfScore: null });
}

/** 받은 평가 점수를 저장할 모양으로 다듬는다 — 모양이 틀리면 null. 계획서 항목 순서, 받지 못한 항목은 빈 점수 */
export function sanitizeSimpleScores(raw: unknown, items: SimplePlanItem[]): SimpleScoreItem[] | null {
  if (!Array.isArray(raw) || raw.length > items.length) return null;
  const byId = new Map(items.map(i => [i.id, i]));
  const got = new Map<string, SimpleScoreItem>();
  for (const r of raw) {
    if (!isRecord(r)) return null;
    const { itemId, score } = r;
    if (typeof itemId !== 'string' || got.has(itemId)) return null;
    const item = byId.get(itemId);
    if (!item) return null;
    let value: number | null = null;
    if (score !== null && score !== undefined) {
      if (!isValidSimpleScore(score, item.weight)) return null;
      value = score;
    }
    got.set(itemId, { itemId, score: value });
  }
  return items.map(i => got.get(i.id) ?? { itemId: i.id, score: null });
}

/** 저장된 실적을 지금 계획서 항목에 맞춘다 — 계획서에 없는 줄은 버리고, 범위를 벗어난 점수는 비운다(계획서를 고친 경우) */
export function alignSimpleReviewEntries(stored: unknown, items: SimplePlanItem[]): SimpleReviewEntry[] {
  const byId = new Map<string, Record<string, unknown>>();
  if (Array.isArray(stored)) {
    for (const e of stored) if (isRecord(e) && typeof e.itemId === 'string') byId.set(e.itemId, e);
  }
  return items.map(i => {
    const e = byId.get(i.id);
    return {
      itemId: i.id,
      content: typeof e?.content === 'string' ? e.content : '',
      selfScore: isValidSimpleScore(e?.selfScore, i.weight) ? e.selfScore : null,
    };
  });
}

/** 저장된 평가 점수를 지금 계획서 항목에 맞춘다 */
export function alignSimpleScores(stored: unknown, items: SimplePlanItem[]): SimpleScoreItem[] {
  const byId = new Map<string, Record<string, unknown>>();
  if (Array.isArray(stored)) {
    for (const e of stored) if (isRecord(e) && typeof e.itemId === 'string') byId.set(e.itemId, e);
  }
  return items.map(i => {
    const e = byId.get(i.id);
    return { itemId: i.id, score: isValidSimpleScore(e?.score, i.weight) ? e.score : null };
  });
}

/** 안내 문장에 넣을 항목 이름 — 앞의 몇 개만 */
function itemNames(list: SimplePlanItem[]): string {
  const head = list.slice(0, 3).map(i => `'${i.title}'`).join(', ');
  return list.length > 3 ? `${head} 외 ${list.length - 3}개` : head;
}

/**
 * 제출할 수 있는 실적 내역인가 — 고쳐야 할 점을 문장으로 돌려준다(없으면 빈 배열).
 * 계획서 항목마다 실적 내용과 본인 점수(0 ~ 가중치)가 있어야 한다.
 */
export function validateSimpleReview(entries: SimpleReviewEntry[], items: SimplePlanItem[]): string[] {
  if (items.length === 0) return ['확정된 업무목표계획서에 항목이 없습니다.'];
  const byId = new Map(entries.map(e => [e.itemId, e]));
  const errors: string[] = [];
  const noContent = items.filter(i => !(byId.get(i.id)?.content ?? '').trim());
  const noScore = items.filter(i => !isValidSimpleScore(byId.get(i.id)?.selfScore, i.weight));
  if (noContent.length > 0) errors.push(`실적 내용을 적지 않은 항목이 있습니다: ${itemNames(noContent)}`);
  if (noScore.length > 0) errors.push(`본인 점수를 적지 않은 항목이 있습니다: ${itemNames(noScore)}`);
  return errors;
}

/** 제출할 수 있는 평가인가 — 계획서 항목마다 점수(0 ~ 가중치)가 있어야 한다 */
export function validateSimpleScores(scores: SimpleScoreItem[], items: SimplePlanItem[]): string[] {
  if (items.length === 0) return ['확정된 업무목표계획서에 항목이 없습니다.'];
  const byId = new Map(scores.map(e => [e.itemId, e]));
  const missing = items.filter(i => !isValidSimpleScore(byId.get(i.id)?.score, i.weight));
  return missing.length > 0 ? [`점수를 적지 않은 항목이 있습니다: ${itemNames(missing)}`] : [];
}

/** 본인 점수 합계 — 빈 점수는 0 으로 센다 */
export function simpleSelfTotal(entries: Pick<SimpleReviewEntry, 'selfScore'>[]): number {
  return entries.reduce((s, e) => s + (typeof e.selfScore === 'number' ? e.selfScore : 0), 0);
}

/** 평가 점수 합계 — 빈 점수는 0 으로 센다 */
export function simpleScoreTotal(scores: Pick<SimpleScoreItem, 'score'>[]): number {
  return scores.reduce((s, e) => s + (typeof e.score === 'number' ? e.score : 0), 0);
}

/** 평가 단계별 진행 표시 — 끝남 / 지금 차례 / 아직 */
export function simpleReviewStepStates(
  status: SimpleReviewStatus | null | undefined,
  steps: SimpleEvalStep[],
  scoredOrgIds: Iterable<string>,
): SimpleStepState[] {
  return simpleEvalStepStates(status === 'DONE' ? 'APPROVED' : status === 'SUBMITTED' ? 'PENDING' : null, steps, scoredOrgIds);
}

/**
 * 보는 사람이 볼 수 있는 평가(제출된 것) — 평가 점수의 열람 범위는 여기 한곳에서 판정한다.
 *  · 본인: 없음 — 점수·평가 의견은 본인에게 보이지 않는다(전체 열람 권한이 있어도 자기 것은 보지 못한다)
 *  · 전체 열람자(HR 마스터·HR 관리자·최고관리자 — canViewAllSimpleEval): 전부
 *  · 평가 단계의 책임자: 자기 단계와 그 아래 단계의 평가, 그리고 자기가 제출한 평가. 윗단계의 평가는 보지 못한다
 *  · 그 밖: 없음
 */
export function visibleSimpleScores<T extends { orgId: string; by: string }>(
  scores: T[],
  viewer: { uid: string; isOwner: boolean; allAccess: boolean },
  steps: SimpleEvalStep[],
): T[] {
  if (viewer.isOwner) return [];
  if (viewer.allAccess) return scores;
  let mine = -1;
  steps.forEach((s, i) => { if (s.leaderId === viewer.uid) mine = i; });
  return scores.filter(sc => {
    if (sc.by === viewer.uid) return true;
    if (mine < 0) return false;
    const at = steps.findIndex(s => s.orgId === sc.orgId);
    return at >= 0 && at <= mine;
  });
}
