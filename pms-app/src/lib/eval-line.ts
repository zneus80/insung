import type { Organization, User } from '@/types';
import { getDescendantOrgIds, getEffectiveEvalRole, isLeaderlessHome } from '@/lib/approval-filters';
import { isEvalUnitOrg, nearestEvalUnitId, leadsAnyEvalUnit } from '@/lib/org-eval';

/**
 * 평가 라인 조회(HR 전용, 읽기 전용) — 조직 구조에서 자동으로 정해지는 '누가 누구를 평가하는가'를 사람별로 펼친다.
 *
 * ★ 이 파일은 평가 동작을 바꾸지 않는다. 아래 두 화면의 대상 산정 규칙을 그대로 옮겨 '보여 주기'만 한다.
 *    규칙이 바뀌면 여기도 함께 맞춰야 한다.
 *    · 의견 작성자(1차·2차): evaluation/team/page.tsx 의 scopeOrgIds · active 필터
 *    · 등급 확정자·최종 확정자: evaluation/page.tsx 의 evalUnits · higherExecOf · unitByOrg
 */

export interface EvalLineOpinion { userId: string; name: string; stage: '1차 의견(팀장)' | '2차 의견(본부장)' | '의견(차순위 임원)' }

export interface EvalLineRow {
  userId: string;
  name: string;
  role: 'MEMBER' | 'TEAM_LEAD';
  position?: string;
  orgId: string;
  orgName: string;
  unitId: string | null;
  unitName: string;
  opinions: EvalLineOpinion[];
  confirmerId: string | null;      // 평가 단위 책임자(등급 확정)
  confirmerName: string;
  finalId: string | null;          // 평가 단위 위의 상위 임원(최종 확정) — 없으면 단위 책임자가 단독 확정
  finalName: string;
  /** 이 사람이 책임자인 다른 조직(겸직) — 평가 단위가 소속과 다르면 unitDiffers */
  concurrent: { orgName: string; unitName: string; unitDiffers: boolean }[];
  warnings: string[];
}

export interface EvalLineIssue { level: 'warn' | 'info'; text: string }

export function buildEvalLines(usersAll: User[], orgsAll: Organization[]): { rows: EvalLineRow[]; issues: EvalLineIssue[] } {
  const orgs = orgsAll.filter(o => !o.archivedAt);
  const users = usersAll.filter(u => u.isActive);
  const orgById = new Map(orgs.map(o => [o.id, o]));
  const userById = new Map(users.map(u => [u.id, u]));
  const nameOf = (id: string | null | undefined) => (id && userById.get(id)?.name) || '';
  const unitNameOf = (orgId: string | undefined) => {
    const id = orgId ? nearestEvalUnitId(orgId, orgs) : null;
    return { id, name: (id && orgById.get(id)?.name) || '' };
  };

  // 평가 단위의 상위 임원 — 단위 위쪽에서 가장 가까운 EXECUTIVE 책임자 (evaluation/page.tsx higherExecOf)
  const higherExecOf = (unit: Organization): string | null => {
    let cur = unit.parentId ? orgById.get(unit.parentId) : undefined;
    while (cur) {
      if (cur.leaderId && userById.get(cur.leaderId)?.role === 'EXECUTIVE') return cur.leaderId;
      cur = cur.parentId ? orgById.get(cur.parentId) : undefined;
    }
    return null;
  };

  // ── 의견 작성자: 평가자마다 '팀원평가(인사평가)' 화면에 누가 뜨는지 계산해 뒤집는다 ──
  const opinionsByTarget = new Map<string, EvalLineOpinion[]>();
  const targets = users.filter(u => u.role === 'MEMBER' || u.role === 'TEAM_LEAD');
  for (const v of users) {
    if (v.role !== 'TEAM_LEAD' && v.role !== 'EXECUTIVE') continue;
    const eff = getEffectiveEvalRole(v.id, v.role, v.organizationId, orgs);
    // 사이드바 진입 조건: TEAM_LEAD · HQ_HEAD · EXEC_SUB, 단 평가 단위 책임자는 확정 화면으로 간다
    if (eff !== 'TEAM_LEAD' && eff !== 'HQ_HEAD' && eff !== 'EXEC_SUB') continue;
    if (leadsAnyEvalUnit(v.id, orgs)) continue;

    const myLedHQ = orgs.filter(o => o.leaderId === v.id && o.type === 'HEADQUARTERS');
    const myOrg = orgById.get(v.organizationId);
    // 책임자 미지정 보정 — 소속 팀·본부의 책임자가 비어 있을 때만(lib/eval-write-authz.ts 와 같은 기준, 2026-12-29)
    const homeUnset = isLeaderlessHome(myOrg);
    const fallbackHQ = myLedHQ.length === 0 && myOrg?.type === 'HEADQUARTERS' && homeUnset ? [myOrg] : [];
    const hqOrgs = [...myLedHQ, ...fallbackHQ];
    const isHqHead = hqOrgs.length > 0;
    const ledIds = orgs.filter(o => o.leaderId === v.id).flatMap(o => getDescendantOrgIds(o.id, orgs));

    let scope: string[];
    let stage: EvalLineOpinion['stage'];
    let includeLeads: boolean;
    if (eff === 'EXEC_SUB' && v.organizationId) {
      scope = [...getDescendantOrgIds(v.organizationId, orgs), ...ledIds];
      stage = '의견(차순위 임원)'; includeLeads = true;
    } else if (isHqHead) {
      scope = hqOrgs.flatMap(o => getDescendantOrgIds(o.id, orgs));
      stage = '2차 의견(본부장)'; includeLeads = true;
    } else {
      scope = [...(homeUnset ? [v.organizationId] : []), ...ledIds];   // 본인이 책임자인 소속 조직은 ledIds 에 있다
      stage = '1차 의견(팀장)'; includeLeads = false;
    }
    const scopeSet = new Set(scope);
    for (const t of targets) {
      if (t.id === v.id || !scopeSet.has(t.organizationId)) continue;
      if (t.role === 'TEAM_LEAD' && !includeLeads) continue;
      const list = opinionsByTarget.get(t.id) ?? [];
      list.push({ userId: v.id, name: v.name, stage });
      opinionsByTarget.set(t.id, list);
    }
  }
  const stageOrder: Record<EvalLineOpinion['stage'], number> = { '1차 의견(팀장)': 0, '2차 의견(본부장)': 1, '의견(차순위 임원)': 2 };

  // ── 사람별 행 ──
  const rows: EvalLineRow[] = targets.map(t => {
    const org = orgById.get(t.organizationId);
    const unit = unitNameOf(t.organizationId);
    const unitOrg = unit.id ? orgById.get(unit.id) : undefined;
    const confirmerId = unitOrg?.leaderId && userById.has(unitOrg.leaderId) ? unitOrg.leaderId : null;
    const finalId = unitOrg ? higherExecOf(unitOrg) : null;
    const opinions = (opinionsByTarget.get(t.id) ?? []).sort((a, b) => stageOrder[a.stage] - stageOrder[b.stage] || a.name.localeCompare(b.name, 'ko'));
    const concurrent = orgs
      .filter(o => o.leaderId === t.id && o.id !== t.organizationId)
      .map(o => { const u = unitNameOf(o.id); return { orgName: o.name, unitName: u.name, unitDiffers: u.id !== unit.id }; });

    const warnings: string[] = [];
    if (!org) warnings.push('소속 조직이 없거나 보관된 조직입니다');
    if (org && !unit.id) warnings.push('평가 단위(부문·공장)를 찾을 수 없습니다');
    if (unit.id && !confirmerId) warnings.push('평가 단위의 책임자(등급 확정자)가 없습니다');
    if (confirmerId === t.id) warnings.push('본인이 평가 단위 책임자입니다 — 상위 임원이 없으면 확정할 사람이 없습니다');
    if (t.role === 'MEMBER' && !opinions.some(o => o.stage === '1차 의견(팀장)')) warnings.push('1차 의견을 쓸 팀장이 없습니다(임원이 바로 확정)');
    if (concurrent.some(c => c.unitDiffers)) warnings.push('겸직 조직의 평가 단위가 소속과 다릅니다(평가는 소속 기준)');
    return {
      userId: t.id, name: t.name, role: t.role as 'MEMBER' | 'TEAM_LEAD', position: t.position,
      orgId: t.organizationId, orgName: org?.name ?? '(없음)',
      unitId: unit.id, unitName: unit.name || '(없음)',
      opinions, confirmerId, confirmerName: nameOf(confirmerId), finalId, finalName: nameOf(finalId),
      concurrent, warnings,
    };
  });

  // ── 조직 단위 점검 ──
  const issues: EvalLineIssue[] = [];
  const headcount = new Map<string, number>();
  users.forEach(u => headcount.set(u.organizationId, (headcount.get(u.organizationId) ?? 0) + 1));
  for (const o of orgs) {
    if (o.type === 'COMPANY') continue;
    const n = headcount.get(o.id) ?? 0;
    const leaderActive = !!o.leaderId && userById.has(o.leaderId);
    const hasChildren = orgs.some(c => c.parentId === o.id);
    if (o.leaderId && !leaderActive) issues.push({ level: 'warn', text: `${o.name}: 책임자로 지정된 사람이 비활성(퇴사·삭제) 상태입니다` });
    if (!o.leaderId && (n > 0 || hasChildren)) {
      issues.push({ level: o.type === 'TEAM' || isEvalUnitOrg(o, orgs) ? 'warn' : 'info', text: `${o.name}: 책임자가 지정되지 않았습니다${o.type === 'HEADQUARTERS' ? ' (본부장 단계는 건너뜁니다)' : ''}` });
    }
    if (o.type === 'TEAM' && n === 0) issues.push({ level: 'info', text: `${o.name}: 소속 인원이 0명입니다${o.leaderId ? ` (책임자 ${nameOf(o.leaderId) || '비활성'})` : ''}` });
  }
  // ── 사람 단위 점검: 역할만 있고 평가 권한이 없는 계정 ──
  //  팀장·임원 역할이지만 책임자인 조직이 없으면(책임자가 비어 있는 팀·본부 소속, 부문의 차순위 임원은 제외) 평가 권한이 없다(2026-12-29).
  //  역할은 그대로 두고 책임자만 바꾼 인사이동 뒤에 생기기 쉬워 HR 이 알아볼 수 있게 표시한다.
  for (const v of users) {
    if (v.role !== 'TEAM_LEAD' && v.role !== 'EXECUTIVE') continue;
    if (getEffectiveEvalRole(v.id, v.role, v.organizationId, orgs) !== 'MEMBER') continue;
    issues.push({
      level: 'warn',
      text: `${v.name}(${orgById.get(v.organizationId)?.name ?? '소속 없음'}): ${v.role === 'EXECUTIVE' ? '임원' : '팀장'} 역할이지만 책임자인 조직이 없어 평가 권한이 없습니다(팀원과 같음) — 조직 관리에서 책임자로 지정하거나 역할을 확인해 주세요`,
    });
  }
  return { rows, issues };
}
