/**
 * 근태현황(attendances)이 백업 대상과 사용자 삭제 시 정리 대상에 들어 있는지 확인한다(2026-12-30 개발자 결정).
 * 종전에는 둘 다 빠져 있어, 백업으로 복원해도 근태는 돌아오지 않았고 삭제된 계정의 근태 문서는 그대로 남았다.
 *
 *   ① 전체 스냅샷 백업에 근태가 실린다(건수 통계 포함). 그 백업으로 복원하면 근태가 백업 시점으로 돌아온다.
 *   ② 이 변경 전에 만든 백업(근태가 들어 있지 않은 파일)으로 복원하면 근태는 건드리지 않는다 — 복원은 백업에 든 컬렉션만 덮어쓴다.
 *   ③ 사용자를 삭제하면 그 사람의 근태(모든 연도)가 삭제 전 보관 문서에 담긴 뒤 지워진다. 다른 사람의 근태는 그대로다.
 *   ④ 백업 Excel 의 '근태현황' 시트 줄.
 *
 * 에뮬레이터 없이 메모리 안의 시험용 Firestore(tests/helpers/fake-admin.mjs)로 서버 경로를 그대로 부른다.
 * 백업 파일 저장소(Storage)도 메모리에 담는다.
 *   npx vitest run tests/attendance-backup.test.mjs
 */
import { describe, it, expect, vi } from 'vitest';

/** 백업 파일 저장소 대역 — 경로 → 저장된 글자 */
const { files } = vi.hoisted(() => ({ files: new Map() }));

vi.mock('firebase-admin/app', async () => (await import('./helpers/fake-admin.mjs')).appModule);
vi.mock('firebase-admin/firestore', async () => (await import('./helpers/fake-admin.mjs')).firestoreModule);
vi.mock('firebase-admin/auth', async () => (await import('./helpers/fake-admin.mjs')).authModule);
vi.mock('firebase-admin/storage', () => ({
  getStorage: () => ({
    bucket: () => ({
      file: path => ({
        save: async content => { files.set(path, String(content)); },
        exists: async () => [files.has(path)],
        download: async () => [Buffer.from(files.get(path), 'utf8')],
      }),
    }),
  }),
}));
// 자동 백업(Cloud Scheduler)의 토큰 확인은 이 시험의 대상이 아니다 — 바깥으로 나가는 요청이 없게 막아 둔다
vi.mock('../src/lib/scheduler-auth.ts', () => ({ verifySchedulerOidc: async () => false }));

import { resetStore, seed, unseed, read, readAll, seedAuthUser, hasAuthUser, Timestamp } from './helpers/fake-admin.mjs';
import { POST as snapshotPOST } from '../src/app/api/admin/backup/snapshot/route.ts';
import { POST as restorePOST } from '../src/app/api/admin/backup/restore/route.ts';
import { POST as deleteUserPOST } from '../src/app/api/admin/delete-user/route.ts';
import { attendanceSheetRows } from '../src/lib/backup-sheets.ts';

const YEAR = 2027;

/** 회사 ─ A팀(팀장 leadA · 팀원 a1 a2) · HR 마스터 master · HR 관리자 admin */
function seedBase() {
  resetStore();
  files.clear();
  seed('systemSettings', 'global', { activeYear: YEAR });
  seed('organizations', 'co', { name: '회사', type: 'COMPANY', parentId: null, leaderId: null });
  seed('organizations', 'teamA', { name: 'A팀', type: 'TEAM', parentId: 'co', leaderId: 'leadA' });
  const users = {
    master: { role: 'MEMBER', organizationId: 'co', isHrAdmin: true, isHrMaster: true },
    admin: { role: 'MEMBER', organizationId: 'co', isHrAdmin: true },
    leadA: { role: 'TEAM_LEAD', organizationId: 'teamA' },
    a1: { role: 'MEMBER', organizationId: 'teamA' },
    a2: { role: 'MEMBER', organizationId: 'teamA' },
  };
  Object.entries(users).forEach(([id, u]) => seed('users', id, { isActive: true, name: `이름-${id}`, email: `${id}@example.test`, ...u }));
}

/** 근태 문서 — 화면의 저장(lib/firestore.ts upsertAttendance)이 남기는 모양 그대로 */
const att = (userId, year, latenessCount, absenceCount, at = Timestamp.now()) => ({
  userId, year, organizationId: 'teamA', latenessCount, absenceCount, updatedBy: 'master', updatedAt: at,
});
const seedAtt = (userId, year, late, absent, at) => seed('attendances', `${userId}_${year}`, att(userId, year, late, absent, at));
/** 지금 저장된 근태 — [문서 id, 지각, 결근] 을 id 순으로 */
const attNow = () => readAll('attendances').map(d => [d.id, d.latenessCount, d.absenceCount]).sort((x, y) => x[0].localeCompare(y[0]));

const mkReq = (uid, body) => ({
  headers: { get: k => (k.toLowerCase() === 'authorization' && uid ? `Bearer ${uid}` : null) },
  json: async () => body,
  url: 'http://localhost/api/x',
});
const call = async (handler, uid, body) => {
  const res = await handler(mkReq(uid, body));
  return { status: res.status, body: await res.json() };
};

// ────────────────────────────────────────────────────────────────────────────
describe('① 전체 스냅샷 백업에 근태가 실리고, 그 백업으로 복원하면 근태가 돌아온다', () => {
  it('백업 파일·건수 통계에 근태가 들어 있다', async () => {
    seedBase();
    const at = Timestamp.fromDate(new Date('2027-03-02T01:30:00.000Z'));
    seedAtt('a1', YEAR, 3, 1, at);
    seedAtt('a1', YEAR - 1, 0, 2);
    seedAtt('a2', YEAR, 5, 0);

    const r = await call(snapshotPOST, 'master', {});
    expect(r.status).toBe(200);
    expect(r.body.stats.attendances).toBe(3);
    // 백업 목록 문서의 통계와 감사 로그
    expect(read('backups', r.body.backupId).stats.all.attendances).toBe(3);
    expect(readAll('auditLogs').map(l => l.action)).toEqual(['BACKUP_CREATE']);

    // 저장된 파일 — 근태 문서가 문서 id 와 함께 통째로 실린다(입력 시각은 { __ts } 로)
    const saved = JSON.parse(files.get(r.body.storagePath));
    expect(saved.collections).toContain('attendances');
    expect(saved.stats.attendances).toBe(3);
    expect(saved.data.attendances.map(d => d.id).sort()).toEqual([`a1_${YEAR - 1}`, `a1_${YEAR}`, `a2_${YEAR}`]);
    expect(saved.data.attendances.find(d => d.id === `a1_${YEAR}`).data).toEqual({
      userId: 'a1', year: YEAR, organizationId: 'teamA', latenessCount: 3, absenceCount: 1, updatedBy: 'master',
      updatedAt: { __ts: '2027-03-02T01:30:00.000Z' },
    });

    // 백업 Excel 의 '근태현황' 시트 — 화면(admin/backup)이 파일을 푸는 방식 그대로 줄을 만든다
    const collMap = Object.fromEntries(saved.collections.map(name => [name, (saved.data[name] ?? []).map(doc => ({ id: doc.id, ...doc.data }))]));
    const userMap = Object.fromEntries(collMap.users.map(u => [u.id, u.name]));
    const orgMap = Object.fromEntries(collMap.organizations.map(o => [o.id, o.name]));
    const fmtDate = v => (v && typeof v === 'object' && '__ts' in v ? v.__ts.slice(0, 10) : '');
    const rows = attendanceSheetRows(collMap.attendances, userMap, orgMap, fmtDate);
    expect(rows.find(x => x['대상자'] === '이름-a1' && x['연도'] === YEAR)).toEqual({
      '대상자': '이름-a1', '연도': YEAR, '소속': 'A팀', '지각 횟수': 3, '결근 횟수': 1, '입력자': '이름-master', '입력일': '2027-03-02',
    });
    expect(rows).toHaveLength(3);
  });

  it('복원하면 백업 뒤의 근태 수정·추가·삭제가 모두 백업 시점으로 돌아간다(입력 시각 포함)', async () => {
    seedBase();
    const at = Timestamp.fromDate(new Date('2027-03-02T01:30:00.000Z'));
    seedAtt('a1', YEAR, 3, 1, at);
    seedAtt('a1', YEAR - 1, 0, 2);
    seedAtt('a2', YEAR, 5, 0);
    const before = attNow();
    const { body: made } = await call(snapshotPOST, 'master', {});

    // 백업 뒤: 한 건은 값이 바뀌고, 한 건은 새로 생기고, 한 건은 지워졌다
    seedAtt('a1', YEAR, 9, 9);
    seedAtt('leadA', YEAR, 1, 1);
    unseed('attendances', `a2_${YEAR}`);
    expect(attNow()).not.toEqual(before);

    const r = await call(restorePOST, 'master', { backupId: made.backupId, confirmText: 'RESTORE' });
    expect(r.status).toBe(200);
    expect(r.body.deleted.attendances).toBe(3);   // 복원 직전에 있던 3건(바뀐 것·새로 생긴 것 포함)을 지우고
    expect(r.body.written.attendances).toBe(3);   // 백업의 3건을 다시 쓴다
    expect(attNow()).toEqual(before);
    // 입력 시각은 글자가 아니라 시각 값으로 되살아난다 — 화면·서버가 그대로 읽는다
    const restored = read('attendances', `a1_${YEAR}`);
    expect(restored.updatedAt).toBeInstanceOf(Timestamp);
    expect(restored.updatedAt.toMillis()).toBe(at.toMillis());
    expect(restored).toMatchObject({ userId: 'a1', year: YEAR, organizationId: 'teamA', updatedBy: 'master' });
  });

  it('HR 마스터가 아니면 백업을 만들 수 없다(종전과 같다) — 파일도 목록도 생기지 않는다', async () => {
    seedBase();
    seedAtt('a1', YEAR, 3, 1);
    for (const uid of ['admin', 'leadA', 'a1']) {
      expect([uid, (await call(snapshotPOST, uid, {})).status]).toEqual([uid, 403]);
    }
    expect((await call(snapshotPOST, '', {})).status).toBe(401);
    expect(files.size).toBe(0);
    expect(readAll('backups')).toEqual([]);
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('② 근태가 들어 있지 않은 옛 백업으로 복원하면 근태는 건드리지 않는다', () => {
  it('복원은 백업에 든 컬렉션만 덮어쓴다 — 지금의 근태가 그대로 남는다', async () => {
    seedBase();
    seedAtt('a1', YEAR, 3, 1);
    seedAtt('a2', YEAR, 5, 0);
    const before = attNow();
    // 이 변경 전에 만든 백업 파일 — 컬렉션 목록에 근태가 없다
    const oldFile = {
      version: 1, createdAt: '2026-12-21T00:00:00.000Z', year: 2026,
      collections: ['users', 'organizations'],
      stats: { users: 5, organizations: 2 },
      data: {
        users: readAll('users').map(({ id, ...data }) => ({ id, data })),
        organizations: readAll('organizations').map(({ id, ...data }) => ({ id, data })),
      },
    };
    files.set('backups/2026/old.json', JSON.stringify(oldFile));
    seed('backups', 'oldBackup', { year: 2026, storagePath: 'backups/2026/old.json' });

    const r = await call(restorePOST, 'master', { backupId: 'oldBackup', confirmText: 'RESTORE' });
    expect(r.status).toBe(200);
    expect(Object.keys(r.body.written).sort()).toEqual(['organizations', 'users']);
    expect(attNow()).toEqual(before);
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('③ 사용자를 삭제하면 그 사람의 근태도 보관한 뒤 지운다', () => {
  it('모든 연도의 근태가 삭제 전 보관 문서에 담기고 지워진다 — 다른 사람의 근태는 그대로다', async () => {
    seedBase();
    seedAuthUser('a1', { email: 'a1@example.test' });
    seedAtt('a1', YEAR, 3, 1);
    seedAtt('a1', YEAR - 1, 0, 2);
    seedAtt('a2', YEAR, 5, 0);

    const r = await call(deleteUserPOST, 'master', { uid: 'a1' });
    expect(r.status).toBe(200);
    expect(r.body.counts.attendances).toBe(2);
    expect(read('users', 'a1')).toBeUndefined();
    expect(hasAuthUser('a1')).toBe(false);
    // 지워진 것은 그 사람의 근태뿐이다
    expect(attNow()).toEqual([[`a2_${YEAR}`, 5, 0]]);
    // 삭제 전 보관 문서 — 문서 id(_id)와 함께 값이 그대로 담긴다
    const backup = read('userDataBackups', 'a1');
    expect(backup).toMatchObject({ userId: 'a1', deletedBy: 'master', originalOrganizationId: 'teamA' });
    expect(backup.counts.attendances).toBe(2);
    expect(backup.data.attendances.map(d => [d._id, d.userId, d.year, d.latenessCount, d.absenceCount]).sort((x, y) => x[0].localeCompare(y[0]))).toEqual([
      [`a1_${YEAR - 1}`, 'a1', YEAR - 1, 0, 2],
      [`a1_${YEAR}`, 'a1', YEAR, 3, 1],
    ]);
    // 감사 로그에 보관 건수가 남는다
    const log = readAll('auditLogs').find(l => l.action === 'USER_DELETE');
    expect(log).toMatchObject({ actorId: 'master', targetId: 'a1' });
    expect(log.details).toContain('attendances 2');
  });

  it('근태가 없는 사람을 삭제하면 보관 문서에 근태 칸이 생기지 않는다(종전과 같다)', async () => {
    seedBase();
    seedAtt('a2', YEAR, 5, 0);
    const r = await call(deleteUserPOST, 'master', { uid: 'a1' });
    expect(r.status).toBe(200);
    expect(r.body.counts.attendances).toBeUndefined();
    expect(read('userDataBackups', 'a1').data.attendances).toBeUndefined();
    expect(attNow()).toEqual([[`a2_${YEAR}`, 5, 0]]);
  });

  it('삭제가 거절되면 근태도 그대로다 — HR 관리자는 HR 권한 계정을 삭제할 수 없다', async () => {
    seedBase();
    seedAtt('master', YEAR, 1, 0);
    const r = await call(deleteUserPOST, 'admin', { uid: 'master' });
    expect(r.status).toBe(403);
    expect(attNow()).toEqual([[`master_${YEAR}`, 1, 0]]);
    expect(read('userDataBackups', 'master')).toBeUndefined();
  });
});

// ────────────────────────────────────────────────────────────────────────────
describe('④ 백업 Excel 의 근태현황 시트 줄', () => {
  const fmtDate = v => (v && typeof v === 'object' && '__ts' in v ? `시각:${v.__ts}` : '');

  it('사람·연도마다 한 줄 — 이름·조직은 그 백업의 목록으로 풀고, 0 회도 숫자로 적는다', () => {
    const rows = attendanceSheetRows(
      [
        { id: 'u1_2027', userId: 'u1', year: 2027, organizationId: 'o1', latenessCount: 0, absenceCount: 4, updatedBy: 'hr', updatedAt: { __ts: '2027-01-05T00:00:00.000Z' } },
        { id: 'u1_2026', userId: 'u1', year: 2026, organizationId: 'o2', latenessCount: 2, absenceCount: 0, updatedBy: 'hr', updatedAt: { __ts: '2026-12-30T00:00:00.000Z' } },
      ],
      { u1: '김팀원', hr: '이담당' }, { o1: 'A팀', o2: 'B팀' }, fmtDate,
    );
    expect(rows).toEqual([
      { '대상자': '김팀원', '연도': 2027, '소속': 'A팀', '지각 횟수': 0, '결근 횟수': 4, '입력자': '이담당', '입력일': '시각:2027-01-05T00:00:00.000Z' },
      { '대상자': '김팀원', '연도': 2026, '소속': 'B팀', '지각 횟수': 2, '결근 횟수': 0, '입력자': '이담당', '입력일': '시각:2026-12-30T00:00:00.000Z' },
    ]);
  });

  it('목록에 없는 사람(삭제된 계정)은 계정 id 를 적고, 없는 조직·입력자·비어 있는 칸은 빈칸으로 둔다', () => {
    const rows = attendanceSheetRows(
      [
        { id: 'gone_2026', userId: 'gone', year: 2026, organizationId: 'closed', latenessCount: 1, absenceCount: 2, updatedBy: 'leftHr' },
        { id: 'odd' },
      ],
      { u1: '김팀원' }, { o1: 'A팀' }, fmtDate,
    );
    expect(rows).toEqual([
      { '대상자': 'gone', '연도': 2026, '소속': '', '지각 횟수': 1, '결근 횟수': 2, '입력자': '', '입력일': '' },
      { '대상자': '', '연도': '', '소속': '', '지각 횟수': '', '결근 횟수': '', '입력자': '', '입력일': '' },
    ]);
  });

  it('근태가 한 건도 없으면 줄이 없다 — 화면은 시트를 만들지 않는다', () => {
    expect(attendanceSheetRows([], {}, {}, fmtDate)).toEqual([]);
  });
});
