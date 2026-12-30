/**
 * 보안 규칙 모의 시험 사례 — 2026-12-29 '조건이 생기면 열리는 틈' 수정분(사용자 문서 · 조직 · 초대장 목록)과
 *   2026-12-30 근태현황 읽기 잠금.
 *   실행: node tests/rules/dry-run.mjs            (새 규칙)
 *         node tests/rules/dry-run.mjs --old <종전 규칙 파일>
 * T(설명, 새 규칙에서 허용?, 종전 규칙에서 허용?, 요청자, 동작, 경로, 기존 문서, 요청 문서)
 *   ★ 로 표시되는 건이 이번에 판정이 바뀐 것이다 — ①②③은 모두 HR 관리자(HR 마스터·최고관리자가 아닌)에 대한 제한이고,
 *   ④ 근태현황은 HR·최고관리자가 아닌 사람이 남의 근태를 직접 읽는 것에 대한 제한이다(평가자는 서버 경로로 받는다).
 */

/** 요청자의 사용자 문서(규칙의 get(users/요청자) 가 돌려줄 값) */
export const USERS = {
  hrA: { role: 'MEMBER', name: '인사팀원', organizationId: 'teamA', isHrAdmin: true, isActive: true, wasActivated: true, position: '사원' },
  hrL: { role: 'TEAM_LEAD', name: '인사팀장', organizationId: 'teamB', isHrAdmin: true, isActive: true, wasActivated: true },
  hrNoOrg: { role: 'MEMBER', name: '소속없음', isHrAdmin: true, isActive: true },
  hrNullOrg: { role: 'MEMBER', name: '소속null', organizationId: null, isHrAdmin: true, isActive: true },
  master: { role: 'TEAM_LEAD', name: '마스터', organizationId: 'teamA', isHrAdmin: true, isHrMaster: true, isActive: true },
  ceo: { role: 'CEO', name: '대표', organizationId: 'co', isActive: true },
  ceoV: { role: 'CEO', name: '조회', organizationId: 'co', isCeoViewer: true, isActive: true },
  mem: { role: 'MEMBER', name: '팀원', organizationId: 'teamA', isActive: true },
  exec: { role: 'EXECUTIVE', name: '임원', organizationId: 'divA', isActive: true },
  legacy: { role: 'HR_ADMIN', name: '구인사', organizationId: 'teamA', isActive: true },
  off: { role: 'MEMBER', name: '비활성', organizationId: 'teamA', isActive: false },
  hrOff: { role: 'MEMBER', name: '비활성인사', organizationId: 'teamA', isHrAdmin: true, isActive: false },
};

export const CASES = [];
function T(label, allowNew, allowOld, actor, method, path, before, after) {
  CASES.push({ label, new: allowNew, old: allowOld, actor, method, path, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) });
}
const U = (uid, ch = {}) => ({ ...USERS[uid], ...ch });
const without = (d, ...keys) => Object.fromEntries(Object.entries(d).filter(([k]) => !keys.includes(k)));


// ── ① 사용자 문서: HR 관리자의 본인 역할·소속 변경 ──
T('HR관리자(팀원): 본인 역할 → 임원', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { role: 'EXECUTIVE' }));
T('HR관리자(팀원): 본인 역할 → 팀장', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { role: 'TEAM_LEAD' }));
T('HR관리자(팀원): 본인 소속 → 다른 조직', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { organizationId: 'divX' }));
T('HR관리자(팀원): 본인 소속 비우기', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { organizationId: '' }));
T('HR관리자(팀장): 본인 역할 → 임원', false, true, 'hrL', 'update', 'users/hrL', U('hrL'), U('hrL', { role: 'EXECUTIVE' }));
T('HR관리자(팀장): 본인 역할·소속 동시 변경', false, true, 'hrL', 'update', 'users/hrL', U('hrL'), U('hrL', { role: 'EXECUTIVE', organizationId: 'divX' }));
T('HR관리자(소속 없음): 본인 소속 새로 넣기', false, true, 'hrNoOrg', 'update', 'users/hrNoOrg', U('hrNoOrg'), U('hrNoOrg', { organizationId: 'divX' }));
T('HR관리자: 본인 직책만 수정(역할·소속 그대로)', true, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { position: '대리', name: '인사팀원2' }));
T('HR관리자: 본인 입사일·휴직 표시 수정', true, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { hireDate: '2020-01-02', isOnLeave: true }));
T('HR관리자(소속 없음): 본인 직책 수정 + 빈 소속 동봉', true, true, 'hrNoOrg', 'update', 'users/hrNoOrg', U('hrNoOrg'), U('hrNoOrg', { position: '대리', organizationId: '' }));
// 소속 칸의 저장 모양(없음 · null · 빈 글자)이 달라도 '변경 없음'이다 — 본인 정보 수정이 엉뚱하게 거절되지 않게
T('HR관리자(소속 null): 본인 직책 수정 + 빈 소속 동봉', true, true, 'hrNullOrg', 'update', 'users/hrNullOrg', U('hrNullOrg'), U('hrNullOrg', { position: '대리', organizationId: '' }));
T('HR관리자(소속 null): 본인 직책 수정 + 소속 칸 빼고 저장', true, true, 'hrNullOrg', 'update', 'users/hrNullOrg', U('hrNullOrg'), without(U('hrNullOrg', { position: '대리' }), 'organizationId'));
T('HR관리자(소속 칸 없음): 본인 직책 수정 + 소속 null 동봉', true, true, 'hrNoOrg', 'update', 'users/hrNoOrg', U('hrNoOrg'), U('hrNoOrg', { position: '대리', organizationId: null }));
T('HR관리자(소속 null): 본인 소속 새로 넣기', false, true, 'hrNullOrg', 'update', 'users/hrNullOrg', U('hrNullOrg'), U('hrNullOrg', { organizationId: 'divX' }));
T('HR관리자(팀원): 본인 소속 비우기(null)', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { organizationId: null }));
T('HR관리자(팀원): 본인 소속 칸 지우기', false, true, 'hrA', 'update', 'users/hrA', U('hrA'), without(U('hrA'), 'organizationId'));
T('HR관리자(소속 null): 조직 생성 — 책임자 없음', true, true, 'hrNullOrg', 'create', 'organizations/new1', undefined, { name: 'C팀', type: 'TEAM', parentId: 'hqX', leaderId: null });
T('HR관리자(소속 null): 다른 조직의 책임자를 다른 사람으로', true, true, 'hrNullOrg', 'update', 'organizations/teamC', { name: 'C팀', type: 'TEAM', parentId: 'hqX', leaderId: 'leadC' }, { name: 'C팀', type: 'TEAM', parentId: 'hqX', leaderId: 'mem' });
T('HR관리자: 본인 세션 등록(본인 허용 칸)', true, true, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { activeSessionId: 's1', updatedAt: 't' }));
T('HR관리자: 다른 직원 역할 변경', true, true, 'hrA', 'update', 'users/mem', U('mem'), U('mem', { role: 'TEAM_LEAD' }));
T('HR관리자: 다른 직원 소속 이동', true, true, 'hrA', 'update', 'users/mem', U('mem'), U('mem', { organizationId: 'teamB' }));
T('HR관리자: 다른 직원을 임원으로', true, true, 'hrA', 'update', 'users/mem', U('mem'), U('mem', { role: 'EXECUTIVE', organizationId: 'divA' }));
T('HR관리자: 다른 HR관리자의 역할 변경', true, true, 'hrA', 'update', 'users/hrL', U('hrL'), U('hrL', { role: 'MEMBER' }));
T('HR관리자: 본인에게 HR 마스터 부여(종전부터 차단)', false, false, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { isHrMaster: true }));
T('HR관리자: 본인 역할 → 최고관리자(종전부터 차단)', false, false, 'hrA', 'update', 'users/hrA', U('hrA'), U('hrA', { role: 'CEO' }));
T('구 HR_ADMIN 역할 계정: 본인 역할 이관(종전부터 차단)', false, false, 'legacy', 'update', 'users/legacy', U('legacy'), U('legacy', { role: 'TEAM_LEAD', isHrAdmin: true }));
T('HR마스터: 본인 역할·소속 변경', true, true, 'master', 'update', 'users/master', U('master'), U('master', { role: 'EXECUTIVE', organizationId: 'divX' }));
T('최고관리자: 본인 소속 변경', true, true, 'ceo', 'update', 'users/ceo', U('ceo'), U('ceo', { organizationId: 'divX' }));
T('HR마스터: HR관리자의 역할·소속 변경', true, true, 'master', 'update', 'users/hrA', U('hrA'), U('hrA', { role: 'TEAM_LEAD', organizationId: 'teamB' }));
T('조회 전용 최고관리자: 본인 소속 변경(종전부터 차단)', false, false, 'ceoV', 'update', 'users/ceoV', U('ceoV'), U('ceoV', { organizationId: 'divX' }));
T('팀원: 본인 역할 변경(종전부터 차단)', false, false, 'mem', 'update', 'users/mem', U('mem'), U('mem', { role: 'EXECUTIVE' }));

// ── ② 조직: HR 관리자의 책임자 지정 ──
const ORG = (ch = {}) => ({ name: 'C팀', type: 'TEAM', parentId: 'hqX', leaderId: 'leadC', ...ch });
T('HR관리자: 조직 생성 — 책임자 본인', false, true, 'hrA', 'create', 'organizations/new1', undefined, ORG({ leaderId: 'hrA' }));
T('HR관리자: 조직 생성 — 책임자 다른 사람', true, true, 'hrA', 'create', 'organizations/new1', undefined, ORG({ leaderId: 'mem' }));
T('HR관리자: 조직 생성 — 책임자 없음(null)', true, true, 'hrA', 'create', 'organizations/new1', undefined, ORG({ leaderId: null }));
T('HR관리자: 조직 생성 — 책임자 칸 없음', true, true, 'hrA', 'create', 'organizations/new1', undefined, without(ORG(), 'leaderId'));
// 소속 조직을 지운 뒤 같은 ID 로 책임자 없이 다시 만들면 '소속 조직 책임자 비우기'와 같은 결과가 된다 → 새로 만들기도 막는다
T('HR관리자: 본인 소속 조직과 같은 ID 로 새로 만들기(책임자 없음)', false, true, 'hrA', 'create', 'organizations/teamA', undefined, ORG({ name: 'A팀', leaderId: null }));
T('HR관리자: 본인 소속 조직과 같은 ID 로 새로 만들기(책임자 다른 사람)', false, true, 'hrA', 'create', 'organizations/teamA', undefined, ORG({ name: 'A팀', leaderId: 'mem' }));
T('HR관리자(소속 없음): 조직 생성 — 책임자 없음', true, true, 'hrNoOrg', 'create', 'organizations/new1', undefined, ORG({ leaderId: null }));
T('HR관리자(소속 없음): 조직 생성 — 책임자 본인', false, true, 'hrNoOrg', 'create', 'organizations/new1', undefined, ORG({ leaderId: 'hrNoOrg' }));
T('HR마스터: 본인 소속 조직과 같은 ID 로 새로 만들기', true, true, 'master', 'create', 'organizations/teamA', undefined, ORG({ name: 'A팀', leaderId: null }));
T('최고관리자: 본인 소속 조직과 같은 ID 로 새로 만들기(책임자 본인)', true, true, 'ceo', 'create', 'organizations/co', undefined, ORG({ name: '회사', type: 'COMPANY', parentId: null, leaderId: 'ceo' }));
T('HR관리자: 본인 소속 조직 삭제(종전대로 가능 — 지우면 소속이 없어질 뿐 범위가 생기지 않는다)', true, true, 'hrA', 'delete', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }));
T('HR관리자: 다른 조직의 책임자를 본인으로', false, true, 'hrA', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'hrA' }));
T('HR관리자: 책임자 없는 다른 조직에 본인 지정', false, true, 'hrA', 'update', 'organizations/teamC', ORG({ leaderId: null }), ORG({ leaderId: 'hrA' }));
T('HR관리자: 다른 조직의 책임자를 다른 사람으로', true, true, 'hrA', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'mem' }));
T('HR관리자: 다른 조직의 책임자 비우기', true, true, 'hrA', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: null }));
T('HR관리자: 다른 조직의 상위 조직 변경(책임자 그대로)', true, true, 'hrA', 'update', 'organizations/teamC', ORG(), ORG({ parentId: 'hqY' }));
T('HR관리자: 본인 소속 조직의 책임자 비우기', false, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A팀', leaderId: null }));
T('HR관리자: 본인 소속 조직의 책임자 비우기(빈 글자)', false, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A팀', leaderId: '' }));
T('HR관리자: 본인 소속 조직의 책임자를 다른 사람으로', false, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A팀', leaderId: 'mem' }));
T('HR관리자: 책임자 없는 본인 소속 조직에 본인 지정', false, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: null }), ORG({ name: 'A팀', leaderId: 'hrA' }));
T('HR관리자: 책임자 없는 본인 소속 조직에 다른 사람 지정', false, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: null }), ORG({ name: 'A팀', leaderId: 'mem' }));
T('HR관리자: 본인 소속 조직 이름·순서만 수정(책임자 그대로)', true, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A1팀', leaderId: 'leadA', displayOrder: 3 }));
T('HR관리자: 본인 소속 조직 — 책임자 칸 없음 → null(미지정 유지)', true, true, 'hrA', 'update', 'organizations/teamA', without(ORG({ name: 'A팀' }), 'leaderId'), ORG({ name: 'A팀', leaderId: null, isEvalUnit: false }));
T('HR관리자: 본인 소속 조직 — 빈 글자 → null(미지정 유지)', true, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: '' }), ORG({ name: 'A팀', leaderId: null }));
T('HR관리자: 본인 소속 조직 보관 처리(archivedAt)', true, true, 'hrA', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A팀', leaderId: 'leadA', archivedAt: 't' }));
T('HR관리자(팀장): 본인이 책임자인 소속 팀의 다른 칸 수정', true, true, 'hrL', 'update', 'organizations/teamB', ORG({ name: 'B팀', leaderId: 'hrL' }), ORG({ name: 'B팀', leaderId: 'hrL', isSimpleEval: true }));
T('HR관리자(팀장): 본인이 책임자인 소속 팀에서 본인을 빼기', false, true, 'hrL', 'update', 'organizations/teamB', ORG({ name: 'B팀', leaderId: 'hrL' }), ORG({ name: 'B팀', leaderId: 'mem' }));
T('HR관리자(팀장): 겸직 중인 다른 조직에서 본인을 빼고 다른 사람 지정', true, true, 'hrL', 'update', 'organizations/hqB', ORG({ name: 'B본부', type: 'HEADQUARTERS', leaderId: 'hrL' }), ORG({ name: 'B본부', type: 'HEADQUARTERS', leaderId: 'mem' }));
T('HR관리자(소속 없음): 다른 조직의 책임자를 다른 사람으로', true, true, 'hrNoOrg', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'mem' }));
T('HR관리자(소속 없음): 다른 조직의 책임자를 본인으로', false, true, 'hrNoOrg', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'hrNoOrg' }));
T('HR관리자: 조직 삭제', true, true, 'hrA', 'delete', 'organizations/teamC', ORG());
T('HR마스터: 본인을 책임자로 지정', true, true, 'master', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'master' }));
T('HR마스터: 본인 소속 조직의 책임자 변경', true, true, 'master', 'update', 'organizations/teamA', ORG({ name: 'A팀', leaderId: 'leadA' }), ORG({ name: 'A팀', leaderId: null }));
T('HR마스터: 조직 생성 — 책임자 본인', true, true, 'master', 'create', 'organizations/new1', undefined, ORG({ leaderId: 'master' }));
T('최고관리자: 본인 소속 조직의 책임자를 본인으로', true, true, 'ceo', 'update', 'organizations/co', ORG({ name: '회사', type: 'COMPANY', parentId: null, leaderId: null }), ORG({ name: '회사', type: 'COMPANY', parentId: null, leaderId: 'ceo' }));
T('조회 전용 최고관리자: 조직 수정(종전부터 차단)', false, false, 'ceoV', 'update', 'organizations/teamC', ORG(), ORG({ name: 'x' }));
T('조회 전용 최고관리자: 조직 생성(종전부터 차단)', false, false, 'ceoV', 'create', 'organizations/new1', undefined, ORG());
T('팀원: 조직 수정(종전부터 차단)', false, false, 'mem', 'update', 'organizations/teamC', ORG(), ORG({ leaderId: 'mem' }));
T('임원: 조직 생성(종전부터 차단)', false, false, 'exec', 'create', 'organizations/new1', undefined, ORG({ leaderId: 'exec' }));
T('팀원: 조직 읽기', true, true, 'mem', 'get', 'organizations/teamC', ORG());
T('비로그인: 조직 읽기', false, false, null, 'get', 'organizations/teamC', ORG());

// ── ③ 초대장 목록 ──
const INV = { email: 'n@x.com', role: 'MEMBER', name: '신입', userId: 'ph1' };
T('HR관리자(팀원): 초대장 목록 조회', false, true, 'hrA', 'list', 'invitations/tok1', INV);
T('HR관리자(팀장): 초대장 목록 조회', false, true, 'hrL', 'list', 'invitations/tok1', INV);
T('구 HR_ADMIN 역할 계정: 초대장 목록 조회', false, true, 'legacy', 'list', 'invitations/tok1', INV);
T('HR마스터: 초대장 목록 조회', true, true, 'master', 'list', 'invitations/tok1', INV);
T('최고관리자: 초대장 목록 조회', true, true, 'ceo', 'list', 'invitations/tok1', INV);
T('조회 전용 최고관리자: 초대장 목록 조회(종전부터 차단)', false, false, 'ceoV', 'list', 'invitations/tok1', INV);
T('팀원: 초대장 목록 조회(종전부터 차단)', false, false, 'mem', 'list', 'invitations/tok1', INV);
T('비로그인: 초대장 목록 조회(종전부터 차단)', false, false, null, 'list', 'invitations/tok1', INV);
T('비로그인: 토큰으로 초대장 한 건 조회', true, true, null, 'get', 'invitations/tok1', INV);
T('HR관리자: 토큰으로 초대장 한 건 조회', true, true, 'hrA', 'get', 'invitations/tok1', INV);
T('HR관리자: 일반 역할 초대장 만들기', true, true, 'hrA', 'create', 'invitations/tok2', undefined, INV);
T('HR관리자: 최고관리자 초대장 만들기(종전부터 차단)', false, false, 'hrA', 'create', 'invitations/tok2', undefined, { ...INV, role: 'CEO' });
T('HR마스터: 최고관리자 초대장 만들기', true, true, 'master', 'create', 'invitations/tok2', undefined, { ...INV, role: 'CEO' });

// ── ④ 근태현황: 직접 읽기는 본인·HR(관리자·마스터)·최고관리자만 (2026-12-30) ──
//  평가자(팀장·본부장·임원)도 규칙으로는 남의 근태를 읽지 못한다 — 서버(/api/evaluation/attendance)가 평가 범위를 확인한 뒤 내려준다.
const ATT = (uid, ch = {}) => ({ userId: uid, organizationId: 'teamA', year: 2027, latenessCount: 1, absenceCount: 0, updatedBy: 'hrA', ...ch });
T('팀원: 본인 근태 한 건 읽기', true, true, 'mem', 'get', 'attendances/mem_2027', ATT('mem'));
T('팀원: 본인 근태 문서 목록 조회(문서 ID 로 판정)', true, true, 'mem', 'list', 'attendances/mem_2027', ATT('mem'));
T('팀원: 아직 없는 본인 근태 문서 읽기', true, true, 'mem', 'get', 'attendances/mem_2030');
T('팀원: 다른 사람 근태 한 건 읽기', false, true, 'mem', 'get', 'attendances/hrA_2027', ATT('hrA'));
T('팀원: 다른 사람 근태 목록 조회', false, true, 'mem', 'list', 'attendances/hrA_2027', ATT('hrA'));
T('팀원: 없는 다른 사람 근태 문서 읽기', false, true, 'mem', 'get', 'attendances/hrA_2030');
T('팀원: 본인 ID 로 시작하는 다른 사람 문서(mem_x_2027)', false, true, 'mem', 'get', 'attendances/mem_x_2027', ATT('mem_x'));
T('팀원: 본인 ID 뒤가 연도가 아닌 문서(mem_abc)', false, true, 'mem', 'get', 'attendances/mem_abc', ATT('mem'));
T('팀원: 내용은 본인 것이라고 적힌 다른 사람 ID 의 문서', false, true, 'mem', 'get', 'attendances/hrA_2027', ATT('mem'));
T('임원: 다른 사람 근태 한 건 읽기(서버 경로로만 받는다)', false, true, 'exec', 'get', 'attendances/mem_2027', ATT('mem'));
T('임원: 근태 목록 조회(서버 경로로만 받는다)', false, true, 'exec', 'list', 'attendances/mem_2027', ATT('mem'));
T('임원: 본인 근태 읽기', true, true, 'exec', 'get', 'attendances/exec_2027', ATT('exec', { organizationId: 'divA' }));
T('HR관리자(팀원): 다른 사람 근태 한 건 읽기', true, true, 'hrA', 'get', 'attendances/mem_2027', ATT('mem'));
T('HR관리자(팀원): 근태 목록 조회', true, true, 'hrA', 'list', 'attendances/mem_2027', ATT('mem'));
T('HR관리자(팀장): 근태 목록 조회', true, true, 'hrL', 'list', 'attendances/mem_2027', ATT('mem'));
T('구 HR_ADMIN 역할 계정: 근태 목록 조회', true, true, 'legacy', 'list', 'attendances/mem_2027', ATT('mem'));
T('HR마스터: 근태 목록 조회', true, true, 'master', 'list', 'attendances/mem_2027', ATT('mem'));
T('최고관리자: 근태 목록 조회', true, true, 'ceo', 'list', 'attendances/mem_2027', ATT('mem'));
T('조회 전용 최고관리자: 근태 목록 조회(읽기는 그대로)', true, true, 'ceoV', 'list', 'attendances/mem_2027', ATT('mem'));
T('비활성 계정: 본인 근태 읽기(종전부터 차단)', false, false, 'off', 'get', 'attendances/off_2027', ATT('off'));
T('비활성 HR관리자: 근태 목록 조회(종전부터 차단)', false, false, 'hrOff', 'list', 'attendances/mem_2027', ATT('mem'));
T('비로그인: 근태 한 건 읽기(종전부터 차단)', false, false, null, 'get', 'attendances/mem_2027', ATT('mem'));
T('비로그인: 근태 목록 조회(종전부터 차단)', false, false, null, 'list', 'attendances/mem_2027', ATT('mem'));
// 쓰기는 그대로 — HR 관리자와 쓰기 자격이 있는 최고관리자
T('HR관리자: 근태 새로 저장', true, true, 'hrA', 'create', 'attendances/mem_2027', undefined, ATT('mem'));
T('HR관리자: 근태 수정', true, true, 'hrA', 'update', 'attendances/mem_2027', ATT('mem'), ATT('mem', { latenessCount: 2 }));
T('HR관리자: 근태 삭제', true, true, 'hrA', 'delete', 'attendances/mem_2027', ATT('mem'));
T('최고관리자: 근태 새로 저장', true, true, 'ceo', 'create', 'attendances/mem_2027', undefined, ATT('mem'));
T('조회 전용 최고관리자: 근태 저장(종전부터 차단)', false, false, 'ceoV', 'create', 'attendances/mem_2027', undefined, ATT('mem'));
T('팀원: 본인 근태 수정(종전부터 차단)', false, false, 'mem', 'update', 'attendances/mem_2027', ATT('mem'), ATT('mem', { latenessCount: 0 }));
T('팀원: 본인 근태 새로 만들기(종전부터 차단)', false, false, 'mem', 'create', 'attendances/mem_2030', undefined, ATT('mem', { year: 2030 }));
T('임원: 근태 저장(종전부터 차단)', false, false, 'exec', 'create', 'attendances/mem_2027', undefined, ATT('mem'));
T('비활성 HR관리자: 근태 저장(종전부터 차단)', false, false, 'hrOff', 'create', 'attendances/mem_2027', undefined, ATT('mem'));
