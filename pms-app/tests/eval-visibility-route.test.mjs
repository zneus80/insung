/**
 * 표준 평가의 읽기 경로를 역할별로 불러 보는 가시성 점검 (CLAUDE.md 6-1 「인사평가 결과 가시성 원칙」)
 *   · /api/evaluation/individual — 개인평가(1차 추천 · 본부장 2차 의견 · 배정/확정 등급)
 *   · /api/evaluation/org-grade  — 조직평가등급, 배분표(kind: 'quotas')
 *   · /api/evaluation/forms      — 자기평가 · 육성면담서 · 연말평가
 *
 * 에뮬레이터 없이 메모리 안의 시험용 Firestore(tests/helpers/fake-admin.mjs)로 서버 경로를 그대로 부른다.
 *   npx vitest run tests/eval-visibility-route.test.mjs
 *
 * 조직: 회사 ─ A부문(임원 execA · 차순위 임원 execSub)
 *              ├ A본부(본부장 hqHead) ─ A1팀(팀장 leadA1 · 팀원 a1 a2) · A2팀(팀장 leadA2 · 팀원 a3 · HR 관리자 admin)
 *              └ A3팀(팀장 leadA3 · 팀원 a4) — 본부 없이 부문 직속
 *            └ B부문(임원 execB) ─ B1팀(팀장 leadB1[HR 관리자] · 팀원 b1 · HR 마스터 master)
 * 의견·등급에는 사람마다 다른 표식을 넣어, 응답 본문에 그 표식이 있는지로 새는지를 본다.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('firebase-admin/app', async () => (await import('./helpers/fake-admin.mjs')).appModule);
vi.mock('firebase-admin/firestore', async () => (await import('./helpers/fake-admin.mjs')).firestoreModule);
vi.mock('firebase-admin/auth', async () => (await import('./helpers/fake-admin.mjs')).authModule);

import { resetStore, seed } from './helpers/fake-admin.mjs';
import { POST as individualPOST } from '../src/app/api/evaluation/individual/route.ts';
import { POST as orgGradePOST } from '../src/app/api/evaluation/org-grade/route.ts';
import { POST as formsPOST } from '../src/app/api/evaluation/forms/route.ts';

const YEAR = 2027;

const ORG = {
  co: { name: '회사', type: 'COMPANY', parentId: null, leaderId: 'ceo' },
  divA: { name: 'A부문', type: 'DIVISION', parentId: 'co', leaderId: 'execA' },
  hqA: { name: 'A본부', type: 'HEADQUARTERS', parentId: 'divA', leaderId: 'hqHead' },
  teamA1: { name: 'A1팀', type: 'TEAM', parentId: 'hqA', leaderId: 'leadA1' },
  teamA2: { name: 'A2팀', type: 'TEAM', parentId: 'hqA', leaderId: 'leadA2' },
  teamA3: { name: 'A3팀', type: 'TEAM', parentId: 'divA', leaderId: 'leadA3' },
  divB: { name: 'B부문', type: 'DIVISION', parentId: 'co', leaderId: 'execB' },
  teamB1: { name: 'B1팀', type: 'TEAM', parentId: 'divB', leaderId: 'leadB1' },
};
const USER = {
  ceo: { role: 'CEO', organizationId: 'co' },
  viewer: { role: 'CEO', organizationId: 'co', isCeoViewer: true },
  execA: { role: 'EXECUTIVE', organizationId: 'divA' },
  execSub: { role: 'EXECUTIVE', organizationId: 'divA' },
  hqHead: { role: 'TEAM_LEAD', organizationId: 'hqA' },
  leadA1: { role: 'TEAM_LEAD', organizationId: 'teamA1' },
  leadA2: { role: 'TEAM_LEAD', organizationId: 'teamA2' },
  leadA3: { role: 'TEAM_LEAD', organizationId: 'teamA3' },
  a1: { role: 'MEMBER', organizationId: 'teamA1' },
  a2: { role: 'MEMBER', organizationId: 'teamA1' },
  a3: { role: 'MEMBER', organizationId: 'teamA2' },
  a4: { role: 'MEMBER', organizationId: 'teamA3' },
  admin: { role: 'MEMBER', organizationId: 'teamA2', isHrAdmin: true },
  execB: { role: 'EXECUTIVE', organizationId: 'divB' },
  leadB1: { role: 'TEAM_LEAD', organizationId: 'teamB1', isHrAdmin: true },
  b1: { role: 'MEMBER', organizationId: 'teamB1' },
  master: { role: 'MEMBER', organizationId: 'teamB1', isHrAdmin: true, isHrMaster: true },
};
const EVERYONE = Object.keys(USER);
const ALL_ACCESS = ['master', 'ceo', 'viewer'];

/** 사람별 표식 — 1차 추천 의견 · 본부장 2차 의견 · 임원 의견 */
const L = uid => `LEADC-${uid}-`;
const H = uid => `HQC-${uid}-`;
const X = uid => `EXECC-${uid}-`;

/** 개인평가 문서. stage: 'final'(최종 확정) · 'assigned'(등급 배정만, 확정 전) · 'lead'(1차 추천까지) */
function evalDoc(uid, { stage = 'final', hq = true, lead = true } = {}) {
  const d = { userId: uid, organizationId: USER[uid].organizationId, cycleYear: YEAR };
  if (lead) Object.assign(d, { leadGrade: 'B', leadComment: L(uid), leadSubmittedBy: 'someLead' });
  if (hq) Object.assign(d, { hqGrade: 'A', hqComment: H(uid), hqReviewedBy: 'hqHead' });
  if (stage === 'final') Object.assign(d, { execGrade: 'S', execComment: X(uid), execConfirmedBy: 'execA', status: 'EXEC_CONFIRMED' });
  else if (stage === 'assigned') Object.assign(d, { execGrade: 'S', execComment: X(uid), status: hq ? 'HQ_REVIEWED' : 'LEAD_REVIEWED' });
  else d.status = 'LEAD_REVIEWED';
  return d;
}
const EVALS = {
  a1: evalDoc('a1'),
  a2: evalDoc('a2', { stage: 'assigned' }),
  a3: evalDoc('a3'),
  a4: evalDoc('a4', { hq: false }),
  admin: evalDoc('admin'),
  leadA1: evalDoc('leadA1', { lead: false }),
  leadA2: evalDoc('leadA2', { lead: false }),
  leadA3: evalDoc('leadA3', { lead: false, hq: false }),
  hqHead: evalDoc('hqHead', { lead: false, hq: false }),
  b1: evalDoc('b1', { hq: false }),
  leadB1: evalDoc('leadB1', { lead: false, hq: false }),
  master: evalDoc('master', { hq: false }),
};
const SUBJECTS = Object.keys(EVALS);

function seedAll({ published = false, orgPublished = false } = {}) {
  resetStore();
  seed('systemSettings', 'global', { activeYear: YEAR, lockedYears: [] });
  Object.entries(ORG).forEach(([id, o]) => seed('organizations', id, o));
  Object.entries(USER).forEach(([id, u]) => seed('users', id, { isActive: true, name: id, ...u }));
  Object.entries(EVALS).forEach(([uid, d]) => seed('individualEvaluations', `ev_${uid}`, d));
  seed('evaluationPeriods', String(YEAR), { year: YEAR, isPublished: published });
  if (orgPublished) seed('orgEvalPublish', String(YEAR), { published: true });
  // 조직평가 · 배분표
  seed('orgEvaluations', `divA_${YEAR}`, { organizationId: 'divA', cycleYear: YEAR, grade: 'A', status: 'APPROVED', comment: 'ORGC-divA-' });
  seed('orgEvaluations', `divB_${YEAR}`, { organizationId: 'divB', cycleYear: YEAR, grade: 'C', status: 'APPROVED', comment: 'ORGC-divB-' });
  seed('orgEvaluations', `hqA_${YEAR}`, { organizationId: 'hqA', cycleYear: YEAR, grade: 'B', status: 'DRAFT', comment: 'ORGC-hqA-' });
  seed('divisionGradeQuotas', `divA_${YEAR}`, { organizationId: 'divA', cycleYear: YEAR, orgGrade: 'A', totalMembers: 9, quotaA: 2, quotaB: 5, quotaC: 2, quotaD: 0, quotaE: 0, status: 'CONFIRMED' });
  seed('divisionGradeQuotas', `divB_${YEAR}`, { organizationId: 'divB', cycleYear: YEAR, orgGrade: 'C', totalMembers: 3, quotaA: 0, quotaB: 1, quotaC: 2, quotaD: 0, quotaE: 0, status: 'CONFIRMED' });
  // 자기평가 · 육성면담서 · 연말평가 (본문에 사람별 표식)
  for (const uid of ['a1', 'a3', 'a4', 'b1', 'leadA1', 'hqHead']) {
    const base = { userId: uid, organizationId: USER[uid].organizationId, cycleYear: YEAR, status: 'SUBMITTED' };
    seed('selfEvaluations', `${uid}_${YEAR}`, { ...base, goalEvals: [{ comment: `SELF-${uid}-` }] });
    seed('mentoringForms', `${uid}_${YEAR}`, { ...base, selfOpinion: `MENT-${uid}-` });
    seed('yearEndEvals', `${uid}_${YEAR}`, { ...base, taskSummaries: [{ summary: `YEE-${uid}-` }] });
  }
}

const mkReq = (uid, body) => ({
  headers: { get: k => (k.toLowerCase() === 'authorization' && uid ? `Bearer ${uid}` : null) },
  json: async () => body,
});
const call = async (POST, uid, body) => {
  const res = await POST(mkReq(uid, body));
  return { status: res.status, body: await res.json() };
};
const ind = (uid, body) => call(individualPOST, uid, { year: YEAR, ...body });
const indAll = async uid => (await ind(uid, { mode: 'all' })).body.evals ?? [];
const indOf = async (uid, target) => (await ind(uid, { mode: 'single', userId: target })).body.evals ?? [];
const indOrg = async (uid, orgId) => (await ind(uid, { mode: 'org', orgId })).body.evals ?? [];
const who = list => list.map(e => e.userId).sort();
const text = v => JSON.stringify(v);
/** 응답에 어떤 사람의 어떤 표식이 들어 있는지 — { lead:[], hq:[], exec:[] } */
function marks(v) {
  const s = text(v);
  const pick = f => SUBJECTS.filter(u => s.includes(f(u))).sort();
  return { lead: pick(L), hq: pick(H), exec: pick(X) };
}
const hasGradeKey = (e, keys) => keys.filter(k => e[k] !== undefined);

const DIV_A_PEOPLE = ['a1', 'a2', 'a3', 'a4', 'admin', 'hqHead', 'leadA1', 'leadA2', 'leadA3'];
const HQ_A_PEOPLE = ['a1', 'a2', 'a3', 'admin', 'hqHead', 'leadA1', 'leadA2'];
const DIV_B_PEOPLE = ['b1', 'leadB1', 'master'];

describe('개인평가 읽기 — 누구의 문서가 내려가는가 (mode: all)', () => {
  beforeEach(() => seedAll());

  it('HR 마스터 · 최고관리자 · 조회 권한 계정은 전원', async () => {
    for (const uid of ALL_ACCESS) expect(who(await indAll(uid))).toEqual([...SUBJECTS].sort());
  });

  it('팀원은 본인 문서만', async () => {
    for (const uid of ['a1', 'a2', 'a3', 'a4', 'b1']) expect(who(await indAll(uid))).toEqual([uid]);
  });

  it('HR 관리자(마스터 아님)는 HR 권한으로 더 보지 못한다 — 팀원이면 본인만, 팀장이면 자기 팀만', async () => {
    expect(who(await indAll('admin'))).toEqual(['admin']);
    expect(who(await indAll('leadB1'))).toEqual(DIV_B_PEOPLE);
  });

  it('일반 팀장은 자기 팀만(다른 팀 · 본부장 · 임원 문서는 없다)', async () => {
    expect(who(await indAll('leadA1'))).toEqual(['a1', 'a2', 'leadA1']);
    expect(who(await indAll('leadA2'))).toEqual(['a3', 'admin', 'leadA2']);
    expect(who(await indAll('leadA3'))).toEqual(['a4', 'leadA3']);
  });

  it('본부장은 본부 산하만(같은 부문의 본부 밖 팀은 없다)', async () => {
    expect(who(await indAll('hqHead'))).toEqual(HQ_A_PEOPLE);
  });

  it('임원은 맡은 부문만(다른 부문은 없다) — 차순위 임원도 소속 부문만', async () => {
    expect(who(await indAll('execA'))).toEqual(DIV_A_PEOPLE);
    expect(who(await indAll('execSub'))).toEqual(DIV_A_PEOPLE);
    expect(who(await indAll('execB'))).toEqual(DIV_B_PEOPLE);
  });

  it('한 사람 · 한 조직을 지정해 불러도 범위 밖은 빈 결과다', async () => {
    // 팀원 → 동료 · 팀장 · 다른 팀
    for (const t of ['a2', 'leadA1', 'a3', 'b1', 'hqHead']) expect(await indOf('a1', t)).toEqual([]);
    for (const o of ['teamA1', 'teamA2', 'hqA', 'divA', 'divB']) expect(await indOrg('a1', o)).toEqual([]);
    // 팀장 → 다른 팀 · 본부장 · 다른 부문
    for (const t of ['a3', 'a4', 'leadA2', 'hqHead', 'b1']) expect(await indOf('leadA1', t)).toEqual([]);
    for (const o of ['teamA2', 'teamA3', 'hqA', 'divA', 'teamB1']) expect(await indOrg('leadA1', o)).toEqual([]);
    // 본부장 → 본부 밖 팀 · 다른 부문
    for (const t of ['a4', 'leadA3', 'b1']) expect(await indOf('hqHead', t)).toEqual([]);
    // 임원 → 다른 부문
    for (const t of ['b1', 'leadB1', 'master']) expect(await indOf('execA', t)).toEqual([]);
    expect(await indOrg('execA', 'teamB1')).toEqual([]);
    // HR 관리자(팀원) → 누구든
    for (const t of ['a3', 'leadA2', 'b1']) expect(await indOf('admin', t)).toEqual([]);
  });
});

describe('개인평가 읽기 — 공개 전에 어떤 칸이 내려가는가', () => {
  beforeEach(() => seedAll({ published: false }));

  it('본인 문서에는 등급 · 의견 · 확정자가 하나도 없다(상태만)', async () => {
    for (const uid of SUBJECTS.filter(u => !ALL_ACCESS.includes(u))) {
      const [own] = await indOf(uid, uid);
      expect(marks(own)).toEqual({ lead: [], hq: [], exec: [] });
      expect(hasGradeKey(own, ['leadGrade', 'hqGrade', 'execGrade', 'leadComment', 'hqComment', 'execComment',
        'leadSubmittedBy', 'hqReviewedBy', 'execConfirmedBy', 'unitConfirmedBy', 'reviseComment'])).toEqual([]);
      expect(Object.keys(own).sort()).toEqual(['createdAt', 'cycleYear', 'id', 'organizationId', 'status', 'updatedAt', 'userId']);
    }
  });

  it('목록 안에 섞여 내려가는 본인 문서도 똑같이 가린다', async () => {
    for (const uid of ['leadA1', 'hqHead', 'leadB1', 'admin']) {
      const own = (await indAll(uid)).find(e => e.userId === uid);
      expect(Object.keys(own).sort()).toEqual(['createdAt', 'cycleYear', 'id', 'organizationId', 'status', 'updatedAt', 'userId']);
    }
  });

  it('일반 팀장은 팀원의 1차 추천만 본다 — 본부장 2차 의견과 임원 배정 · 확정 등급은 없다', async () => {
    const list = await indAll('leadA1');
    expect(marks(list)).toEqual({ lead: ['a1', 'a2'], hq: [], exec: [] });
    for (const e of list) expect(hasGradeKey(e, ['hqGrade', 'hqComment', 'hqReviewedBy', 'execGrade', 'execComment', 'execConfirmedBy'])).toEqual([]);
  });

  it('본부장은 본부 산하의 1차 추천과 2차 의견까지 — 임원 배정 · 확정 등급은 없다', async () => {
    const list = await indAll('hqHead');
    expect(marks(list)).toEqual({ lead: ['a1', 'a2', 'a3', 'admin'], hq: ['a1', 'a2', 'a3', 'admin', 'leadA1', 'leadA2'], exec: [] });
    for (const e of list) expect(hasGradeKey(e, ['execGrade', 'execComment', 'execConfirmedBy'])).toEqual([]);
  });

  it('차순위 임원은 확정자가 아니다 — 2차 의견과 배정 · 확정 등급을 받지 못한다', async () => {
    const list = await indAll('execSub');
    expect(marks(list)).toEqual({ lead: ['a1', 'a2', 'a3', 'a4', 'admin'], hq: [], exec: [] });
  });

  it('부문의 등급 확정자(임원)는 맡은 부문 전부를 본다', async () => {
    const list = await indAll('execA');
    expect(marks(list)).toEqual({
      lead: ['a1', 'a2', 'a3', 'a4', 'admin'],
      hq: ['a1', 'a2', 'a3', 'admin', 'leadA1', 'leadA2'],
      exec: DIV_A_PEOPLE,
    });
    expect(marks(await indAll('execB'))).toEqual({ lead: ['b1', 'master'], hq: [], exec: DIV_B_PEOPLE });
  });

  it('HR 마스터 · 최고관리자 · 조회 권한 계정은 가리지 않는다', async () => {
    for (const uid of ALL_ACCESS) expect(marks(await indAll(uid)).exec).toEqual([...SUBJECTS].sort());
  });
});

describe('개인평가 읽기 — 개인평가결과 공개 뒤', () => {
  beforeEach(() => seedAll({ published: true }));

  it('본인은 최종 확정된 등급 · 의견만 받는다(1차 · 2차는 공개 뒤에도 없다)', async () => {
    const [own] = await indOf('a1', 'a1');
    expect(marks(own)).toEqual({ lead: [], hq: [], exec: ['a1'] });
    expect(own.execGrade).toBe('S');
    expect(hasGradeKey(own, ['leadGrade', 'hqGrade', 'leadComment', 'hqComment', 'execConfirmedBy', 'hqReviewedBy'])).toEqual([]);
  });

  it('배정만 되고 확정되지 않은 등급은 공개 뒤에도 본인에게 가지 않는다', async () => {
    const [own] = await indOf('a2', 'a2');
    expect(marks(own)).toEqual({ lead: [], hq: [], exec: [] });
    expect(own.execGrade).toBeUndefined();
  });

  it('팀장은 팀원의 최종 등급 · 의견을 본다 — 확정 전인 사람 것과 본부장 2차 의견은 여전히 없다', async () => {
    const list = await indAll('leadA1');
    expect(marks(list)).toEqual({ lead: ['a1', 'a2'], hq: [], exec: ['a1', 'leadA1'] });
    const own = list.find(e => e.userId === 'leadA1');
    expect(hasGradeKey(own, ['hqGrade', 'hqComment', 'leadGrade'])).toEqual([]);
  });

  it('공개 뒤에도 범위는 그대로다(다른 팀 · 다른 부문은 없다)', async () => {
    expect(who(await indAll('a1'))).toEqual(['a1']);
    expect(who(await indAll('leadA1'))).toEqual(['a1', 'a2', 'leadA1']);
    expect(who(await indAll('admin'))).toEqual(['admin']);
    expect(await indOf('leadA1', 'a3')).toEqual([]);
    expect(await indOf('execA', 'b1')).toEqual([]);
  });
});

describe('조직평가등급 · 배분표 읽기', () => {
  const grades = async uid => ((await call(orgGradePOST, uid, { year: YEAR })).body.evals ?? []).map(e => e.organizationId).sort();
  const quotas = async uid => ((await call(orgGradePOST, uid, { year: YEAR, kind: 'quotas' })).body.quotas ?? []).map(q => q.organizationId).sort();

  it('조직평가결과 공개 전에는 HR 마스터 · 최고관리자(조회 계정 포함) 말고 아무도 조직 등급을 받지 못한다', async () => {
    seedAll({ orgPublished: false });
    for (const uid of EVERYONE.filter(u => !ALL_ACCESS.includes(u))) expect(await grades(uid)).toEqual([]);
    for (const uid of ALL_ACCESS) expect(await grades(uid)).toEqual(['divA', 'divB', 'hqA']);
  });

  it('공개 뒤에는 본인 소속 부문의 확정된 등급만(다른 부문 · 확정 전 등급은 없다)', async () => {
    seedAll({ orgPublished: true });
    for (const uid of ['a1', 'a4', 'admin', 'leadA1', 'hqHead', 'execA', 'execSub']) expect(await grades(uid)).toEqual(['divA']);
    for (const uid of ['b1', 'leadB1', 'execB']) expect(await grades(uid)).toEqual(['divB']);
    const body = (await call(orgGradePOST, 'a1', { year: YEAR })).body;
    expect(text(body)).not.toContain('ORGC-divB-');
    expect(text(body)).not.toContain('ORGC-hqA-');
  });

  it('배분표는 의견을 쓰는 팀장 · 임원에게 자기 부문 것만 — 팀원과 HR 관리자(팀원)는 받지 못한다', async () => {
    seedAll();
    for (const uid of ['a1', 'a2', 'a3', 'a4', 'b1', 'admin']) expect(await quotas(uid)).toEqual([]);
    for (const uid of ['leadA1', 'leadA2', 'leadA3', 'hqHead', 'execA', 'execSub']) expect(await quotas(uid)).toEqual(['divA']);
    for (const uid of ['leadB1', 'execB']) expect(await quotas(uid)).toEqual(['divB']);
    for (const uid of ALL_ACCESS) expect(await quotas(uid)).toEqual(['divA', 'divB']);
  });
});

describe('자기평가 · 육성면담서 · 연말평가 읽기', () => {
  beforeEach(() => seedAll());
  const TARGETS = ['a1', 'a3', 'a4', 'b1', 'leadA1', 'hqHead'];
  const MARK = { selfEvaluations: 'SELF', mentoringForms: 'MENT', yearEndEvals: 'YEE' };
  /** 한 사람씩 불러 받아 낸 사람 목록 */
  async function readable(uid, collection) {
    const out = [];
    for (const t of TARGETS) {
      const r = await call(formsPOST, uid, { collection, mode: 'single', userId: t, year: YEAR });
      if ((r.body.docs ?? []).length > 0) { expect(text(r.body)).toContain(`${MARK[collection]}-${t}-`); out.push(t); }
    }
    return out.sort();
  }
  /** 여러 사람을 한꺼번에 불러 받아 낸 사람 목록 */
  const readableBulk = async (uid, collection) =>
    ((await call(formsPOST, uid, { collection, mode: 'byUsers', userIds: TARGETS, year: YEAR })).body.docs ?? []).map(d => d.userId).sort();

  const EXPECT = {
    a1: ['a1'], a2: [], b1: ['b1'],
    leadA1: ['a1', 'leadA1'],
    leadA2: ['a3'],
    leadA3: ['a4'],
    hqHead: ['a1', 'a3', 'hqHead', 'leadA1'],
    execA: ['a1', 'a3', 'a4', 'hqHead', 'leadA1'],
    execSub: ['a1', 'a3', 'a4', 'hqHead', 'leadA1'],
    execB: ['b1'],
  };

  it('자기평가 · 연말평가는 본인과 맡은 조직의 평가자만', async () => {
    for (const collection of ['selfEvaluations', 'yearEndEvals']) {
      for (const [uid, expected] of Object.entries(EXPECT)) {
        expect([uid, await readable(uid, collection)]).toEqual([uid, expected]);
        expect([uid, await readableBulk(uid, collection)]).toEqual([uid, expected]);
      }
    }
  });

  it('HR 관리자(마스터 아님)는 자기평가 · 연말평가를 HR 권한으로 보지 못한다', async () => {
    for (const collection of ['selfEvaluations', 'yearEndEvals']) {
      expect(await readable('admin', collection)).toEqual([]);          // 팀원인 HR 관리자: 아무도
      expect(await readableBulk('admin', collection)).toEqual([]);
      expect(await readable('leadB1', collection)).toEqual(['b1']);     // 팀장인 HR 관리자: 자기 팀만
    }
  });

  it('육성면담서는 본인 · 맡은 조직의 평가자 · HR 관리자 · HR 마스터 · 최고관리자', async () => {
    for (const [uid, expected] of Object.entries(EXPECT)) expect([uid, await readable(uid, 'mentoringForms')]).toEqual([uid, expected]);
    for (const uid of ['admin', 'leadB1', ...ALL_ACCESS]) expect(await readable(uid, 'mentoringForms')).toEqual([...TARGETS].sort());
  });

  it('HR 마스터 · 최고관리자 · 조회 권한 계정은 세 자료 모두 전원', async () => {
    for (const collection of Object.keys(MARK)) {
      for (const uid of ALL_ACCESS) expect(await readableBulk(uid, collection)).toEqual([...TARGETS].sort());
    }
  });

  it('정해진 세 자료 말고 다른 컬렉션은 이 경로로 읽을 수 없다', async () => {
    for (const collection of ['individualEvaluations', 'orgEvaluations', 'users', 'simpleEvalSheets', 'backups']) {
      const r = await call(formsPOST, 'master', { collection, mode: 'single', userId: 'a1', year: YEAR });
      expect(r.status).toBe(400);
    }
  });
});

describe('로그인 · 재직 확인', () => {
  beforeEach(() => seedAll({ published: true, orgPublished: true }));
  const ROUTES = [
    [individualPOST, { year: YEAR, mode: 'all' }],
    [orgGradePOST, { year: YEAR }],
    [orgGradePOST, { year: YEAR, kind: 'quotas' }],
    [formsPOST, { year: YEAR, collection: 'mentoringForms', mode: 'single', userId: 'a1' }],
  ];

  it('로그인 표시가 없으면 401', async () => {
    for (const [POST, body] of ROUTES) expect((await call(POST, null, body)).status).toBe(401);
  });

  it('비활성 계정과 직원 정보가 없는 계정은 403 — 최고관리자 · HR 마스터였더라도', async () => {
    seed('users', 'ceo', { isActive: false, name: 'ceo', ...USER.ceo });
    seed('users', 'master', { isActive: false, name: 'master', ...USER.master });
    for (const [POST, body] of ROUTES) {
      for (const uid of ['ceo', 'master', 'stranger']) {
        const r = await call(POST, uid, body);
        expect([uid, r.status]).toEqual([uid, 403]);
        expect(text(r.body)).not.toMatch(/LEADC-|HQC-|EXECC-|ORGC-|MENT-/);
      }
    }
  });
});
