/**
 * 권한 변경 감시 (서버 전용).
 *
 * 사용자 관리·조직 관리 권한(HR 관리자)이 있으면 누구든 임원 역할로 바꾸거나 조직 책임자로 지정할 수 있다.
 * 이는 그 권한의 본래 업무라 규칙으로 막을 수 없으므로, 바뀐 사실을 HR 마스터에게 알리는 것으로 보완한다.
 *
 * 방식: 주기 스캔(10분)이 사용자·조직의 '등급 열람·확정 권한에 영향을 주는 값'을 서버 전용 문서
 *       (securityScanState/privilegeWatch)의 직전 값과 비교해, 달라진 것이 있으면 HR 마스터 전원에게
 *       인앱 알림 + 감사 로그를 남긴다. 화면을 거치지 않고 요청을 직접 보내 바꿔도 잡힌다
 *       (직전 값 문서는 보안 규칙상 클라이언트가 읽거나 고칠 수 없다).
 *
 * 감시 대상
 *  · 사용자: 역할 변경, HR 권한(관리자·마스터·최고관리자 조회) 변경, 팀장·임원급의 소속 변경·계정 활성화,
 *            팀장·임원급 또는 HR 권한을 가진 사용자의 신규 등록
 *  · 조직:   책임자 변경, 상위 조직 변경, 조직 유형 변경, 조직평가 단위 설정 변경
 *
 * 한계: 누가 바꿨는지는 알 수 없다(Firestore 쓰기 감사 로그를 쓰지 않음). 마스터 본인이 한 변경에도 알림이 간다.
 */
import { FieldValue } from 'firebase-admin/firestore';
import type { Firestore, DocumentSnapshot, DocumentData } from 'firebase-admin/firestore';

const STATE_COLLECTION = 'securityScanState';
const STATE_DOC_ID = 'privilegeWatch';
/** 직전 값 문서의 형식 버전 — 감시 항목을 바꾸면 올린다(버전이 다르면 기준부터 다시 저장, 알림 없음) */
const STATE_VERSION = 1;
/** 알림 본문에 싣는 최대 줄 수(나머지는 '외 N건' — 전체는 감사 로그에) */
const MAX_LINES_IN_NOTIFICATION = 15;
const MAX_DETAILS_CHARS = 2800;

interface UserSig {
  /** 이름 */ n: string;
  /** 이메일(소문자) */ e: string;
  /** 역할 */ r: string;
  /** 소속 조직 ID */ o: string;
  /** HR 권한 표시 3자리: 관리자·마스터·최고관리자 조회 순, 각 1(있음)/0(없음)/?(true·false 가 아닌 값) */ f: string;
  /** 활성 여부 */ a: boolean;
}
interface OrgSig {
  /** 이름 */ n: string;
  /** 책임자 ID */ l: string;
  /** 상위 조직 ID */ p: string;
  /** 유형 */ t: string;
  /** 조직평가 단위 설정: Y/N/''(미설정) */ u: string;
  /** 간편평가 지정: 지정된 조직에만 'Y' 를 싣는다(지정되지 않은 조직과 예전에 저장된 기준에는 이 칸이 없다) */ s?: string;
}
export interface PrivilegeSnapshot {
  users: Record<string, UserSig>;
  orgs: Record<string, OrgSig>;
}
export interface PrivilegeScanResult {
  /** 직전 값이 없어 기준만 저장한 경우(알림 없음) */
  baseline: boolean;
  changes: string[];
  /** 알림을 받은 HR 마스터 수 */
  notified: number;
}

const ROLE_LABEL: Record<string, string> = {
  MEMBER: '팀원', TEAM_LEAD: '팀장', EXECUTIVE: '임원', CEO: '최고관리자', HR_ADMIN: 'HR관리자(역할)',
};
const TYPE_LABEL: Record<string, string> = {
  COMPANY: '회사', DIVISION: '부문/공장', HEADQUARTERS: '본부', TEAM: '팀',
};
const FLAG_LABEL = ['HR 관리자 권한', 'HR 마스터 권한', '최고관리자 조회 권한'];

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const flagChar = (v: unknown) => (v === true ? '1' : v === undefined || v === null || v === false ? '0' : '?');
const roleLabel = (r: string) => ROLE_LABEL[r] ?? (r || '역할 없음');
const typeLabel = (t: string) => TYPE_LABEL[t] ?? (t || '유형 없음');

/** 현재 사용자·조직 문서에서 감시 대상 값만 뽑는다 */
export function buildPrivilegeSnapshot(
  userDocs: Array<{ id: string; data: () => DocumentData | undefined }>,
  orgDocs: Array<{ id: string; data: () => DocumentData | undefined }>,
): PrivilegeSnapshot {
  const users: Record<string, UserSig> = {};
  for (const d of userDocs) {
    const u = d.data() ?? {};
    users[d.id] = {
      n: str(u.name),
      e: str(u.email).trim().toLowerCase(),
      r: str(u.role),
      o: str(u.organizationId),
      f: flagChar(u.isHrAdmin) + flagChar(u.isHrMaster) + flagChar(u.isCeoViewer),
      a: u.isActive === true,
    };
  }
  const orgs: Record<string, OrgSig> = {};
  for (const d of orgDocs) {
    const o = d.data() ?? {};
    orgs[d.id] = {
      n: str(o.name),
      l: str(o.leaderId),
      p: str(o.parentId),
      t: str(o.type),
      u: o.isEvalUnit === true ? 'Y' : o.isEvalUnit === false ? 'N' : '',
      // 간편평가 지정 — 승인·평가자가 달라지고 표준 평가에서 빠지므로 함께 감시한다(lib/simple-eval.ts)
      ...(o.isSimpleEval === true ? { s: 'Y' } : {}),
    };
  }
  return { users, orgs };
}

/** 키 순서에 좌우되지 않는 비교용 문자열 */
function canon(s: PrivilegeSnapshot): string {
  const sortObj = <T,>(o: Record<string, T>) => Object.keys(o).sort().map(k => [k, o[k]]);
  return JSON.stringify([sortObj(s.users), sortObj(s.orgs)]);
}

const isPrivileged = (u: UserSig) => u.r !== 'MEMBER' || u.f !== '000';

function describeFlags(f: string): string {
  const on: string[] = [];
  for (let i = 0; i < 3; i++) {
    if (f[i] === '1') on.push(FLAG_LABEL[i]);
    else if (f[i] === '?') on.push(`${FLAG_LABEL[i]}(비정상 값)`);
  }
  return on.join(', ');
}

/** 직전 값과 현재 값의 차이를 사람이 읽을 문장으로 만든다 */
export function diffPrivilegeSnapshots(prev: PrivilegeSnapshot, cur: PrivilegeSnapshot): string[] {
  const out: string[] = [];

  // 초대 수락·직접 등록은 사용자 문서 ID 가 바뀐다(임시 ID → 로그인 계정 ID). 같은 이메일이면 같은 사람으로 본다.
  const removedByEmail = new Map<string, string>();
  for (const id of Object.keys(prev.users)) {
    if (!cur.users[id] && prev.users[id].e) removedByEmail.set(prev.users[id].e, id);
  }
  const alias = new Map<string, string>(); // 이전 ID → 새 ID
  const prevOf = new Map<string, UserSig>(); // 새 ID → 이전 값
  for (const id of Object.keys(cur.users)) {
    if (prev.users[id]) { prevOf.set(id, prev.users[id]); continue; }
    const oldId = cur.users[id].e ? removedByEmail.get(cur.users[id].e) : undefined;
    if (oldId) { alias.set(oldId, id); prevOf.set(id, prev.users[oldId]); }
  }

  const userName = (id: string) =>
    !id ? '없음' : (cur.users[id]?.n || prev.users[id]?.n || '(알 수 없는 사용자)');
  const orgName = (id: string) =>
    !id ? '없음' : (cur.orgs[id]?.n || prev.orgs[id]?.n || '(알 수 없는 조직)');

  // ── 사용자 ──
  for (const id of Object.keys(cur.users).sort()) {
    const c = cur.users[id];
    const p = prevOf.get(id);
    const who = c.n || c.e || id;
    if (!p) {
      if (isPrivileged(c)) {
        const parts = [roleLabel(c.r)];
        const fl = describeFlags(c.f);
        if (fl) parts.push(fl);
        parts.push(`소속 ${orgName(c.o)}`);
        parts.push(c.a ? '활성' : '초대 대기');
        out.push(`신규 등록: ${who} — ${parts.join(', ')}`);
      }
      continue;
    }
    if (p.r !== c.r) out.push(`${who}: 역할 ${roleLabel(p.r)} → ${roleLabel(c.r)}`);
    for (let i = 0; i < 3; i++) {
      if (p.f[i] === c.f[i]) continue;
      const what = c.f[i] === '1' ? '부여' : c.f[i] === '0' ? '해제' : '비정상 값 입력';
      out.push(`${who}: ${FLAG_LABEL[i]} ${what}`);
    }
    if (p.o !== c.o && c.r !== 'MEMBER') {
      out.push(`${who}(${roleLabel(c.r)}): 소속 ${orgName(p.o)} → ${orgName(c.o)}`);
    }
    if (!p.a && c.a && isPrivileged(c)) {
      out.push(`${who}(${roleLabel(c.r)}): 계정 활성화`);
    }
  }

  // ── 조직 ──
  for (const id of Object.keys(cur.orgs).sort()) {
    const c = cur.orgs[id];
    const p = prev.orgs[id];
    const name = c.n || id;
    if (!p) {
      if (c.l) out.push(`신규 조직 ${name}(${typeLabel(c.t)}): 책임자 ${userName(c.l)}`);
      if (c.s === 'Y') out.push(`신규 조직 ${name}(${typeLabel(c.t)}): 간편평가 지정`);
      continue;
    }
    const prevLeader = alias.get(p.l) ?? p.l;
    if (prevLeader !== c.l) out.push(`조직 ${name}: 책임자 ${userName(p.l)} → ${userName(c.l)}`);
    if (p.p !== c.p) out.push(`조직 ${name}: 상위 조직 ${orgName(p.p)} → ${orgName(c.p)}`);
    if (p.t !== c.t) out.push(`조직 ${name}: 유형 ${typeLabel(p.t)} → ${typeLabel(c.t)}`);
    if (p.u !== c.u) {
      const lab = (u: string) => (u === 'Y' ? '지정' : u === 'N' ? '해제' : '미설정');
      out.push(`조직 ${name}: 조직평가 단위 ${lab(p.u)} → ${lab(c.u)}`);
    }
    if ((p.s ?? '') !== (c.s ?? '')) out.push(`조직 ${name}: 간편평가 ${c.s === 'Y' ? '지정' : '해제'}`);
  }
  return out;
}

function parseState(snap: DocumentSnapshot): PrivilegeSnapshot | null {
  if (!snap.exists) return null;
  try {
    const d = snap.data();
    if (d?.version !== STATE_VERSION || typeof d.data !== 'string') return null;
    const v = JSON.parse(d.data);
    if (!v || typeof v.users !== 'object' || v.users === null || typeof v.orgs !== 'object' || v.orgs === null) return null;
    return v as PrivilegeSnapshot;
  } catch {
    return null;
  }
}

/** 직전 값이 예상과 다른 모양이라 비교가 실패하면 null — 호출 쪽에서 기준부터 다시 저장한다(감시가 멈춘 채 방치되지 않게) */
function safeDiff(prev: PrivilegeSnapshot, cur: PrivilegeSnapshot): string[] | null {
  try {
    return diffPrivilegeSnapshots(prev, cur);
  } catch (e) {
    console.error('[privilege-watch] 직전 값 비교 실패 — 기준을 다시 저장합니다:', e);
    return null;
  }
}

/**
 * 권한 변경을 찾아 HR 마스터에게 알린다.
 *  · 직전 값이 없으면(최초 실행) 현재 값을 기준으로 저장만 한다.
 *  · dryRun 이면 비교만 하고 아무것도 쓰지 않는다.
 */
export async function scanPrivilegeChanges(
  db: Firestore,
  opts: { dryRun?: boolean } = {},
): Promise<PrivilegeScanResult> {
  const stateRef = db.collection(STATE_COLLECTION).doc(STATE_DOC_ID);
  const load = async () => {
    const [u, o] = await Promise.all([db.collection('users').get(), db.collection('organizations').get()]);
    const masters = u.docs
      .filter(d => d.data()?.isHrMaster === true && d.data()?.isActive === true)
      .map(d => d.id);
    return { snap: buildPrivilegeSnapshot(u.docs, o.docs), masters };
  };

  // 1) 쓰기 없이 먼저 비교 — 대부분의 실행은 여기서 끝난다
  const [stateSnap, first] = await Promise.all([stateRef.get(), load()]);
  const prev0 = parseState(stateSnap);
  if (prev0 && canon(prev0) === canon(first.snap)) return { baseline: false, changes: [], notified: 0 };
  if (opts.dryRun) {
    const d = prev0 ? safeDiff(prev0, first.snap) : null;
    return { baseline: d === null, changes: d ?? [], notified: 0 };
  }

  // 2) 달라졌으면 트랜잭션으로 '직전 값 갱신 + 알림 + 감사 로그'를 한 번에 —
  //    스캔이 겹쳐 실행돼도 같은 변경을 두 번 알리지 않는다(직전 값 문서를 잠근 뒤 다시 읽어 비교).
  return db.runTransaction(async tx => {
    const s = await tx.get(stateRef);
    const prev = parseState(s);
    const cur = await load();
    const now = FieldValue.serverTimestamp();
    const save = () => tx.set(stateRef, { version: STATE_VERSION, data: JSON.stringify(cur.snap), updatedAt: now });

    if (!prev) { save(); return { baseline: true, changes: [], notified: 0 }; }
    if (canon(prev) === canon(cur.snap)) return { baseline: false, changes: [], notified: 0 };

    const changes = safeDiff(prev, cur.snap);
    save(); // 이름 변경처럼 알릴 것이 없는 차이도 기준은 갱신
    if (changes === null) return { baseline: true, changes: [], notified: 0 };
    if (changes.length === 0) return { baseline: false, changes, notified: 0 };

    const shown = changes.slice(0, MAX_LINES_IN_NOTIFICATION);
    const more = changes.length - shown.length;
    const message =
      `권한에 영향을 주는 변경 ${changes.length}건이 감지되었습니다.\n` +
      shown.map(c => `· ${c}`).join('\n') +
      (more > 0 ? `\n· 외 ${more}건 (감사 로그에서 확인)` : '') +
      `\n직접 하신 변경이 아니면 사용자 관리·조직 관리에서 확인해 주세요.`;

    for (const uid of cur.masters) {
      tx.set(db.collection('notifications').doc(), {
        userId: uid,
        type: 'SECURITY_PRIVILEGE_CHANGE',
        category: 'SECURITY',
        title: '권한·조직 책임자 변경 감지',
        message,
        link: '/admin/audit-log',
        read: false,
        createdAt: now,
      });
    }
    let details = changes.join(' / ');
    if (details.length > MAX_DETAILS_CHARS) details = details.slice(0, MAX_DETAILS_CHARS) + ' …';
    tx.set(db.collection('auditLogs').doc(), {
      action: 'PRIVILEGE_CHANGE_DETECTED',
      actorId: 'system',
      actorName: '자동 스캔 (권한 변경 감시)',
      details,
      createdAt: now,
    });
    return { baseline: false, changes, notified: cur.masters.length };
  });
}
